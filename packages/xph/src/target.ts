import type { Restoration } from './contracts.js';
import type { CompileContext } from './context.js';
import type { Expressions } from './expressions.js';
import type { Lowering } from './lower.js';
import type { ServerBlock } from './source.js';
import type { CompileResult, Config, Diagnostic, IR, Target } from './types.js';

/** The language of `<script is:server>` blocks, as far as extracting them from a template needs. */
export interface ServerBlockLanguage {
	/** Display name, used in diagnostics. */
	name: string;
	/** LSP language id of the block's code. */
	languageId: string;
	/** The offset of the block's closing `</script>`, skipping strings and comments; -1 if unterminated. */
	end(source: string, from: number): number;
}

/** The files beside a component that can hold its server code. */
export interface ServerFileLanguage {
	/** What each adds to the component's file name. */
	extensions: string[];
	/** Where the server code starts in the file, and what is wrong with what comes before it. */
	read?(code: string): { start: number; problem?: string };
}

/** What the build records about each component: its output file, own assets and imports. */
export type Manifest = Record<
	string,
	{
		file: string;
		renderless?: true;
		shared?: true;
		assets: { type: string; url: string; leading?: true }[];
		dependencies: string[];
	}
>;

export interface WriteInput {
	config: Config;
	components: Map<string, CompileResult>;
	/** The component id of a source file. */
	id: (file: string) => string;
	outDir: string;
	/** Each component's assets in load order, including those of its dependencies. */
	resolveAssets: (manifest: Manifest) => Record<string, { type: string; url: string }[]>;
	/** Whether `xph dev` builds, so that pages have to pick up the next build at once. */
	dev: boolean;
}

export interface RunInput {
	config: Config;
	root: string;
	/** The component to render. */
	id: string;
	/** JSON data, whose dates are as `Date.toISOString()` writes them. */
	props: Record<string, unknown>;
	/** The dates and maps in `props`, for languages that read JSON without its types. */
	restored: Restoration[];
	/** Slot content as HTML, by slot name. */
	slots: Record<string, string>;
	/** A temporary directory inside `TargetRunner.directory`, removed afterwards. */
	directory: string;
	/** The project as built for this run, inside `directory`. */
	outDir: string;
	/** Where the project's own builds go. */
	projectOutDir: string;
	/** Stops the running program. */
	signal?: AbortSignal;
}

/** Runs one component with the language's own tools, so `xph render` can run server blocks. */
export interface TargetRunner {
	/** An existing directory that the temporary one has to be in. */
	directory(projectOutDir: string): string;
	run(input: RunInput): Promise<{ html: string } | { error: string }>;
}

/**
 * A language components compile to. Everything that differs between output languages lives
 * behind this interface, so the compiler, build and tools never branch on the target name.
 * Each implementation is in its own directory, such as `php/` and `rust/`.
 */
export interface TargetBackend<E extends Expressions = Expressions, L extends Lowering = Lowering> {
	readonly name: Target;
	/** How AGENTS.md describes the target to coding agents. */
	readonly guide: {
		/** The language components compile to, such as `Rust`. */
		language: string;
		/** What a `<script is:server>` block holds. */
		serverBlock: string;
		/** The `xph docs` topic that covers the target, if it has one. */
		docs?: string;
		/** Where generated code goes when the config sets no `outDir`, if not `defaultOutDir`. */
		output?: string;
	};
	/** How `<script is:server>` blocks are scanned. */
	readonly serverBlock: ServerBlockLanguage;
	/** The files that can hold server code instead, such as `Button.xph.php`. */
	readonly serverFile: ServerFileLanguage;
	/** The output directory when the config sets none. */
	readonly defaultOutDir: string;

	/** Type-check template expressions and emit them as target code. */
	createExpressions(...args: ConstructorParameters<typeof Expressions>): E;
	/** Lower the template to IR holding target code. */
	createLowering(...args: ConstructorParameters<typeof Lowering>): L;
	/** Emit the component's code into `ctx.result`. */
	emit(
		ctx: CompileContext,
		ir: IR[],
		lowering: L,
		expressions: E,
		block: ServerBlock | undefined,
	): void;
	/** The generated code of a compiled component, compared to reuse cached checks. */
	output(result: CompileResult): string;

	/** The app's own server can import the project's scripts, also those that islands use. */
	readonly sharesScripts?: true;

	/** Validate generated code with the language's own tools, if it has a check beyond compiling. */
	readonly check?: {
		/** One component, as the editor shows it. */
		one(result: CompileResult, config: Config, signal?: AbortSignal): Promise<Diagnostic[]>;
		/**
		 * Every component of a build: one list per result. Project files the check read besides
		 * the components are added to `inputs`, for `xph dev` to watch, and those the server runs to `run`.
		 */
		all(
			results: CompileResult[],
			config: Config,
			inputs: string[],
			run: Set<string>,
		): Promise<Diagnostic[][]>;
		/** The check reads other project files, so a clean result does not hold for equal output. */
		readsProject?: true;
		/** The warning a build reports instead when the tool the check runs is not installed. */
		unavailable?(config: Config, results: CompileResult[]): Promise<Diagnostic | undefined>;
	};

	readonly runner: TargetRunner;

	/** Write the compiled project to `outDir` and return its manifest. */
	write(input: WriteInput): Promise<Manifest>;
}
