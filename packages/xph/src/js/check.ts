import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, dirname, isAbsolute, resolve } from 'node:path';
import * as ts from '../ts.js';
import { extractServerScript, type ServerBlock } from '../source.js';
import { expressionOptions } from '../typescript-host.js';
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
	for (const statement of ts.parse('/types.tsx', code).statements) {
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
		file: ts.typescriptName(filename + '.types.tsx'),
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
	return { file: ts.typescriptName(filename + '.server.ts'), code, mappings, types };
}

/** The `@types` directory with Node's types that code in `directory` uses. */
function nodeTypesRoot(directory: string): string | undefined {
	for (let at = resolve(directory); ; at = dirname(at)) {
		const types = resolve(at, 'node_modules/@types');
		if (existsSync(resolve(types, 'node/package.json'))) return ts.typescriptName(types);
		if (dirname(at) === at) return;
	}
}

/** A tsconfig.json and the files it extends. */
function configFiles(config: string, found = new Set<string>()): Set<string> {
	if (found.has(config)) return found;
	found.add(config);
	const bases = [
		(ts.api().readConfigFile(config).config as { extends?: unknown } | undefined)?.extends ?? [],
	].flat() as unknown[];
	for (const base of bases) {
		if (typeof base !== 'string') continue;
		const local = /^\.\.?(?:[/\\]|$)/.test(base) || isAbsolute(base);
		const path = local ? resolve(dirname(config), base) : base;
		for (const candidate of [path, path + '.json', path + '/tsconfig.json'])
			try {
				const file = local ? candidate : createRequire(config).resolve(candidate);
				if (!file.endsWith('.json') || !existsSync(file)) continue;
				configFiles(file, found);
				break;
			} catch {
				// Not in the package, or not exported by it.
			}
		// It may be created where it is missing.
		if (local && !existsSync(path)) found.add(path.endsWith('.json') ? path : path + '.json');
	}
	return found;
}

/**
 * Compiler options of a component's server block: the project's, from the nearest tsconfig.json.
 * Without one, `isReported` lets plain JavaScript pass. The config files read are added to `inputs`.
 */
