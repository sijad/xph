import type { JsComponent } from './js/emit.js';
import type { Island } from './islands.js';
import type { RustTypeDef } from './rust/types.js';
import type { TypeDef } from './typed/types.js';
import type { TargetBackend } from './target.js';
import type { Plugin } from 'rolldown';
/** A string of trusted or sanitized HTML, which templates write without escaping. */
export type SafeHTML = string & { readonly [Symbol.toStringTag]: 'SafeHTML' };
export interface Diagnostic {
	message: string;
	severity: 'error' | 'warning';
	start: number;
	end: number;
	source: 'xph' | 'typescript' | 'php' | 'rust' | 'go';
	filename?: string;
	/** A stable identifier, such as `TS2304` or `unsupported-directive`. */
	code?: string;
	/** How to fix it, when xph knows. */
	hint?: string;
}
export interface Mapping {
	generatedStart: number;
	generatedEnd: number;
	sourceStart: number;
	sourceEnd: number;
}
export type Contract =
	/**
	 * `pattern` keeps a template literal type, such as `` `a_${string}` ``, for type-checking. `html`
	 * is for `SafeHTML`.
	 */
	| { kind: 'string'; pattern?: string; html?: true }
	| { kind: 'number' | 'boolean' | 'null' }
	| { kind: 'literal'; value: string | number | boolean }
	| { kind: 'array'; element: Contract }
	/** JavaScript's `Date`, and `Map` with keys of one type. */
	| { kind: 'date' }
	| { kind: 'map'; key: 'string' | 'number'; value: Contract }
	| {
			kind: 'function';
			/** An `optional` parameter's type leaves out `undefined`, as that of an optional field does. */
			parameters: { name: string; type: Contract; optional?: true }[];
			returns: Contract;
	  }
	| {
			kind: 'object';
			fields: Record<string, { type: Contract; optional: boolean }>;
			index?: { key: 'string' | 'number'; value: Contract };
	  }
	| { kind: 'union'; types: Contract[] };
export interface Asset {
	type: 'css' | 'js';
	content: string;
	filename: string;
	/** Internal module loaded by another asset. */
	imported?: boolean;
	/** Frontmatter CSS import: loads before the component's dependencies, as imported. */
	leading?: boolean;
	/** The script that loads the component's islands. */
	islands?: boolean;
}
export type ScopedStyleStrategy = 'where' | 'class' | 'attribute';
/** The language components compile to. */
export type Target = 'php' | 'rust' | 'go' | 'js';
/** An external language server that xph lsp runs and proxies for `<script is:server>` code. */
export interface LanguageServerOptions {
	command: string;
	args?: string[];
	initializationOptions?: Record<string, unknown>;
	settings?: Record<string, unknown>;
}
/** Options of the PHP target. */
export interface PhpOptions {
	/** The PHP that checks generated code and runs `xph render`. Defaults to `php` on PATH. */
	executable?: string;
	/** Proxy a PHP language server for server blocks in xph lsp, for example Intelephense over stdio. */
	languageServer?: LanguageServerOptions;
}
/** Options of the Rust target. */
export interface RustOptions {
	/**
	 * Proxy rust-analyzer for server blocks in xph lsp, for example `{ command: 'rust-analyzer' }`.
	 * It overlays each component's generated module in the crate, so the crate must have been
	 * built once. Off by default: it runs a second rust-analyzer beside the editor's.
	 */
	languageServer?: LanguageServerOptions;
	/**
	 * Also derive serde's `Serialize`/`Deserialize` on generated types, for code that needs
	 * the traits on the types themselves, such as axum's `Json<Props>`. Requires the `serde`
	 * feature of the `xph` crate. Defaults to false; xph itself never uses serde.
	 */
	serde?: boolean;
}
/** Options of the Go target. */
export interface GoOptions {
	/**
	 * Proxy gopls for server blocks in xph lsp, for example `{ command: 'gopls' }`. It
	 * analyzes each component's generated file in outDir, whether or not it was built.
	 */
	languageServer?: LanguageServerOptions;
}
/**
 * A UI framework whose components can be islands, such as `react()` from `xph/react`. It is plain
 * data: xph loads the modules it names when it builds.
 */
