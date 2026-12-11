import type { BuildOptions } from './build.js';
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

/** What the build records about each component: its output file, own assets and imports. */
export type Manifest = Record<
	string,
	{
		file: string;
		renderless?: true;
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
	};
	/** How `<script is:server>` blocks are scanned. */
	readonly serverBlock: ServerBlockLanguage;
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

	/** Validate generated code with the language's own tools, if it has a check beyond compiling. */
	readonly check?: {
		/** One component, as the editor shows it. */
		one(result: CompileResult, config: Config, signal?: AbortSignal): Promise<Diagnostic[]>;
		/** Every component of a build: one list per result. */
		all(results: CompileResult[], config: Config): Promise<Diagnostic[][]>;
		/** The warning a build reports when its options turn the check off; undefined to run it. */
		skipped(options: BuildOptions): Diagnostic | undefined;
	};

	/** Write the compiled project to `outDir` and return its manifest. */
	write(input: WriteInput): Promise<Manifest>;
}