export function serverOptions(directory: string, inputs?: Set<string>): ts.CompilerOptions {
	const config = ts.findConfig(directory);
	if (config && inputs) for (const file of configFiles(config)) inputs.add(resolve(file));
	const project: ts.CompilerOptions = config
		? ts.api().parseConfigFile(config).options
		: {
				strict: true,
				target: ts.ScriptTarget.ES2024,
				module: ts.ModuleKind.ESNext,
				moduleResolution: ts.ModuleResolutionKind.Bundler,
				allowJs: true,
				resolveJsonModule: true,
			};
	const nodeTypes = nodeTypesRoot(directory);
	return {
		...project,
		types: project.types ?? (nodeTypes ? ['node'] : []),
		// Without a tsconfig.json, TypeScript would look for them from its own directory.
		...(!config && nodeTypes ? { typeRoots: [nodeTypes] } : {}),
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
		.api()
		.parseConfigFile(configFilePath)
		.fileNames.filter(
			(name) =>
				/\.d\.[cm]?ts$/.test(name) &&
				existsSync(name) &&
				ts.hasGlobalEffects(ts.parse(name, readFileSync(name, 'utf8'))),
		);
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

const inPackage = (path: string) => path.split(/[/\\]/).includes('node_modules');

/** The last programs, whose unchanged files, such as Node's types, the next check reuses. */
const programs = new Map<string, ts.Program>();

type Resolutions = NonNullable<
	NonNullable<Parameters<ReturnType<typeof ts.api>['createModuleResolver']>[1]>['moduleResolutions']
>;

function createProgram(
	modules: ServerModule[],
	directory: string,
	options: ts.CompilerOptions,
): { program: ts.Program; missing: string[] } {
	const virtual = new Map<string, string>();
	for (const { file, code, types } of modules) virtual.set(file, code).set(types.file, types.code);
	const blocks = new Set(modules.map(({ file }) => file));
	const roots = globalDeclarations(options);
	const entries: Resolutions['entries'] = [];
	const missing = new Set<string>();
	let program = ts.createProgram(virtual, options, { roots });
	// The frontmatter, and the types it imports, may use imports that the project's options do not
	// allow. Unresolved, they would silently turn its types into `any`, so such an import is
	// resolved as the frontmatter's own check does. What it leads to can have more of them.
	for (const seen = new Set<string>(); ;) {
		const found = entries.length;
		const names = [...virtual.keys(), ...program.imported].filter((name) => !inPackage(name));
		const unresolved = program
			.importsOf(names)
			.flatMap((imports, i) =>
				[...imports]
					.filter(([, resolved]) => !resolved)
					.map(([specifier]) => ({ name: names[i], specifier, from: dirname(names[i]) })),
			);
		// A block's own import must follow the project's options, also when a type imports the same.
		const strict = new Set(
			unresolved.filter(({ name }) => blocks.has(name)).map((i) => `${i.from}\0${i.specifier}`),
		);
		for (const { specifier, from } of unresolved) {
			const key = `${from}\0${specifier}`;
			if (seen.has(key)) continue;
			seen.add(key);
			const lookups = [resolveImport(specifier, from, options)];
			if (!strict.has(key)) {
				const lookup = resolveImport(specifier, from, expressionOptions);
				if (lookup.file) {
					entries.push({
						moduleName: specifier,
						containingDirectory: from,
						result: { resolvedFileName: lookup.file },
					});
					continue;
				}
				lookups.push(lookup);
			}
			for (const { tried } of lookups)
				for (const path of tried) if (!inPackage(path)) missing.add(resolve(path));
		}
		if (entries.length === found) break;
		program.dispose();
		const moduleResolver = ts
			.api()
			.createModuleResolver(options, { moduleResolutions: { fallback: 'resolve', entries } });
		program = ts.createProgram(virtual, options, { roots, moduleResolver });
		moduleResolver.dispose();
	}
	const key = JSON.stringify([directory, options]);
	programs.get(key)?.dispose();
	programs.set(key, program);
	return { program, missing: [...missing] };
}

/** The file an import leads to, or the places where it was looked for. */
function resolveImport(specifier: string, from: string, options: ts.CompilerOptions) {
	const resolver = ts.api().createModuleResolver({ ...options, traceResolution: true });
	const { resolvedModule, trace = [] } = resolver.resolveModuleName(specifier, from);
	resolver.dispose();
	return {
		file: resolvedModule?.resolvedFileName,
		tried: trace.flatMap((line) => {
			const file = /^File '(.+)' does not exist\.$/.exec(line)?.[1];
			if (file) return file;
			// The only line about a file whose directory does not exist either.
			const candidate = /candidate module location '(.+?)'/.exec(line)?.[1];
			return candidate ? ['', '.ts', '.tsx', '.d.ts', '.js'].map((end) => candidate + end) : [];
		}),
	};
}

/** Modules by the result they are of, which a builder reuses for unchanged components. */
const modules = new WeakMap<CompileResult, ServerModule>();
function moduleOf(result: CompileResult, filename: string, block: ServerBlock): ServerModule {
	let module = modules.get(result);
	if (!module) {
		module = serverModule(filename, result.virtual.code, result.server, block);
		modules.set(result, module);
	}
	return module;
}

/**
 * Type-check the server blocks of compiled components: that they return their `Server`, with the
 * types of `Props` and of what they import. Project files read are added to `inputs`, with the
 * places where a missing import may be created. Those that the blocks run are also added to `run`:
 * the rest are read only for types, such as the islands that the frontmatter imports.
 */
export function checkServerBlocks(
	results: CompileResult[],
	inputs: string[] = [],
	run?: Set<string>,
): Diagnostic[][] {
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
	for (const [index, result] of results.entries()) {
		const { js } = result;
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
			module: moduleOf(result, filename, block),
			block,
		});
	}
	for (const { options, directory, members } of groups.values()) {
		const { program, missing } = createProgram(
			members.map(({ module }) => module),
			directory,
			options,
		);
		const blocks = members.map(({ module }) => module.file);
		for (const name of program.imported) read.add(resolve(name));
		for (const path of missing) read.add(path);
		if (run) for (const path of importedBy(program, members)) run.add(resolve(path));
		for (const { index, module, block } of members) {
			const { syntax, types } = program.diagnostics(module.file, blocks);
			for (const d of syntax.length ? syntax : types)
				if (isReported(d, options)) diagnostics[index].push(mapDiagnostic(d, module, block));
		}
	}
	for (const path of read) if (!inPackage(path) && !inputs.includes(path)) inputs.push(path);
	return diagnostics;
}

/** The project's files that server blocks import, directly or through others. */
function importedBy(program: ts.Program, members: { module: ServerModule }[]): Set<string> {
	const types = new Set(members.map(({ module }) => module.types.file));
	// Without `allowJs`, a JavaScript file resolves but is not in the program.
	const readable = new Set(program.imported);
	const found = new Set<string>();
	let names = members.map(({ module }) => module.file);
	while (names.length) {
		const next = new Set<string>();
		for (const imports of program.importsOf(names))
			for (const file of imports.values())
				if (file && !types.has(file) && !found.has(file) && !inPackage(file)) next.add(file);
		for (const file of next) found.add(file);
		names = [...next].filter((file) => readable.has(file));
	}
	return found;
}

function mapDiagnostic(d: ts.Diagnostic, module: ServerModule, block: ServerBlock): Diagnostic {
	const at = d.pos;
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
		? Math.min(mapping.sourceEnd, start + Math.max(1, d.end - d.pos))
		: after
			? blockEnd
			: block.contentStart;
	const missingReturn = [2355, 2366, 7030].includes(d.code) && !mapping;
	return {
		message: missingReturn
			? 'The server block must return `Server` on every path.'
			: ts.message(d).replaceAll('__xph_', ''),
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