export interface Renderer {
	/** Its name, as in `client:only="react"`. */
	name: string;
	/** File extensions of its components, such as `.vue`. */
	extensions: string[];
	/**
	 * Only handle files matching these globs, relative to the project root, or regular expressions.
	 * Needed when two renderers share an extension, such as React and Preact. Files outside the
	 * project or in `node_modules` that no renderer includes match by extension.
	 */
	include?: string | RegExp | (string | RegExp)[];
	/** The module that compiles its components: its default export is an `IslandCompiler`. */
	compiler?: string;
	/** The browser module that mounts its components: its default export is an `IslandMount`. */
	client: string;
	/** The browser module in development, if another. It may also export an `IslandRefresh`, as `refresh`. */
	devClient?: string;
	/** Passed to the compiler. */
	options?: Record<string, unknown>;
	/** TypeScript can read a component's props from its file, to check `publicClientData`. */
	typed?: boolean;
}
export interface IslandCompilerContext {
	/** The project root. */
	root: string;
	/** Compile for development, as in `xph dev`. */
	dev: boolean;
	options: Record<string, unknown>;
	/** Whether the renderer handles a file. */
	handles(file: string): boolean;
	/** Import a package that the project installed, such as the framework's compiler. */
	importFromProject(specifier: string): Promise<any>;
	/**
	 * What an import in a file means as a relative path, if it uses a path alias of the project.
	 * Files that only declare types count with `types`.
	 */
	resolveAlias(specifier: string, file: string, types?: boolean): string | undefined;
	/** Rebuild when this file changes, in `xph dev`. Modules of the bundle need no call. */
	watch(file: string): void;
	/** The CSS of a `<style>` in a file, whose `lang` says whether it is Sass. */
	compileStyle(code: string, file: string, language?: string): Promise<string>;
}
/** Returns the Rolldown plugins that compile a framework's components. */
export type IslandCompiler = (context: IslandCompilerContext) => Plugin[] | Promise<Plugin[]>;
/**
 * Renders a component in the browser, replacing the element's content, which is the island's
 * fallback. `slots` holds the HTML of each slot by name, `default` for the unnamed one. Returns a
 * function that unmounts it.
 */
export type IslandMount = (
	element: HTMLElement,
	Component: any,
	props: Record<string, unknown>,
	slots: Record<string, string>,
) => (() => void) | Promise<() => void>;
/**
 * Updates a component on the page to its new version after an edit, and keeps its state where it
 * can. Returns false when the island must mount again.
 */
