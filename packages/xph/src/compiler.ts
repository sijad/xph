import { basename, resolve } from 'node:path';
import {
	parseTemplate,
	tagName,
	templateChildren,
	type TemplateNode,
	type TemplateRoot,
} from './astro.js';
import { evaluateBuildTime } from './build-time.js';
import { explainAll } from './explain.js';
import { serializable } from './literal.js';
import { emptyContract } from './contracts.js';
import { isShared } from './components.js';
import { addInputs, hash, type CompileContext } from './context.js';
import { ReportedError, type Expressions } from './expressions.js';
import { islandScript } from './islands.js';
import { analyzeFrontmatter, checkClassNames, type Frontmatter } from './frontmatter.js';
import {
	compressWhitespace,
	gatherExpressions,
	isDynamicTag,
	isInert,
	validateSlots,
} from './lower.js';
import { located, readServerFile, serverFilesOf } from './server-file.js';
import { extractServerScript } from './source.js';
import { Assets } from './styles.js';
import { targetOf } from './targets.js';
import type { SharedExpressionPrograms } from './typescript-host.js';
import type { CompileOptions, CompileResult, Diagnostic } from './types.js';

/**
 * Compile one component. The stages are:
 * 1. extract the `<script is:server>` block and parse the masked template;
 * 2. analyze the frontmatter into a virtual TypeScript prefix and Props/Server contracts;
 * 3. type-check every template expression in one virtual file and run build-time code
 *    (only for frontmatter outside the literal tier, or template calls to frontmatter functions);
 * 4. extract and scope styles and scripts;
 * 5. lower the template to IR, then emit the target's code.
 */
export async function compile(source: string, options: CompileOptions): Promise<CompileResult> {
	const result = await finish(await prepare(source, options));
	result.diagnostics = explainAll(
		result.diagnostics.map((d) => located(d, result)),
		(d) => (d.filename ? result.serverFile?.code : source),
	);
	return result;
}

/** A component compiled up to its type check: stages 1–2 and its virtual TypeScript file. */
export type Prepared =
	| { result: CompileResult; done: true }
	| {
			result: CompileResult;
			done: false;
			ctx: CompileContext;
			ast: TemplateRoot;
			fm: Frontmatter;
			extracted: ReturnType<typeof extractServerScript>;
			refs: ReturnType<typeof gatherExpressions>['refs'];
			expressions: Expressions;
			target: ReturnType<typeof targetOf>;
	  };

/**
 * Stages 1–2 of `compile`. A build prepares every component it recompiles with one
 * `shared` program set, so their template expressions are type-checked by one checker.
 */
export async function prepare(
	source: string,
	options: CompileOptions,
	shared?: SharedExpressionPrograms,
): Promise<Prepared> {
	const filename = resolve(options.filename ?? 'component.xph');
	const id = hash(options.scopeId ?? filename);
	const target = options.backend ?? targetOf(options.target);
	const extracted = extractServerScript(source, target.serverBlock);
	const diagnostics: Diagnostic[] = [...extracted.diagnostics];
	const result: CompileResult = {
		hasServerBlock: extracted.blocks.length > 0,
		...(isShared(filename) ? { shared: true } : {}),
		diagnostics,
		mappings: [],
		virtual: { code: '', mappings: [] },
		assets: [],
		imports: {},
		props: emptyContract,
		server: emptyContract,
		ir: [],
	};
	const error = (message: string, start = 0, end = start + 1) =>
		diagnostics.push({ message, severity: 'error', source: 'xph', start, end });
	const ctx: CompileContext = {
		source,
		filename,
		options,
		debug: options.debug === true,
		id,
		strategy: options.scopedStyleStrategy ?? 'attribute',
		scopeAttribute: `data-xph-${id}`,
		scopeClass: `xph-${id}`,
		serverFileName: basename(serverFilesOf(filename, target.serverFile)[0]),
		result,
		diagnostics,
		error,
	};
	if (options.filename && !options.contractsOnly) {
		const [block] = extracted.blocks;
		const file = readServerFile(filename, source, target.serverFile, block ? () => {} : error);
		// Also one of a package.
		if (file) (result.inputs ??= []).push(file.path);
		if (file && block)
			error(
				`This server block and ${basename(file.path)} both hold server code. Keep one.`,
				block.start,
				block.contentStart,
			);
		else if (file) {
			extracted.blocks.push(file.block);
			result.serverFile = file;
			result.hasServerBlock = true;
		}
	}
	const hasErrors = () => diagnostics.some((d) => d.severity === 'error');
	if (!['attribute', 'class', 'where'].includes(ctx.strategy)) {
		error('scopedStyleStrategy must be attribute, class, or where.');
		return { result, done: true };
	}

	let ast: TemplateRoot;
	let tsx: string;
	try {
		const parsed = await parseTemplate(extracted.masked);
		({ ast, tsx } = parsed);
		for (const d of parsed.diagnostics) {
			const label = d.labels?.[0];
			diagnostics.push({
				message: d.text,
				severity: d.severity === 'error' ? 'error' : 'warning',
				source: 'xph',
				start: label?.start ?? 0,
				end: label?.end ?? 1,
			});
		}
		if (!options.recover && hasErrors()) return { result, done: true };
	} catch (e) {
		error(String(e));
		return { result, done: true };
	}

	const fm = await analyzeFrontmatter(ctx, ast);
	if (options.contractsOnly) return { result, done: true };

	const { inputs, refs } = gatherExpressions(
		tsx,
		ast,
		(name) => isDynamicTag(ctx, fm, name),
		(name) => isShared(result.imports[name] ?? ''),
	);
	const methods = new Set(
		result.server.kind === 'object'
			? Object.entries(result.server.fields)
					.filter(([, field]) => field.type.kind === 'function')
					.map(([name]) => name)
			: [],
	);
	const expressions = target.createExpressions(
		fm.prefix,
		inputs,
		filename,
		fm.prefixMappings,
		methods,
		shared,
	);
	return { result, done: false, ctx, ast, fm, extracted, refs, expressions, target };
}

