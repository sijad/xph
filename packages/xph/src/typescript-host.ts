import ts from 'typescript';
import { dirname, isAbsolute, resolve, sep } from 'node:path';

// Only TypeScript's bundled libraries are immutable for this process. Project
// files must be read afresh so rebuilds see edits and deleted imports.
const libraryPrefix = dirname(ts.getDefaultLibFilePath({})) + sep;
const libraries = new Map<string, ts.SourceFile>();
const typescriptPackage = dirname(libraryPrefix) + sep;
const packageFiles = new Map<string, { exists: boolean; text?: string }>();
const programs = new Map<string, { options: string; program: ts.Program }>();
/** The name TypeScript uses for a file: it requests and stores names with `/` separators on
 * every platform, so a virtual file must be named this way to be matched by name. */
export const typescriptName = (path: string) => path.replace(/\\/g, '/');
export const isLibrary = (path: string) =>
	path.startsWith(libraryPrefix) && /^lib\.[^/\\]+\.d\.ts$/.test(path.slice(libraryPrefix.length));

/** Reuse program structure only when all dependencies are bundled libraries.
 * The virtual root is still supplied afresh by the host on every compilation. */
export function expressionProgram(
	file: ts.SourceFile,
	options: ts.CompilerOptions,
	host: ts.CompilerHost,
): ts.Program {
	const references = ts.preProcessFile(file.text, true);
	const local =
		!references.importedFiles.length &&
		!references.referencedFiles.length &&
		!references.typeReferenceDirectives.length &&
		!references.libReferenceDirectives.length;
	const key = JSON.stringify(options);
	const previous = programs.get(file.fileName);
	const program = ts.createProgram(
		[file.fileName],
		options,
		host,
		local && previous?.options === key ? previous.program : undefined,
	);
	programs.delete(file.fileName);
	if (
		local &&
		program.getSourceFiles().every((source) => source === file || isLibrary(source.fileName))
	) {
		programs.set(file.fileName, { options: key, program });
		// Keep a bounded working set for repeated editor queries and small rebuilds.
		if (programs.size > 8) programs.delete(programs.keys().next().value!);
	}
	return program;
}

/** Compiler options of every template expression program; shared programs require one set. */
export const expressionOptions: ts.CompilerOptions = {
	strict: true,
	target: ts.ScriptTarget.ES2022,
	module: ts.ModuleKind.ESNext,
	moduleResolution: ts.ModuleResolutionKind.Bundler,
	jsx: ts.JsxEmit.Preserve,
	noEmit: true,
	allowJs: true,
	allowImportingTsExtensions: true,
	skipLibCheck: true,
	types: [],
	lib: ['lib.es2022.d.ts'],
};

/** Declarations that a file adds to every file of its program, not only to its importers. */
export function hasGlobalEffects(file: ts.SourceFile) {
	if (!ts.isExternalModule(file)) return true;
	return file.statements.some(
		(n) =>
			ts.isModuleDeclaration(n) &&
			(!!(n.flags & ts.NodeFlags.GlobalAugmentation) || ts.isStringLiteral(n.name)),
	);
}

/**
 * One program, and so one type checker, for the template expressions of every component a
 * build compiles. Each virtual file is a module, so components only share what they import.
 * A component that reaches a file declaring globals gets its own program instead, because
 * those globals would otherwise be visible to every other component in the shared program.
 *
 * Files are added while components are prepared; the program is created on the first request,
 * and a file added after that compiles with its own program.
 */
export class SharedExpressionPrograms {
	private members = new Map<string, ts.SourceFile>();
	private created = false;
	private shared?: ts.Program;
	private reached = new Map<string, string[]>();

	constructor(
		/** The previous build's program, reused only when it holds no project files. */
		private readonly previous?: ts.Program,
	) {}

	add(file: ts.SourceFile) {
		if (!this.created) this.members.set(file.fileName, file);
	}

	/** The shared program containing `file`, or undefined when it needs its own program. */
	program(file: ts.SourceFile): ts.Program | undefined {
		if (!this.created) this.create();
		return this.shared && this.reached.has(file.fileName) ? this.shared : undefined;
	}

	/** Project files that `file` reaches in the shared program. */
	files(file: ts.SourceFile): string[] {
		return this.reached.get(file.fileName) ?? [];
	}

	/** The program to pass to the next build, when it may be reused. */
	get reusable(): ts.Program | undefined {
		return this.shared &&
			this.shared
				.getSourceFiles()
				.every((source) => this.members.has(source.fileName) || isLibrary(source.fileName))
			? this.shared
			: undefined;
	}

