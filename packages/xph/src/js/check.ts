import { readFileSync, statSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import ts from 'typescript';
import { extractServerScript, type ServerBlock } from '../source.js';
import {
	compilerHost,
	expressionOptions,
	hasGlobalEffects,
	isLibrary,
	typescriptName,
} from '../typescript-host.js';
import type { CompileResult, Contract, Diagnostic, Mapping } from '../types.js';
import { jsServerBlock, splitImports } from './server-block.js';

/** A server block as the TypeScript modules that check it. */
export interface ServerModule {
	/** The block's imports, and a function whose body is the rest of it. */
	file: string;
	code: string;
	/** Verbatim spans of the block in `code`. */
	mappings: Mapping[];
	/** The frontmatter's types, which the block can use: `Props`, `Server` and its other types. */
	types: { file: string; code: string };
}

/** Names of the types a component's virtual TypeScript file declares or imports. */
function typeNames(code: string): string[] {
	const names = new Set<string>();
	for (const statement of ts.createSourceFile('types.tsx', code, ts.ScriptTarget.Latest)
		.statements) {
		if (ts.isInterfaceDeclaration(statement) || ts.isTypeAliasDeclaration(statement))
			names.add(statement.name.text);
		else if (ts.isImportDeclaration(statement)) {
			const { name, namedBindings } = statement.importClause ?? {};
			if (name) names.add(name.text);
			if (namedBindings && ts.isNamespaceImport(namedBindings)) names.add(namedBindings.name.text);
			if (namedBindings && ts.isNamedImports(namedBindings))
				for (const element of namedBindings.elements) names.add(element.name.text);
		}
	}
	return [...names].filter((name) => !name.startsWith('__'));
}

/** Names that import declarations bind. */
function importedNames(imports: string[]): Set<string> {
	return new Set(typeNames(imports.join('\n')));
}

/**
 * The modules that type-check a component's server block. `virtual` is the component's virtual
 * TypeScript file, which holds its frontmatter. Constants of the frontmatter stay out of scope:
 * they are build-time values, which the block cannot read.
 */
export function serverModule(
	filename: string,
	virtual: string,
	server: Contract,
	block: ServerBlock,
): ServerModule {
	const { spans, imports, body } = splitImports(block.code);
	const names = typeNames(virtual);
	const taken = importedNames(imports);
	const types = {
		file: typescriptName(filename + '.types.tsx'),
		code: `${virtual}\nexport type { ${names.join(', ')} };\n`,
	};
	const mappings: Mapping[] = [];
	const from = JSON.stringify('./' + basename(types.file));
	const visible = names.filter((name) => !taken.has(name));
	let code = `import type { Props as __xph_Props, Server as __xph_Server } from ${from};\n`;
	if (visible.length) code += `import type { ${visible.join(', ')} } from ${from};\n`;
	const add = (text: string, start: number) => {
		mappings.push({
			generatedStart: code.length,
			generatedEnd: code.length + text.length,
			sourceStart: block.contentStart + start,
			sourceEnd: block.contentStart + start + text.length,
		});
		code += text;
	};
	for (const { start, end } of spans) {
		add(block.code.slice(start, end), start);
		code += ';\n';
	}
	const empty =
		server.kind === 'object' && !Object.keys(server.fields).length && !server.index
			? 'void | '
			: '';
	code += `async function __xph_server(props: __xph_Props): Promise<${empty}__xph_Server> {`;
	add(body, 0);
	code += '\n}\n';
	return { file: typescriptName(filename + '.server.ts'), code, mappings, types };
}

/**
 * Compiler options of a component's server block: the project's, from the nearest tsconfig.json.
 * Without one, `isReported` lets plain JavaScript pass. The config files read are added to `inputs`.
 */
export function serverOptions(directory: string, inputs?: Set<string>): ts.CompilerOptions {
	const config = ts.findConfigFile(directory, ts.sys.fileExists);
	const readFile = (path: string, encoding?: string) => {
		inputs?.add(resolve(path));
		return ts.sys.readFile(path, encoding);
	};
	const project: ts.CompilerOptions = config
		? ts.parseJsonConfigFileContent(
				ts.readConfigFile(config, readFile).config ?? {},
				// Only the options matter, not the files.
				{ ...ts.sys, readFile, readDirectory: () => [] },
				dirname(config),
				undefined,
				config,
			).options
		: {
				strict: true,
				target: ts.ScriptTarget.ES2024,
				module: ts.ModuleKind.ESNext,
				moduleResolution: ts.ModuleResolutionKind.Bundler,
				allowJs: true,
				resolveJsonModule: true,
			};
	const hasNode = !!ts.resolveTypeReferenceDirective(
		'node',
		typescriptName(resolve(directory, 'server.ts')),
		{},
		ts.sys,
	).resolvedTypeReferenceDirective;
	return {
		...project,
		types: project.types ?? (hasNode ? ['node'] : []),
		jsx: project.jsx ?? ts.JsxEmit.Preserve,
		allowImportingTsExtensions: true,
		skipLibCheck: true,
		noEmit: true,
		// Options about emitting or about whole projects, which do not concern one block.
		allowUnreachableCode: true,
		composite: false,
		declaration: false,
		declarationMap: false,
		emitDeclarationOnly: false,
		incremental: false,
		isolatedDeclarations: false,
		noUnusedLocals: false,
		noUnusedParameters: false,
		rewriteRelativeImportExtensions: false,
		tsBuildInfoFile: undefined,
	};
}

/**
 * The project's declaration files that declare globals or modules, which blocks can use without
 * an import. Others, such as those of built components, only matter to what imports them.
 */
function globalDeclarations({ configFilePath }: ts.CompilerOptions): string[] {
	if (typeof configFilePath !== 'string') return [];
	return ts
		.parseJsonConfigFileContent(
			ts.readConfigFile(configFilePath, ts.sys.readFile).config ?? {},
			ts.sys,
			dirname(configFilePath),
			undefined,
			configFilePath,
		)
		.fileNames.filter((name) => {
			if (!/\.d\.[cm]?ts$/.test(name)) return false;
			const code = ts.sys.readFile(name);
			return (
				code !== undefined &&
				hasGlobalEffects(ts.createSourceFile(name, code, ts.ScriptTarget.Latest))
			);
		});
}

/** Errors about values without a known type: `Parameter 'x' implicitly has an 'any' type.` */
const isImplicitAny = (code: number) =>
	code >= 7000 && code < 7100 && code !== 7027 && code !== 7030;

/** A file is not under `rootDir`, which only matters to the project's own output. */
const OUTSIDE_ROOT = 6059;

/**
 * Whether an error concerns the block. Implicit `any` is fine without a tsconfig.json, where
 * blocks may be plain JavaScript. This is not the `noImplicitAny` option, without which
 * TypeScript would not infer the type of `const items = []` from what is added to it.
 */
const isReported = (d: ts.Diagnostic, options: ts.CompilerOptions) =>
	d.code !== OUTSIDE_ROOT && (options.configFilePath !== undefined || !isImplicitAny(d.code));

/** Node's types are not installed. What the code uses is then untyped, but not wrong. */
const NODE_TYPES = new Set([2580, 2591]);

/** Programs of the previous check by compiler options, whose unchanged files are reused. */
const programs = new Map<string, ts.Program>();

const inPackage = (path: string) => path.split(/[/\\]/).includes('node_modules');
/** Parsed files, such as the type declarations of Node, reused while they are unchanged on disk. */
const parsed = new Map<string, { version: string; file: ts.SourceFile }>();

function createProgram(
	modules: ServerModule[],
	directory: string,
	options: ts.CompilerOptions,
): { program: ts.Program; missing: string[] } {
	const virtual = new Map<string, string>();
	for (const { file, code, types } of modules) virtual.set(file, code).set(types.file, types.code);
	const key = JSON.stringify([directory, options]);
	const host = compilerHost(options);
	const { fileExists, readFile, getSourceFile } = host;
	host.getCurrentDirectory = () => directory;
	host.fileExists = (name) => virtual.has(name) || fileExists.call(host, name);
	host.readFile = (name) => virtual.get(name) ?? readFile.call(host, name);
	host.getSourceFile = (name, version, ...rest) => {
		const code = virtual.get(name);
		let stamp: string;
		if (code !== undefined) stamp = 'virtual:' + code;
		else if (isLibrary(resolve(name))) return getSourceFile(name, version, ...rest);
		else
			try {
				stamp = String(statSync(name).mtimeMs);
			} catch {
				return undefined;
			}
		const id = `${name}\0${key}`;
		const known = parsed.get(id);
		if (known?.version === stamp) return known.file;
		const file = ts.createSourceFile(name, code ?? readFileSync(name, 'utf8'), version);
		parsed.set(id, { version: stamp, file });
		return file;
	};
	const resolutionCache = (options: ts.CompilerOptions) =>
		ts.createModuleResolutionCache(
			directory,
			(name) => (host.useCaseSensitiveFileNames() ? name : name.toLowerCase()),
			options,
		);
	const cache = resolutionCache(options);
	const frontmatterCache = resolutionCache(expressionOptions);
	const blocks = new Set(modules.map(({ file }) => file));
	let unresolved = false;
	const missing = new Set<string>();
	host.getModuleResolutionCache = () => cache;
	host.resolveModuleNameLiterals = (literals, importer, redirected, options, file) =>
		literals.map((literal) => {
			const failed: ts.ResolvedModuleWithFailedLookupLocations[] = [];
			let resolution = ts.resolveModuleName(
				literal.text,
				importer,
				options,
				host,
				cache,
				redirected,
				ts.getModeForUsageLocation(file, literal, options),
			);
			if (!resolution.resolvedModule) failed.push(resolution);
			// The frontmatter, and the types it imports, may use imports that the project's options
			// do not allow. Unresolved, they would silently turn its types into `any`.
			if (!resolution.resolvedModule && !blocks.has(importer)) {
				resolution = ts.resolveModuleName(
					literal.text,
					importer,
					expressionOptions,
					host,
					frontmatterCache,
				);
				if (!resolution.resolvedModule) failed.push(resolution);
			}
			if (!resolution.resolvedModule && !inPackage(importer)) {
				unresolved = true;
				for (const each of failed) {
					// Not in TypeScript's public types.
					const { failedLookupLocations = [] } = each as { failedLookupLocations?: string[] };
					for (const path of failedLookupLocations)
						if (!inPackage(path)) missing.add(resolve(path));
				}
			}
			return resolution;
		});
	const program = ts.createProgram(
		[...virtual.keys(), ...globalDeclarations(options)],
		options,
		host,
		programs.get(key),
	);
	// TypeScript would reuse a failed resolution even after the module is created.
	if (unresolved) programs.delete(key);
	else programs.set(key, program);
	return { program, missing: [...missing] };
}

/**
 * Type-check the server blocks of compiled components: that they return their `Server`, with the
 * types of `Props` and of what they import. Project files read are added to `inputs`, with the
 * places where a missing import may be created.
 */
export function checkServerBlocks(results: CompileResult[], inputs: string[] = []): Diagnostic[][] {
	const diagnostics = results.map((): Diagnostic[] => []);
	const groups = new Map<
		string,
		{
			options: ts.CompilerOptions;
			directory: string;
			members: { index: number; module: ServerModule; block: ServerBlock }[];
		}
	>();
	/** Options by the component's directory. */
	const directories = new Map<string, ts.CompilerOptions>();
	const read = new Set<string>();
	for (const [index, { js, virtual, server }] of results.entries()) {
		if (!js?.server) continue;
		const { filename } = js;
		const { block } = js.server;
		let options = directories.get(dirname(filename));
		if (!options)
			directories.set(dirname(filename), (options = serverOptions(dirname(filename), read)));
		const key = JSON.stringify(options);
		let group = groups.get(key);
		if (!group) groups.set(key, (group = { options, directory: dirname(filename), members: [] }));
		group.members.push({
			index,
			module: serverModule(filename, virtual.code, server, block),
			block,
		});
	}
	for (const { options, directory, members } of groups.values()) {
		const { program, missing } = createProgram(
			members.map(({ module }) => module),
			directory,
			options,
		);
		const virtual = new Set(members.flatMap(({ module }) => [module.file, module.types.file]));
		for (const { fileName } of program.getSourceFiles())
			if (!virtual.has(fileName) && !isLibrary(resolve(fileName))) read.add(resolve(fileName));
		for (const path of missing) read.add(path);
		for (const { index, module, block } of members) {
			const file = program.getSourceFile(module.file)!;
			const syntax = program.getSyntacticDiagnostics(file);
			for (const d of syntax.length ? syntax : program.getSemanticDiagnostics(file))
				if (isReported(d, options)) diagnostics[index].push(mapDiagnostic(d, module, block));
		}
	}
	for (const path of read) if (!inPackage(path) && !inputs.includes(path)) inputs.push(path);
	return diagnostics;
}

function mapDiagnostic(d: ts.Diagnostic, module: ServerModule, block: ServerBlock): Diagnostic {
	const at = d.start ?? 0;
	const mapping = module.mappings.find((m) => at >= m.generatedStart && at < m.generatedEnd);
	const blockEnd = block.contentStart + block.code.length;
	// Outside the block, an error is about its return type, or its end, such as a missing brace.
	const after = at >= module.mappings.at(-1)!.generatedEnd;
	const start = mapping
		? mapping.sourceStart + at - mapping.generatedStart
		: after
			? Math.max(block.contentStart, blockEnd - 1)
			: block.start;
	const end = mapping
		? Math.min(mapping.sourceEnd, start + (d.length ?? 1))
		: after
			? blockEnd
			: block.contentStart;
	const missingReturn = [2355, 2366, 7030].includes(d.code) && !mapping;
	return {
		message: missingReturn
			? 'The server block must return `Server` on every path.'
			: ts.flattenDiagnosticMessageText(d.messageText, '\n').replaceAll('__xph_', ''),
		severity: NODE_TYPES.has(d.code) ? 'warning' : 'error',
		source: 'typescript',
		code: `TS${d.code}`,
		start,
		end,
	};
}

/** The server block of a component's source, as the modules that check it. */
export function serverModuleOf(
	filename: string,
	source: string,
	result: Pick<CompileResult, 'virtual' | 'server'>,
): ServerModule | undefined {
	const block = extractServerScript(source, jsServerBlock).blocks[0];
	return block && serverModule(filename, result.virtual.code, result.server, block);
}