/** Stages 3–5 of `compile`: type-check, run build-time code, lower and emit. */
export async function finish(prepared: Prepared): Promise<CompileResult> {
	if (prepared.done) return prepared.result;
	try {
		return await finishPrepared(prepared);
	} finally {
		prepared.expressions.dispose();
	}
}

async function finishPrepared(
	prepared: Extract<Prepared, { done: false }>,
): Promise<CompileResult> {
	const { result, ctx, ast, fm, extracted, refs, expressions, target } = prepared;
	const { diagnostics, error, options } = ctx;
	const hasErrors = () => diagnostics.some((d) => d.severity === 'error');
	expressions.typeCheck();
	const constants = await evaluateBuildTime(ctx, fm, expressions);
	expressions.constants = constants;
	expressions.cssModules = fm.cssModules;
	checkClassNames(fm, expressions);
	result.virtual = { code: expressions.code, mappings: expressions.mappings };
	diagnostics.push(...expressions.diagnostics);

	const assets = new Assets(ctx);
	await assets.extract(ast, fm);
	const lowering = target.createLowering(ctx, fm, expressions, assets, refs, extracted);
	try {
		// The first pass resolves build-time calls in lowering order and reports diagnostics.
		// Only an error-free template is lowered again with constant folding; build-time calls
		// are cached, so a helper that mutates frontmatter state never runs twice.
		result.ir = lowering.lower(ast);
		if (!hasErrors() && !expressions.diagnostics.length) {
			expressions.foldConstants = true;
			result.ir = lowering.lower(ast);
		}
		if (options.compressHTML !== false) {
			const opaque = opaqueText(ast, assets);
			compressWhitespace(result.ir, opaque);
			for (const helper of lowering.markupHelpers) compressWhitespace(helper.nodes, opaque);
		}
		validateSlots(result.ir, error);
		for (const helper of lowering.markupHelpers) validateSlots(helper.nodes, error);
	} catch (e) {
		if (!(e instanceof Error)) throw e;
		if (!(e instanceof ReportedError)) error(e.message);
	}
	// Expression emission can add diagnostics after the initial TypeScript pass.
	for (const d of expressions.diagnostics) if (!diagnostics.includes(d)) diagnostics.push(d);
	for (const name of expressions.constantNamesUsed) {
		try {
			if (!Object.hasOwn(constants, name)) throw new Error('Unsupported template binding: ' + name);
			serializable(constants[name]);
		} catch (e) {
			error((e as Error).message, fm.start, fm.start + fm.code.length);
		}
	}

	if (result.shared) checkShared(ctx, ast);
	result.renderless = !extracted.blocks.length && isInert(result.ir, options);
	try {
		target.emit(ctx, result.ir, lowering, expressions, extracted.blocks[0]);
	} catch (e) {
		if (!(e instanceof Error)) throw e;
		if (!(e instanceof ReportedError)) error(e.message);
	}
	for (const d of expressions.diagnostics) if (!diagnostics.includes(d)) diagnostics.push(d);
	// The build bundles it with the project's other browser scripts.
	if (result.islands && options.deferScripts) {
		const content = islandScript(result.islands);
		result.assets.push({ type: 'js', content, filename: `${hash(content)}.js`, islands: true });
	}
	addInputs(ctx, expressions.files());
	return result;
}

/** Shared server code is a contract and a server block, and nothing that renders. */
function checkShared({ result, error, serverFileName }: CompileContext, ast: TemplateRoot) {
	const style = ast.children.find((n) => ['style', 'script'].includes(tagName(n) ?? ''));
	const markup = result.ir.find(
		(n) => n.kind !== 'text' || n.value.replace(/<!--[^]*?-->/g, '').trim(),
	);
	const extra = style ?? markup;
	if (extra || result.assets.length)
		error(
			'Shared server code has only a Server contract and a server block: move markup, styles and browser scripts to a component.',
			extra?.start,
			extra?.end,
		);
	else if (
		!result.hasServerBlock ||
		(result.server.kind === 'object' &&
			!Object.keys(result.server.fields).length &&
			!result.server.index)
	)
		error(
			`Shared server code needs a Server contract, and a <script is:server> block or ${serverFileName} that returns it.`,
		);
	result.ir = [];
}

/** Start offsets of inline assets, comments and doctypes: opaque text IR, not HTML text content. */
function opaqueText(ast: TemplateNode, assets: Assets) {
	const opaque = new Set<number>();
	const visit = (n: TemplateNode) => {
		if (assets.inline.has(n) || n.type === 'comment' || n.type === 'doctype') opaque.add(n.start);
		for (const child of templateChildren(n)) visit(child);
	};
	visit(ast);
	return opaque;
}
