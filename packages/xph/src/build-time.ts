import { createRequire } from 'node:module';
import vm from 'node:vm';
import * as ts from './ts.js';
import { build as bundle } from 'rolldown';
import { aliasPlugin } from './aliases.js';
import { bundleInputs, errorInputs } from './bundle.js';
import { addInputs, type CompileContext } from './context.js';
import { componentStubs } from './packages.js';
import { serializable } from './literal.js';
import { unwrapCallback, type Expressions } from './expressions.js';
import type { Frontmatter } from './frontmatter.js';

const TIMEOUT = 2000;

/**
 * Template calls that only reach frontmatter bindings, such as `{format(title)}` with a
 * frontmatter `format` and `title`, run at build time and are emitted as literals.
 * A call is dynamic when it reads props, server or xph, contains markup, is an array map
 * (lowered to a loop), or reads a binding declared outside the call itself in the template.
 */
export function buildTimeCalls(
	expressions: Expressions,
	prefixLength: number,
): ts.CallExpression[] {
	const calls: ts.CallExpression[] = [];
	// Reading the checker creates the TypeScript program; a template without expressions has
	// no calls, so it never needs one.
	if (!expressions.nodes.length) return calls;
	const { checker } = expressions;
	const isArrayMap = (node: ts.CallExpression) =>
		ts.isPropertyAccessExpression(node.expression) &&
		node.expression.name.text === 'map' &&
		checker.isArrayType(checker.getTypeAtLocation(node.expression.expression));
	function isStatic(node: ts.CallExpression) {
		// The typing of a callback of shared server code, which runs at request time.
		if (unwrapCallback(node) !== node) return false;
		let root: ts.Expression = node.expression;
		while (
			ts.isPropertyAccessExpression(root) ||
			ts.isElementAccessExpression(root) ||
			ts.isParenthesizedExpression(root)
		)
			root = root.expression;
		if (!ts.isIdentifier(root) || root.text === 'xph' || isArrayMap(node)) return false;
		if (expressions.sharedImport(root)) return false;
		const binding = checker.firstDeclaration(checker.getSymbolAtLocation(root));
		// The callee must be declared by the frontmatter part of the virtual file.
		if (!binding || binding.end >= prefixLength) return false;
		let result = true;
		function check(child: ts.Node) {
			if (ts.isJsxElement(child) || ts.isJsxSelfClosingElement(child) || ts.isJsxFragment(child))
				result = false;
			if (ts.isIdentifier(child)) {
				const symbol = ts.isShorthandPropertyAssignment(child.parent)
					? checker.getShorthandAssignmentValueSymbol(child.parent)
					: checker.getSymbolAtLocation(child);
				if (expressions.sharedImport(child)) result = false;
				const declaration = checker.declaration(symbol);
				if (declaration) {
					// props, server and xph are declared without initializers: request-time values.
					if (
						(child.text === 'props' || child.text === 'server' || child.text === 'xph') &&
						ts.isVariableDeclaration(declaration) &&
						!declaration.initializer
					)
						result = false;
					// Template bindings (map parameters) are fine only when the call declares them.
					if (
						declaration.end >= prefixLength &&
						(declaration.getStart() < node.getStart() || declaration.end > node.end)
					)
						result = false;
				}
			}
			ts.forEachChild(child, check);
		}
		check(node);
		return result;
	}
	function collect(node: ts.Node) {
		if (ts.isCallExpression(node) && isStatic(node)) calls.push(node);
		ts.forEachChild(node, collect);
	}
	for (const node of expressions.nodes) collect(node);
	return calls;
}

/**
 * Run the frontmatter and register lazy build-time calls on `expressions`, when the component
 * needs a runtime: frontmatter outside the literal tier, or template calls to frontmatter
 * functions. A literal-tier component returns its literal constants and runs nothing.
 * The VM context is not a security boundary: frontmatter is trusted project code with
 * real `require` and `process`, exactly as in the build tool that loads it.
 */
export async function evaluateBuildTime(
	ctx: CompileContext,
	fm: Frontmatter,
	expressions: Expressions,
): Promise<Record<string, unknown>> {
	const calls = buildTimeCalls(expressions, fm.prefix.length);
	if (!fm.runtime && !calls.length) return fm.constants;
	ctx.result.runtime = fm.runtime ?? `call ${calls[0].expression.getText(expressions.file)}(…)`;
	try {
		const entry = '\0xph-frontmatter';
		const contents =
			fm.executable +
			`\nglobalThis.__xphConstants={${fm.constantNames.join(',')}};\nglobalThis.__xphCalls=[${calls.map((node) => `() => (${node.getText(expressions.file)})`).join(',')}];`;
		const configs = new Set<string>();
		const output = await bundle({
			input: entry,
			platform: 'node',
			logLevel: 'silent',
			plugins: [
				componentStubs(),
				aliasPlugin(configs, (importer) => (importer === entry ? ctx.filename : undefined)),
				{
					name: 'xph-frontmatter',
					resolveId(source, importer) {
						if (source === entry) return entry;
						if (importer === entry) return this.resolve(source, ctx.filename, { skipSelf: true });
					},
					load: (id) => (id === entry ? { code: contents, moduleType: 'ts' } : undefined),
				},
			],
			write: false,
			output: { format: 'cjs', codeSplitting: false },
		});
		addInputs(ctx, [...bundleInputs(output), ...configs]);
		const context: any = vm.createContext({
			__xphConstants: {},
			require: createRequire(ctx.filename),
			console,
			process,
			Buffer,
			TextEncoder,
			TextDecoder,
		});
		vm.runInContext(output.output[0].code, context, { timeout: TIMEOUT });
		for (const [index, node] of calls.entries()) {
			// Calls run on first emission, in lowering order, and never twice: a helper may
			// mutate an object exported by the frontmatter.
			expressions.buildTimeCalls.set(node, () => {
				if (expressions.buildTimeValues.has(node)) return;
				try {
					const value = vm.runInContext(`__xphCalls[${index}]()`, context, { timeout: TIMEOUT });
					serializable(value);
					expressions.buildTimeValues.set(node, { value: structuredClone(value) });
				} catch (e) {
					expressions.fail(node, `Build-time call: ${(e as Error).message}`);
				}
			});
		}
		return context.__xphConstants;
	} catch (e) {
		// A broken import is still an input: fixing it rebuilds the component.
		addInputs(ctx, errorInputs(e));
		ctx.error(`Frontmatter: ${(e as Error).message}`, fm.start, fm.start + fm.code.length);
		return {};
	}
}
