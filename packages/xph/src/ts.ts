/**
 * TypeScript, which runs as a native process that answers over a pipe. Everything that asks it
 * something goes through this module: a question costs a round trip, so the answers about a file
 * are fetched together and kept.
 */
import { existsSync, readFileSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import {
	isExpression,
	isExternalModule,
	isIdentifier,
	isModuleDeclaration,
	isStringLiteral,
	isShorthandPropertyAssignment as isShorthand,
	isStringLiteralLikeNode,
	SyntaxKind,
	type Identifier,
	type Node,
	type ShorthandPropertyAssignment,
	type SourceFile,
} from 'typescript/ast';
import { createFileSystemLayer } from 'typescript/fs';
import {
	all,
	API,
	flattenDiagnosticMessage,
	type Checker as RemoteChecker,
	type CreateProgramOptions,
	type CreateSnapshotProgramParams,
	type Diagnostic,
	type IndexInfo,
	type IndexKind,
	type Program as RemoteProgram,
	type Signature,
	type Snapshot,
	type Symbol,
	type Type,
	TypeFlags,
	type TypeReference,
	type RetainedSourceFile,
} from 'typescript/sync';

export * from 'typescript/ast';
export {
	IndexKind,
	JsxEmit,
	ModuleKind,
	ModuleResolutionKind,
	SymbolFlags,
	TypeFlags,
} from 'typescript/sync';
export type {
	Diagnostic,
	IndexInfo,
	NumberLiteralType,
	Signature,
	StringLiteralType,
	Symbol,
	Type,
	TypeReference,
} from 'typescript/sync';
export type CompilerOptions = CreateSnapshotProgramParams['compilerOptions'];

/** `{ name }`, whose name is always an identifier. */
export const isShorthandPropertyAssignment = (
	node: Node,
): node is ShorthandPropertyAssignment & { readonly name: Identifier } => isShorthand(node);

let client: API | undefined;
/** The process, started when it is first needed. It ends with this one. */
export const api = () => (client ??= new API());

/** Calls `visit` with each child until one returns a truthy value, which it returns. */
export const forEachChild = <T>(node: Node, visit: (child: Node) => T): T | undefined =>
	node.forEachChild(visit);

/** A parsed file that programs with the same file share, so its nodes can be asked about. */
export interface Lease {
	file: SourceFile;
	/** Let TypeScript forget the file. Its nodes stay readable. */
	release(): void;
}
export function lease(name: string, text: string): Lease {
	const retained = api().createSourceFile(name, text);
	return { file: retained.sourceFile, release: () => retained.dispose() };
}

/** Files to let TypeScript forget, which is done for many at once: each request has a cost. */
let parsed: RetainedSourceFile[] = [];

/** The syntax of no text, such as that of a component without frontmatter. */
let empty: SourceFile | undefined;

/** The syntax of `text`; the extension of `name` is its language. */
export function parse(name: string, text: string): SourceFile {
	if (!text) return (empty ??= api().createSourceFile('/empty.ts', '').sourceFile);
	const retained = api().createSourceFile(name, text);
	parsed.push(retained);
	if (parsed.length >= 64) {
		api().batch(...parsed.map((file) => file.dispose.gen()));
		parsed = [];
	}
	return retained.sourceFile;
}

/** Errors in the syntax of a TypeScript file. */
export const syntaxErrors = (text: string): readonly Diagnostic[] =>
	api().transpileModule(text, { reportDiagnostics: true }).diagnostics ?? [];

export const message = (diagnostic: Diagnostic) => flattenDiagnosticMessage(diagnostic, '\n');

/**
 * A branded primitive, such as `string & { [brand]: true }`, as the primitive; others as they are.
 * So is `string & {}`, which keeps the literals next to it in a union, for completions.
 */
export const unbranded = (type: Type): Type =>
	(type.isIntersectionType() && type.getTypes().find((part) => part.flags & PRIMITIVE)) || type;
const PRIMITIVE = TypeFlags.StringLike | TypeFlags.NumberLike | TypeFlags.BooleanLike;

/** Whether a type is that of markup, `JSX.Element`, which is no text although it is a string. */
const isMarkupType = (type: Type) =>
	type.isIntersectionType() &&
	type
		.getTypes()
		.some(
			(part) =>
				!!(part.flags & TypeFlags.Object) &&
				part.getProperties().some((property) => property.name === '__xphMarkup'),
		);

/** The types of a union, or the type itself, without the brands of primitives other than markup. */
export const members = (type: Type): readonly Type[] =>
	(type.isUnionType() ? type.getTypes() : [type]).map((t) => (isMarkupType(t) ? t : unbranded(t)));

/** The name TypeScript uses for a file: it requests and stores names with `/` separators on
 * every platform, so a virtual file must be named this way to be matched by name. */
export const typescriptName = (path: string) => path.replace(/\\/g, '/');

/** Whether a file is one of TypeScript's own libraries, such as `lib.dom.d.ts`. */
export const isLibrary = (path: string) =>
	/[/\\]@typescript[/\\]typescript-[^/\\]+[/\\]lib[/\\]lib\.[^/\\]*\.?d\.ts$/.test(path);

/** Whether a file names other files, which its program then has too. */
export const reachesFiles = (file: SourceFile) =>
	!!(
		file.imports.length ||
		file.referencedFiles.length ||
		file.typeReferenceDirectives.length ||
		file.moduleAugmentations.length
	);

/** Declarations that a file adds to every file of its program, not only to its importers. */
export function hasGlobalEffects(file: SourceFile) {
	if (!isExternalModule(file)) return true;
	return file.statements.some(
		(n) => isModuleDeclaration(n) && (isStringLiteral(n.name) || n.name.text === 'global'),
	);
}

/** The nearest tsconfig.json in `directory` or above it. */
export function findConfig(directory: string): string | undefined {
	for (let at = resolve(directory); ; at = dirname(at)) {
		const file = resolve(at, 'tsconfig.json');
		if (existsSync(file)) return typescriptName(file);
		if (dirname(at) === at) return;
	}
}

/** Snapshots of programs that were dropped without `dispose`, such as those behind a cache. */
const dropped = new FinalizationRegistry<Snapshot>((snapshot) => snapshot.dispose());
/**
 * An empty program for each set of libraries, which others are derived from: TypeScript then has
 * their libraries, but nothing else that could have changed on disk.
 */
const libraries = new Map<string, Snapshot>();
const EMPTY = '/__xph_empty__.ts';

function librariesOf({ lib, target }: CompilerOptions): Snapshot {
	const key = JSON.stringify([lib, target]);
	let empty = libraries.get(key);
	if (!empty) {
		empty = api().createSnapshot({
			fileSystem: createFileSystemLayer([[EMPTY, 'export {};']]),
			createPrograms: [
				{ rootFiles: [EMPTY], compilerOptions: { lib, target, types: [], noEmit: true } },
			],
		});
		libraries.set(key, empty);
		if (libraries.size > 8) {
			const [oldest, unused] = libraries.entries().next().value!;
			libraries.delete(oldest);
			unused.dispose();
		}
	}
	return empty;
}

/**
 * The package.json of each package in `node_modules` that has one of `files`, without its `type`:
 * TypeScript's API cannot answer about a file that it holds in memory in an ES module package.
 */
function untypedPackages(files: Iterable<string>): Map<string, string> {
	const packages = new Map<string, string>();
	const seen = new Set<string>();
	for (const file of files) {
		if (!file.includes('/node_modules/')) continue;
		for (
			let at = dirname(file);
			!seen.has(at) && basename(at) !== 'node_modules';
			at = dirname(at)
		) {
			seen.add(at);
			const path = `${at}/package.json`;
			try {
				const { type, ...rest } = JSON.parse(readFileSync(path, 'utf8'));
				if (type !== undefined) packages.set(path, JSON.stringify(rest));
				break;
			} catch {
				// None here, or not a readable one.
			}
		}
	}
	return packages;
}

/**
 * A program of `files`, by name, and what they import from disk. It never derives from another
 * program of the project, so it sees every change on disk.
 */
export function createProgram(
	files: ReadonlyMap<string, string>,
	compilerOptions: CompilerOptions,
	{
		roots = [],
		unsaved = new Map(),
		...options
	}: CreateProgramOptions & {
		/** Other files on disk that belong to the program. */
		roots?: string[];
		/** Unsaved text of files on disk, for when the program's files import them. */
		unsaved?: ReadonlyMap<string, string>;
	} = {},
): Program {
	const snapshot = librariesOf(compilerOptions).update({
		fileSystem: createFileSystemLayer([...untypedPackages(files.keys()), ...unsaved, ...files]),
		createPrograms: [{ rootFiles: [...files.keys(), ...roots], compilerOptions, options }],
	});
	return new Program(snapshot, files);
}

/** Errors in a file's syntax, and in its types. */
export interface FileDiagnostics {
	syntax: Diagnostic[];
	types: Diagnostic[];
}

export class Program {
	readonly checker: Checker;
	private names?: readonly string[];
	private readonly program: RemoteProgram;
	private readonly errors = new Map<string, FileDiagnostics>();

	constructor(
		private readonly snapshot: Snapshot,
		/** The files it was made of, by name. */
		readonly files: ReadonlyMap<string, string>,
	) {
		this.program = snapshot.operation.createdPrograms!.at(-1)!;
		this.checker = new Checker(this, this.program.getProject().checker);
		dropped.register(this, snapshot, this);
	}

	/** The names of its files. */
	get fileNames(): readonly string[] {
		return (this.names ??= this.program.getSourceFileNames());
	}

	/** The files that are neither its own nor TypeScript's libraries. */
	get imported(): string[] {
		return this.fileNames.filter((name) => !this.files.has(name) && !isLibrary(name));
	}

	sourceFile(name: string): SourceFile | undefined {
		return this.program.getSourceFile(name);
	}

	/**
	 * Errors in one of the program's own files. The first call checks the files `among`, by default
	 * all of the program's own, which TypeScript does in parallel.
	 */
	diagnostics(name: string, among: Iterable<string> = this.files.keys()): FileDiagnostics {
		const known = this.errors.get(name);
		if (known) return known;
		const names = [...new Set([name, ...among])];
		for (const each of names) this.errors.set(each, { syntax: [], types: [] });
		const [syntax, types] = api().batch(
			this.program.getSyntacticDiagnostics.gen(names),
			this.program.getSemanticDiagnostics.gen(names),
		);
		for (const d of syntax) this.errors.get(d.fileName!)?.syntax.push(d);
		for (const d of types) this.errors.get(d.fileName!)?.types.push(d);
		return this.errors.get(name)!;
	}

	/** The files each file imports, by the specifier; undefined for those that are not found. */
	importsOf(names: readonly string[]): Map<string, string | undefined>[] {
		const files = names.length
			? api().batch(...names.map((name) => this.program.getSourceFile.gen(name)))
			: [];
		const imports = files.flatMap((file, i) =>
			file!.imports.filter(isStringLiteralLikeNode).map((specifier) => ({ i, file, specifier })),
		);
		const resolved = imports.length
			? api().batch(
					...imports.map(({ file, specifier }) =>
						this.program.getResolvedModuleFromModuleSpecifier.gen(specifier, file!.fileName),
					),
				)
			: [];
		const result = names.map(() => new Map<string, string | undefined>());
		for (const [at, { i, specifier }] of imports.entries()) {
			const file = resolved[at]?.resolvedFileName;
			result[i].set(specifier.text, file && typescriptName(file));
		}
		return result;
	}

	dispose() {
		dropped.unregister(this);
		this.snapshot.dispose();
	}
}

/** Whether an identifier refers to a value, instead of naming a member, an attribute or a tag. */
function isReference(node: Node) {
	const parent = node.parent as Node & { name?: Node; tagName?: Node };
	if (parent.kind === SyntaxKind.VariableDeclaration) return true;
	return parent.name !== node && parent.tagName !== node;
}

const MARKUP = new Set([
	SyntaxKind.JsxElement,
	SyntaxKind.JsxSelfClosingElement,
	SyntaxKind.JsxOpeningElement,
	SyntaxKind.JsxFragment,
	SyntaxKind.JsxAttributes,
	SyntaxKind.JsxExpression,
]);
const isMarkup = (node: Node) => MARKUP.has(node.kind);

/** The type checker of a program. It asks about all of a file at once, and keeps the answers. */
export class Checker {
	private readonly types = new Map<Node, Type>();
	private readonly symbols = new Map<Node, Symbol | undefined>();
	private readonly arrays = new Map<Type, boolean>();
	private readonly nonNullable = new Map<Type, Type>();
	private readonly arguments = new Map<Type, readonly Type[]>();
	private readonly loaded = new Set<Type>();
	private readonly asked = new Set<SourceFile>();

	constructor(
		/** Keeps the program alive while its checker is used. */
		readonly program: Program,
		private readonly remote: RemoteChecker,
	) {}

	/**
	 * Ask about the expressions of one of the program's own files that code is generated from. The
	 * answers are most of what TypeScript sends; any other node is asked about when it is needed.
	 */
	private ask(node: Node) {
		const file = node.getSourceFile();
		if (this.asked.has(file)) return;
		this.asked.add(file);
		if (!this.program.files.has(file.fileName)) return;
		const expressions: Node[] = [];
		const names: Node[] = [];
		const visit = (node: Node): void => {
			if (isIdentifier(node)) {
				if (isReference(node)) {
					names.push(node);
					expressions.push(node);
				}
			} else if (isExpression(node) && !isMarkup(node)) expressions.push(node);
			node.forEachChild(visit);
		};
		// Declarations before the expressions are only read through them.
		for (const statement of file.statements)
			if (statement.kind === SyntaxKind.FunctionDeclaration) visit(statement);
		if (!expressions.length) return;
		const [types, symbols] = api().batch(
			this.remote.getTypeAtLocation.gen(expressions),
			this.remote.getSymbolAtLocation.gen(names),
		);
		expressions.forEach((node, i) => types[i] && this.types.set(node, types[i]));
		names.forEach((node, i) => this.symbols.set(node, symbols[i]));
		const distinct = [...new Set(types)].filter(Boolean);
		// Their results are kept by the type itself.
		const unions = distinct.filter((type) => type.isUnionType());
		if (unions.length) api().batch(...unions.map((type) => type.getTypes.gen()));
		const objects = distinct.filter((type) => type.isObjectType() && !this.arrays.has(type));
		if (objects.length)
			api()
				.batch(...objects.map((type) => this.remote.isArrayType.gen(type)))
				.forEach((is, i) => this.arrays.set(objects[i], is));
	}

	/**
	 * Ask at once for what describes these types and the members of unions: their names, and
	 * their elements, or their signatures, indexes and properties.
	 */
	load(types: readonly Type[]) {
		const fresh = types.filter((type) => !this.loaded.has(type));
		const unions = fresh.filter((type) => type.isUnionType());
		if (unions.length) api().batch(...unions.map((type) => type.getTypes.gen()));
		const objects = [...new Set(fresh.flatMap(members))].filter(
			(type) => type.isObjectType() && !this.loaded.has(type),
		);
		for (const type of [...fresh, ...objects]) this.loaded.add(type);
		if (!objects.length) return;
		const unknown = objects.filter((type) => !this.arrays.has(type));
		const [, are] = api().batch(
			all(...objects.map((type) => type.getSymbol.gen())),
			all(...unknown.map((type) => this.remote.isArrayType.gen(type))),
		);
		unknown.forEach((type, i) => this.arrays.set(type, are[i]));
		// An array's own members, such as `map`, are many and never read.
		const isArray = (type: Type) =>
			this.arrays.get(type) || type.getSymbol()?.name === 'ReadonlyArray';
		const lists = objects.filter(isArray) as TypeReference[];
		const others = objects.filter((type) => !isArray(type) && !type.isTupleType());
		const [elements] = api().batch(
			all(...lists.map((type) => this.remote.getTypeArguments.gen(type))),
			all(...others.map((type) => type.getCallSignatures.gen())),
			all(...others.map((type) => type.getIndexInfos.gen())),
			all(...others.map((type) => type.getProperties.gen())),
		);
		lists.forEach((type, i) => this.arguments.set(type, elements[i]));
	}

	getTypeAtLocation(node: Node): Type {
		this.ask(node);
		let type = this.types.get(node);
		if (!type) this.types.set(node, (type = this.remote.getTypeAtLocation(node)));
		return type;
	}
	getSymbolAtLocation(node: Node): Symbol | undefined {
		this.ask(node);
		if (!this.symbols.has(node)) this.symbols.set(node, this.remote.getSymbolAtLocation(node));
		return this.symbols.get(node);
	}
	/** Where one of the program's own files declares a symbol; undefined for other files. */
	declaration(symbol: Symbol | undefined): Node | undefined {
		const handle = symbol?.valueDeclaration;
		return handle && this.own(handle.path) ? handle.resolve() : undefined;
	}
	/** The first declaration of a symbol, a type's included, in the program's own files. */
	firstDeclaration(symbol: Symbol | undefined): Node | undefined {
		const handle = symbol?.declarations[0];
		return handle && this.own(handle.path) ? handle.resolve() : undefined;
	}
	private paths?: Set<string>;
	private own(path: string) {
		this.paths ??= new Set(
			[...this.program.files.keys()].map((name) => this.program.sourceFile(name)!.path),
		);
		return this.paths.has(path);
	}
	isArrayType(type: Type): boolean {
		if (!type.isObjectType()) return false;
		let is = this.arrays.get(type);
		if (is === undefined) this.arrays.set(type, (is = this.remote.isArrayType(type)));
		return is;
	}
	isTypeAssignableTo(source: Type, target: Type): boolean {
		return this.remote.isTypeAssignableTo(source, target);
	}
	isTupleType(type: Type): boolean {
		return type.isTupleType();
	}
	getNonNullableType(type: Type): Type {
		// Only these can include null or undefined.
		if (type.isObjectType()) return type;
		let result = this.nonNullable.get(type);
		if (!result) this.nonNullable.set(type, (result = this.remote.getNonNullableType(type)));
		return result;
	}
	getShorthandAssignmentValueSymbol(node: Node): Symbol | undefined {
		return this.remote.getShorthandAssignmentValueSymbol(node);
	}
	getTypeOfSymbol(symbol: Symbol): Type {
		return this.remote.getTypeOfSymbol(symbol);
	}
	/** The types of properties or parameters, in their order. */
	getTypesOfSymbols(symbols: readonly Symbol[]): readonly Type[] {
		return symbols.length ? this.remote.getTypeOfSymbol(symbols) : [];
	}
	getTypeArguments(type: TypeReference): readonly Type[] {
		return this.arguments.get(type) ?? this.remote.getTypeArguments(type);
	}
	getIndexInfosOfType(type: Type): readonly IndexInfo[] {
		return type.getIndexInfos();
	}
	getIndexInfoOfType(type: Type, kind: IndexKind): IndexInfo | undefined {
		return this.remote.getIndexInfoOfType(type, kind);
	}
	getPropertyOfType(type: Type, name: string): Symbol | undefined {
		return this.remote.getPropertyOfType(type, name);
	}
	getTypeFromTypeNode(node: Parameters<RemoteChecker['getTypeFromTypeNode']>[0]): Type {
		return this.remote.getTypeFromTypeNode(node);
	}
	getContextualType(node: Parameters<RemoteChecker['getContextualType']>[0]): Type | undefined {
		return this.remote.getContextualType(node);
	}
	resolveName(name: string, meaning: Parameters<RemoteChecker['resolveName']>[1]) {
		return this.remote.resolveName(name, meaning);
	}
	getDeclaredTypeOfSymbol(symbol: Symbol): Type {
		return this.remote.getDeclaredTypeOfSymbol(symbol);
	}
	getParameters(signature: Signature): readonly Symbol[] {
		return signature.getParameters();
	}
	typeToString(type: Type): string {
		return this.remote.typeToString(type);
	}
}
