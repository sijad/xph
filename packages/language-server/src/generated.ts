import type { CompileResult, Config, LanguageServerOptions, Mapping } from 'xph';
import { offsetAt as offset } from 'xph';
import type { Range } from './edits.js';
import { GeneratedProject, projectRoot } from './project.js';
import { ProxyClient } from './proxy.js';
import type { CheckedComponent } from './server-language.js';

/**
 * A client for a language that checks a component together with its package or crate: its virtual
 * documents are the generated files, as a build would write them now, with the edited block.
 */
export abstract class GeneratedClient extends ProxyClient {
	// These servers speak LSP over stdio without flags.
	protected override readonly defaultArgs: string[] = [];
	protected readonly root: string;
	protected readonly generated: GeneratedProject;
	/** Virtual documents that equal the file on disk up to the block's code, by file. */
	private unchanged = new Map<string, string>();

	constructor(
		protected readonly project: Config,
		options: LanguageServerOptions,
		rootUri: string | undefined,
		diagnostics: (uri: string, version: number, items: any[]) => void,
		log: (message: string) => void,
	) {
		super(options, rootUri, diagnostics, log);
		this.root = projectRoot(project, rootUri);
		this.generated = new GeneratedProject(
			project,
			this.root,
			(result) => this.codeOf(result),
			(components) => this.linkFiles(components),
		);
	}

	/** The code of a component; undefined when it has errors that leave none. */
	protected abstract codeOf(result: CompileResult): string | undefined;
	/** The generated files of the project, by name. */
	protected abstract linkFiles(
		components: { id: string; result: CompileResult }[],
	): Map<string, string>;

	/** Remember whether `code` equals the file as `saved` up to `end`, where the block's code starts. */
	protected compareSaved(file: string, code: string, saved: string | undefined, end: number) {
		if (saved?.slice(0, end) === code.slice(0, end)) this.unchanged.set(file, code);
		else this.unchanged.delete(file);
	}
	/** Before the block, an unchanged overlay matches the file on disk. */
	protected override generatedLocation(doc: { code: string; mappings: Mapping[] }, range: Range) {
		const block = doc.mappings[0];
		return (
			!!block &&
			[...this.unchanged.values()].includes(doc.code) &&
			offset(doc.code, range.end) <= block.generatedStart
		);
	}

	override filesChanged(changes: { uri: string; type: number }[]) {
		this.generated.filesChanged(changes);
		super.filesChanged(changes);
	}
	override async diagnose(components: Map<string, CheckedComponent>) {
		this.generated.use(new Map([...components].map(([file, { result }]) => [file, result])));
		return super.diagnose(components);
	}
	override close(uri: string) {
		this.generated.close(uri);
		super.close(uri);
	}
}
