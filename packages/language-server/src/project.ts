import { resolve, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { createBuilder, type CompileResult, type Config } from 'xph';

/** The project's directory: the config's, or the one the editor opened. */
export const projectRoot = (config: Partial<Config>, rootUri?: string) =>
	config.root
		? resolve(config.root)
		: rootUri?.startsWith('file:')
			? fileURLToPath(rootUri)
			: process.cwd();

/** The id a build gives a component: its path in srcDir without the extension. */
export const componentId = (config: Partial<Config>, root: string, file: string) =>
	relative(resolve(root, config.srcDir ?? 'src'), file)
		.split(sep)
		.join('/')
		.replace(/\.xph$/, '');

/**
 * The generated files of a project as a build would write them now, with the components open in
 * the editor as they are there. Languages that check a component together with its package or
 * crate then see current code, whenever the project was last built.
 */
export class GeneratedProject {
	private builder?: ReturnType<typeof createBuilder>;
	/** The components on disk, by id. */
	private saved?: Promise<Map<string, CompileResult>>;
	/** The last version of each open component that compiled to code, by id. */
	private open = new Map<string, CompileResult>();

	constructor(
		private config: Config,
		private root: string,
		/** The code of a component; undefined when it has errors that leave none. */
		private code: (result: CompileResult) => string | undefined,
		private linkFiles: (components: { id: string; result: CompileResult }[]) => Map<string, string>,
	) {}

	id(uri: string) {
		return componentId(this.config, this.root, fileURLToPath(uri));
	}

	/** The project's generated files; undefined when it cannot be compiled. */
	async link(uri: string, result: CompileResult): Promise<Map<string, string> | undefined> {
		if (this.code(result)) this.open.set(this.id(uri), result);
		this.saved ??= this.compile();
		try {
			const components = new Map([...(await this.saved), ...this.open]);
			return this.linkFiles(
				[...components]
					.filter(([, component]) => this.code(component))
					.map(([id, component]) => ({ id, result: component }))
					.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
			);
		} catch {
			// Such as a circular import, which the component's own diagnostics report.
			return undefined;
		}
	}

	private async compile() {
		this.builder ??= createBuilder({ ...this.config, root: this.root });
		const { components } = await this.builder({ write: false, check: false, bundle: false });
		return this.byId(components);
	}

	/** Use a build's components instead of compiling the project. */
	use(components: Map<string, CompileResult>) {
		this.saved = Promise.resolve(this.byId(components));
	}

	private byId(components: Map<string, CompileResult>) {
		return new Map(
			[...components].map(([file, result]) => [componentId(this.config, this.root, file), result]),
		);
	}

	/** Compile again when files that components are made of changed on disk. */
	filesChanged(changes: { uri: string }[]) {
		if (changes.some(({ uri }) => /\.(?:xph|[cm]?[jt]sx?)$/.test(uri))) this.saved = undefined;
	}

	close(uri: string) {
		if (uri.startsWith('file:')) this.open.delete(this.id(uri));
	}
}

/**
 * Where a component's frontmatter declares `Props` or `Server`, or the member of it whose name
 * `matches`. Undefined when it is not written there, such as an imported or computed type.
 */
export function contractSpan(
	source: string,
	type: string,
	matches?: (member: string) => boolean,
): { start: number; end: number } | undefined {
	const front = /^---[^\S\r\n]*\r?\n([\s\S]*?)^---/m.exec(source);
	if (front?.index !== 0) return;
	const offset = front[0].indexOf('\n') + 1;
	const file = ts.createSourceFile('frontmatter.ts', front[1], ts.ScriptTarget.Latest, true);
	for (const statement of file.statements) {
		if (!ts.isInterfaceDeclaration(statement) && !ts.isTypeAliasDeclaration(statement)) continue;
		if (statement.name.text !== type) continue;
		const members = ts.isInterfaceDeclaration(statement)
			? statement.members
			: ts.isTypeLiteralNode(statement.type)
				? statement.type.members
				: [];
		const name = matches
			? members.find(
					({ name }) =>
						name && (ts.isIdentifier(name) || ts.isStringLiteral(name)) && matches(name.text),
				)?.name
			: statement.name;
		return name && { start: offset + name.getStart(file), end: offset + name.end };
	}
}
