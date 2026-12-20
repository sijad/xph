import type { JsComponent } from './js/emit.js';
import type { GoTypeDef } from './go/types.js';
import type { TypeDef } from './rust/types.js';
import type { TargetBackend } from './target.js';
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
	/** `pattern` keeps a template literal type, such as `` `a_${string}` ``, for type-checking. */
	| { kind: 'string'; pattern?: string }
	| { kind: 'number' | 'boolean' | 'null' }
	| { kind: 'literal'; value: string | number | boolean }
	| { kind: 'array'; element: Contract }
	| { kind: 'function'; parameters: { name: string; type: Contract }[]; returns: Contract }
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
	 * Proxy gopls for server blocks in xph lsp, for example `{ command: 'gopls' }`. It overlays
	 * each component's generated file in outDir, so the components must have been built once.
	 */
	languageServer?: LanguageServerOptions;
}
export interface CompileOptions {
	/** The output language. */
	target: Target;
	/** Internal: compile with this backend instead of the target's own. */
	backend?: TargetBackend;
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
	components?: Record<string, { id: string; props: Contract; renderless?: boolean }>;
	assetBase?: string;
}
export interface CompileResult {
	renderless?: boolean;
	/** The component has a `<script is:server>` block. */
	hasServerBlock?: boolean;
	/** The PHP component. */
	php?: string;
	/** The Rust component module and the shared types it uses, before linking. */
	rust?: { code: string; types: TypeDef[] };
	/** The Go component file and the shared types it uses, before linking. */
	go?: { code: string; types: GoTypeDef[] };
	/** The component as JavaScript, before linking. */
	js?: JsComponent;
	/** The component as JavaScript; only for `xph render`. */
	preview?: string;
	diagnostics: Diagnostic[];
	mappings: Mapping[];
	virtual: { code: string; mappings: Mapping[] };
	assets: Asset[];
	imports: Record<string, string>;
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
			attributes: { name?: string; code: string; start?: number; end?: number }[];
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
	| { kind: 'slot'; name?: string; children: IR[]; start: number; end: number };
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
	outDir?: string;
	root?: string;
	assetBase?: string;
}