export type IslandRefresh = (before: any, after: any) => boolean;
export interface CompileOptions {
	/** The output language. */
	target: Target;
	/** Internal: compile with this backend instead of the target's own. */
	backend?: TargetBackend;
	/** Internal: the export conditions of the runtime that the server code is for, if not Node. */
	conditions?: string[];
	/** Rust target options. */
	rust?: RustOptions;
	/** Go target options. */
	go?: GoOptions;
	/** Include opt-in runtime diagnostic instrumentation. Defaults to false. */
	debug?: boolean;
	/** Collapse static HTML whitespace at compile time. Defaults to true. */
	compressHTML?: boolean;
	/** Style scoping selector strategy. Defaults to attribute. */
	scopedStyleStrategy?: ScopedStyleStrategy;
	/** Internal project build: bundle browser scripts across components. */
	deferScripts?: boolean;
	/** Internal discovery pass: contracts and imports only. */ contractsOnly?: boolean;
	/** Internal editor query: retain recovered parser nodes in incomplete templates. */
	recover?: boolean;
	scopeId?: string;
	filename?: string;
	/** Frameworks whose components can be islands. */
	renderers?: Renderer[];
	/** The project root, which renderers' `include` globs are relative to. Defaults to the working directory. */
	root?: string;
	components?: Record<
		string,
		{
			id: string;
			props: Contract;
			renderless?: boolean;
			/** What shared server code (a `.server.xph` file) gives to callbacks. */
			server?: Contract;
		}
	>;
	assetBase?: string;
}
export interface CompileResult {
	renderless?: boolean;
	/** The file is shared server code: a server block that other components use, without markup. */
	shared?: boolean;
	/** The component has a `<script is:server>` block. */
	hasServerBlock?: boolean;
	/** The PHP component. */
	php?: string;
	/** The Rust component module and the shared types it uses, before linking. */
	rust?: { code: string; types: RustTypeDef[] };
	/** The Go component file and the shared types it uses, before linking. */
	go?: { code: string; types: TypeDef[] };
	/** The component as JavaScript, before linking. */
	js?: JsComponent;
	/** The component as JavaScript; only for `xph render`. */
	preview?: string;
	diagnostics: Diagnostic[];
	mappings: Mapping[];
	virtual: { code: string; mappings: Mapping[] };
	assets: Asset[];
	imports: Record<string, string>;
	/** Components of other frameworks that the template renders. */
	islands?: Island[];
	/** Source span of each component import statement, keyed like `imports`. */
	importSpans?: Record<string, { start: number; end: number }>;
	props: Contract;
	server: Contract;
	ir: IR[];
	/** Files besides the component that compiling it read, such as imported modules and the PostCSS config. */
	inputs?: string[];
	/**
	 * Why compiling ran JavaScript, such as `import './labels'`, `function format` or
	 * `call format(…)`. Unset for literal-tier components, which the Rust compiler builds
	 * without Node.
	 */
	runtime?: string;
}
export type IR =
	/** Target statements that run before the next node, such as a local binding. */
	| { kind: 'statement'; code: string; start: number; end: number }
	| { kind: 'slot-callback'; parameters: string[]; children: IR[]; start: number; end: number }
	| { kind: 'text'; value: string; start: number; end: number }
	| { kind: 'expression'; code: string; start: number; end: number }
	| {
			kind: 'element';
			name: string;
			attributes: {
				name?: string;
				code: string;
				start?: number;
				end?: number;
			}[];
			children: IR[];
			start: number;
			end: number;
			fragment?: boolean;
			component?: string;
			tag?: string;
			html?: string;
	  }
	| { kind: 'branch'; test: string; yes: IR[]; no: IR[]; start: number; end: number }
	| {
			kind: 'loop';
			value: string;
			item: string;
			index?: string;
			children: IR[];
			start: number;
			end: number;
	  }
	| { kind: 'slot'; name?: string; children: IR[]; start: number; end: number }
	/** Shared server code: runs its server block, and renders the children with the result in `binding`. */
	| {
			kind: 'shared';
			/** The id of the shared file. */
			component: string;
			/** The tag, whose name the props' types are derived from. */
			name: string;
			binding: string;
			attributes: { name?: string; code: string; start?: number; end?: number }[];
			children: IR[];
			start: number;
			end: number;
	  };
export interface Config {
	/** The output language: php, rust, go or js. */
	target: Target;
	/** PHP target options. */
	php?: PhpOptions;
	/** Rust target options. */
	rust?: RustOptions;
	/** Go target options. */
	go?: GoOptions;
	/** Include opt-in runtime diagnostic instrumentation. Defaults to false. */
	debug?: boolean;
	/** Collapse static HTML whitespace at compile time. Defaults to true. */
	compressHTML?: boolean;
	/** Style scoping selector strategy. Defaults to attribute. */
	scopedStyleStrategy?: ScopedStyleStrategy;
	/** Discover every .xph file under this directory. Defaults to src. */
	srcDir?: string;
	/** Frameworks whose components can be islands, such as `react()` from `xph/react`. */
	renderers?: Renderer[];
	outDir?: string;
	root?: string;
	assetBase?: string;
}
