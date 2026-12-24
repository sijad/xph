import { statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { offsetAt, ts } from 'xph';
import { Connection } from './connection.js';
import type { Range } from './edits.js';

/** The compiler's options for template expressions: server-side code, so no DOM library. */
const virtualOptions = ts.expressionOptions;
/** Those for the code of a component, with the path aliases of its project. */
export const optionsOf = (file: string) => ts.expressionOptionsIn(dirname(file));

/** tsconfig.json has names where the API has numbers. */
const NAMES: Record<string, Record<string, string | number>> = {
	target: ts.ScriptTarget,
	module: ts.ModuleKind,
	moduleResolution: ts.ModuleResolutionKind,
};
const JSX = ['', 'preserve', 'react-native', 'react', 'react-jsx', 'react-jsxdev'];
/** Options that only the API has, or that a tsconfig.json has another form of. */
const INTERNAL = ['configFilePath', 'pathsBasePath', 'moduleDetection', 'newLine'];

/** Compiler options as a tsconfig.json has them. */
function configOptions(options: ts.CompilerOptions) {
	const result: Record<string, unknown> = {};
	for (const [key, value] of Object.entries(options)) {
		if (value === undefined || INTERNAL.includes(key)) continue;
		if (NAMES[key])
			// The first name of a number: later ones, such as `Latest`, are aliases.
			result[key] = Object.entries(NAMES[key])
				.find(([name, number]) => number === value && Number.isNaN(Number(name)))?.[0]
				.toLowerCase();
		else if (key === 'jsx') result.jsx = JSX[value as number];
		else if (key === 'lib')
			result.lib = (value as string[]).map((lib) => lib.replace(/^lib\.|\.d\.ts$/g, ''));
		else if (key === 'paths')
			result.paths = Object.fromEntries(
				Object.entries(value as Record<string, string[]>).map(([name, paths]) => [
					name,
					paths.map((path) =>
						resolve(
							String(
								options.baseUrl ?? (options as { pathsBasePath?: string }).pathsBasePath ?? '/',
							),
							path,
						),
					),
				]),
			);
		else result[key] = value;
	}
	return result;
}

/** What the server is told about a file. */
interface Opened {
	text: string;
	version: number;
}

const LANGUAGES: Record<string, string> = { tsx: 'typescriptreact', json: 'json' };

/**
 * TypeScript's own language server, for files that only exist in the editor: the code xph generates
 * for a component. A tsconfig.json beside them, which also only the server sees, sets their options.
 */
export class TypeScriptServer {
	private connection?: Connection;
	private ready?: Promise<unknown>;
	private opened = new Map<string, Opened>();
	/** The files to check in each directory, with the options and the project's other files. */
	private configs = new Map<
		string,
		{ files: Set<string>; options: ts.CompilerOptions; others: string[] }
	>();
	/** Files on disk with unsaved text in the editor. */
	private unsaved = new Set<string>();
	/** When files on disk that the server read were changed. */
	private times = new Map<string, number>();

	constructor(
		/** Answers to the server's questions about the editor's settings, by section. */
		private settings: Record<string, any> = {},
		private log: (message: string) => void = () => {},
	) {}

	private start() {
		if (this.ready && !this.connection?.stopped) return this.ready;
		this.opened.clear();
		const manifest = createRequire(import.meta.url).resolve('typescript/package.json');
		const connection = new Connection({
			label: 'TypeScript',
			command: process.execPath,
			args: [resolve(dirname(manifest), 'bin/tsc'), '--lsp', '--stdio'],
			// It logs its progress.
			log: () => {},
			setting: (section) => section && this.settings[section],
		});
		this.connection = connection;
		this.ready = connection
			.request('initialize', {
				processId: process.pid,
				rootUri: null,
				capabilities: {
					workspace: { configuration: true, didChangeConfiguration: {} },
					textDocument: {
						completion: {
							completionItem: {
								documentationFormat: ['markdown'],
								labelDetailsSupport: true,
								resolveSupport: { properties: ['documentation', 'detail', 'additionalTextEdits'] },
							},
						},
						hover: { contentFormat: ['markdown'] },
						codeAction: {
							codeActionLiteralSupport: { codeActionKind: { valueSet: ['quickfix', 'source'] } },
							dataSupport: true,
							resolveSupport: { properties: ['edit'] },
						},
					},
				},
			})
			.then((result) => {
				if (!result) this.log('TypeScript language server initialization failed.');
				connection.notify('initialized', {});
			});
		// It may start in tests and commands that end without `dispose`.
		connection.unref();
		return this.ready;
	}

	/** Change the answers to the server's questions about settings. */
	configure(settings: Record<string, any>) {
		if (JSON.stringify(settings) === JSON.stringify(this.settings)) return;
		this.settings = settings;
		this.connection?.notify('workspace/didChangeConfiguration', { settings });
	}

	private open(file: string, text: string) {
		const uri = pathToFileURL(file).href;
		const known = this.opened.get(file);
		if (known?.text === text) return;
		const version = (known?.version ?? 0) + 1;
		this.opened.set(file, { text, version });
		if (known)
			this.connection!.notify('textDocument/didChange', {
				textDocument: { uri, version },
				contentChanges: [{ text }],
			});
		else {
			const languageId = LANGUAGES[file.slice(file.lastIndexOf('.') + 1)] ?? 'typescript';
			this.connection!.notify('textDocument/didOpen', {
				textDocument: { uri, version, languageId, text },
			});
		}
	}

	/** Have the server know generated files, by path, and check them with `options`. */
	async use(files: Map<string, string>, options: ts.CompilerOptions, others: string[] = []) {
		await this.start();
		const directory = dirname(files.keys().next().value!);
		let config = this.configs.get(directory);
		if (!config) this.configs.set(directory, (config = { files: new Set(), options, others }));
		config.options = options;
		config.others = others;
		for (const [file, text] of files) {
			config.files.add(file);
			this.open(file, text);
		}
		this.writeConfig(directory);
	}

	/** Have the server know the unsaved text of files on disk, and only of these. */
	edit(files: ReadonlyMap<string, string>) {
		for (const file of this.unsaved)
			if (!files.has(file)) {
				this.closeFile(file);
				this.unsaved.delete(file);
			}
		for (const [file, text] of files) {
			this.open(file, text);
			this.unsaved.add(file);
		}
	}

	private writeConfig(directory: string) {
		const { files, options, others } = this.configs.get(directory)!;
		this.open(
			resolve(directory, 'tsconfig.json'),
			JSON.stringify({
				compilerOptions: configOptions(options),
				files: [...[...files].map((file) => './' + basename(file)), ...others],
			}),
		);
	}

	/** Ask about a file that the server knows. */
	request(method: string, file: string, params: object = {}): Promise<any> {
		return this.connection!.request(method, {
			textDocument: { uri: pathToFileURL(file).href },
			...params,
		});
	}

	resolve(method: 'codeAction/resolve' | 'completionItem/resolve', item: unknown): Promise<any> {
		return this.connection!.request(method, item);
	}

	/** Ask about a file of its own, outside any project. */
	async once(file: string, text: string, method: string, params: object): Promise<any> {
		await this.start();
		this.open(file, text);
		const answer = await this.request(method, file, params);
		this.closeFile(file);
		return answer;
	}

	/** Tell the server which of the files on disk changed, for editors that do not. */
	refresh(files: string[]) {
		const changes = files.flatMap((file) => {
			let time = 0;
			try {
				time = statSync(file).mtimeMs;
			} catch {
				// Deleted.
			}
			const known = this.times.get(file);
			this.times.set(file, time);
			return known === undefined || known === time
				? []
				: [{ uri: pathToFileURL(file).href, type: time ? (known ? 2 : 1) : 3 }];
		});
		if (changes.length) this.changed(changes);
	}

	changed(changes: { uri: string; type: number }[]) {
		this.connection?.notify('workspace/didChangeWatchedFiles', { changes });
	}

	private closeFile(file: string) {
		if (this.opened.delete(file))
			this.connection?.notify('textDocument/didClose', {
				textDocument: { uri: pathToFileURL(file).href },
			});
	}

	forget(...files: string[]) {
		for (const file of files) {
			const directory = dirname(file);
			const config = this.configs.get(directory);
			this.closeFile(file);
			if (!config?.files.delete(file) || this.connection?.stopped) continue;
			if (config.files.size) this.writeConfig(directory);
			else {
				this.configs.delete(directory);
				this.closeFile(resolve(directory, 'tsconfig.json'));
			}
		}
	}

	dispose() {
		this.connection?.dispose();
	}
}

/** A range of `text` as offsets. */
export const spanOf = (text: string, { start, end }: Range) => {
	const from = offsetAt(text, start);
	return { start: from, length: offsetAt(text, end) - from };
};

let domStyle: ts.Type | undefined;
/**
 * Declarations of a CSS property in the DOM library's CSSStyleDeclaration, where MDN documents
 * it. Templates are checked without the DOM, so this looks it up in a separate program, built once.
 */
export function cssPropertyDeclarations(key: string): ts.Node[] {
	if (key.startsWith('--')) return [];
	if (!domStyle) {
		dom ??= ts.createProgram(new Map([['/__xph_dom__.ts', 'export {};']]), {
			...virtualOptions,
			lib: ['lib.es2022.d.ts', 'lib.dom.d.ts'],
		});
		const symbol = dom.checker.resolveName('CSSStyleDeclaration', ts.SymbolFlags.Type);
		if (!symbol) return [];
		domStyle = dom.checker.getDeclaredTypeOfSymbol(symbol);
	}
	const kebab = (name: string) => name.replace(/[A-Z]/g, (letter) => '-' + letter.toLowerCase());
	const property = domStyle
		.getProperties()
		.find((symbol) => symbol.name === key || kebab(symbol.name) === key);
	return declarationsOf(property);
}
/** Kept, since its types are only valid while it is. */
let dom: ts.Program | undefined;

export const declarationsOf = (symbol: ts.Symbol | undefined): ts.Node[] =>
	symbol?.declarations.flatMap((handle) => handle.resolve() ?? []) ?? [];