	private create() {
		this.created = true;
		let names = [...this.members.keys()];
		while (names.length > 1) {
			const host = compilerHost(expressionOptions),
				original = host.getSourceFile;
			host.getSourceFile = (name, version, ...rest) =>
				this.members.get(name) ?? original(name, version, ...rest);
			const program = ts.createProgram(names, expressionOptions, host, this.reusablePrevious());
			const reached = this.reach(program, names, host);
			if (!reached) return;
			const isolated = new Set(
				names.filter((name) =>
					reached.get(name)!.some((file) => hasGlobalEffects(program.getSourceFile(file)!)),
				),
			);
			if (!isolated.size) {
				this.shared = program;
				for (const [name, files] of reached)
					this.reached.set(
						name,
						files.map((f) => resolve(f)),
					);
				return;
			}
			names = names.filter((name) => !isolated.has(name));
		}
	}

	private reusablePrevious() {
		const previous = this.previous;
		return previous
			?.getSourceFiles()
			.every((source) => source.fileName.endsWith('.xph.tsx') || isLibrary(source.fileName))
			? previous
			: undefined;
	}

	/**
	 * The project files each member imports, directly or transitively. A project file that no
	 * walk reaches (an unusual reference) is attributed to every member; when such a file
	 * declares globals, the members cannot be told apart and nothing is shared.
	 */
	private reach(program: ts.Program, names: string[], host: ts.CompilerHost) {
		const cache = ts.createModuleResolutionCache(
			host.getCurrentDirectory(),
			(name) => (host.useCaseSensitiveFileNames() ? name : name.toLowerCase()),
			expressionOptions,
		);
		const imports = new Map<string, string[]>();
		const importsOf = (file: ts.SourceFile) => {
			let found = imports.get(file.fileName);
			if (found) return found;
			const references = ts.preProcessFile(file.text, true, true);
			found = [];
			for (const { fileName } of references.importedFiles) {
				const resolved = ts.resolveModuleName(
					fileName,
					file.fileName,
					expressionOptions,
					host,
					cache,
				).resolvedModule;
				const source = resolved && program.getSourceFile(resolved.resolvedFileName);
				if (source) found.push(source.fileName);
			}
			for (const { fileName } of references.referencedFiles) {
				const source = program.getSourceFile(resolve(dirname(file.fileName), fileName));
				if (source) found.push(source.fileName);
			}
			imports.set(file.fileName, found);
			return found;
		};
		const reached = new Map<string, string[]>();
		const all = new Set<string>();
		for (const name of names) {
			const seen = new Set<string>();
			const queue = [...importsOf(program.getSourceFile(name)!)];
			while (queue.length) {
				const next = queue.pop()!;
				if (seen.has(next) || this.members.has(next) || isLibrary(next)) continue;
				seen.add(next);
				all.add(next);
				queue.push(...importsOf(program.getSourceFile(next)!));
			}
			reached.set(name, [...seen]);
		}
		const unreached = program
			.getSourceFiles()
			.filter(
				(source) =>
					!all.has(source.fileName) &&
					!this.members.has(source.fileName) &&
					!isLibrary(source.fileName),
			);
		if (unreached.some(hasGlobalEffects)) return undefined;
		for (const files of reached.values()) files.push(...unreached.map((source) => source.fileName));
		return reached;
	}
}

export function compilerHost(options: ts.CompilerOptions): ts.CompilerHost {
	const host = ts.createCompilerHost(options);
	// Bundled libraries live under node_modules, so every new program looks up their package
	// scope (TypeScript's own package.json) again. That package is immutable for this process.
	const { fileExists, readFile } = host;
	host.fileExists = (name) => {
		const path = isAbsolute(name) ? name : resolve(name);
		if (!path.startsWith(typescriptPackage)) return fileExists.call(host, name);
		let exists = packageFiles.get(path)?.exists;
		if (exists === undefined)
			packageFiles.set(path, { exists: (exists = fileExists.call(host, name)) });
		return exists;
	};
	host.readFile = (name) => {
		const path = isAbsolute(name) ? name : resolve(name);
		if (!path.startsWith(typescriptPackage)) return readFile.call(host, name);
		const cached = packageFiles.get(path);
		if (cached && 'text' in cached) return cached.text;
		const text = readFile.call(host, name);
		packageFiles.set(path, { exists: text !== undefined, text });
		return text;
	};
	const original = host.getSourceFile;
	// Program source-file options also contain package metadata. Serializing that
	// for every library load dominated cache hits; compiler options are fixed here.
	const optionsKey = JSON.stringify(options);
	host.getSourceFile = (name, version, onError, fresh) => {
		const path = isAbsolute(name) ? name : resolve(name);
		if (!isLibrary(path)) return original(name, version, onError, fresh);
		const parseKey =
			typeof version === 'number'
				? version
				: `${version.languageVersion}:${version.impliedNodeFormat}:${version.jsDocParsingMode}`;
		const key = `${path}:${optionsKey}:${parseKey}`;
		const cached = libraries.get(key);
		if (cached && !fresh) return cached;
		const file = original(name, version, onError, fresh);
		if (file) libraries.set(key, file);
		return file;
	};
	return host;
}
