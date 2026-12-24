// VS Code supplies this module in the extension host.
import * as vscode from 'vscode';
import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { configFiles, findProjectConfig } from './project.js';
import { xphCommand } from './cli.js';
import { isComponent, languageIds, projectLanguage } from './languages.js';
import { installedIntelephense } from './php.js';
import { installedGopls } from './go.js';
import { installedRustAnalyzer } from './rust.js';

// The subset of LSP wire types this client reads from the xph language server.
interface LspRange {
	start: { line: number; character: number };
	end: { line: number; character: number };
}
interface LspTextEdit {
	range: LspRange;
	newText: string;
}
type LspMarkup = string | { language?: string; kind?: string; value: string };
interface LspCompletionItem {
	label: string;
	kind?: number;
	detail?: string;
	documentation?: string | { value: string };
	sortText?: string;
	filterText?: string;
	insertText?: string;
	insertTextFormat?: number;
	textEdit?: { newText: string; range?: LspRange; insert?: LspRange; replace?: LspRange };
	additionalTextEdits?: LspTextEdit[];
	labelDetails?: { detail?: string; description?: string };
	/** Set when the server has more to say about the item. */
	data?: unknown;
}
interface LspCodeAction {
	title: string;
	kind?: string;
	isPreferred?: boolean;
	edit: { documentChanges: { textDocument: { uri: string }; edits: LspTextEdit[] }[] };
}
type LspLocation =
	| { uri: string; range: LspRange }
	| { targetUri: string; targetSelectionRange: LspRange };
interface LspDiagnostic {
	range: LspRange;
	message: string;
	severity?: number;
}

const toRange = (r: LspRange) =>
	new vscode.Range(r.start.line, r.start.character, r.end.line, r.end.character);
const toEdit = (edit: LspTextEdit) => new vscode.TextEdit(toRange(edit.range), edit.newText);

const toDocumentation = (documentation: LspCompletionItem['documentation']) =>
	typeof documentation === 'string'
		? documentation
		: documentation && new vscode.MarkdownString(documentation.value);

export async function activate(context: vscode.ExtensionContext) {
	const output = vscode.window.createOutputChannel('xph'),
		diagnostics = vscode.languages.createDiagnosticCollection('xph');
	const activeDocument = vscode.window.activeTextEditor?.document;
	const active =
		activeDocument && isComponent(activeDocument)
			? activeDocument
			: vscode.workspace.textDocuments.find(isComponent);
	const folder =
		(active && vscode.workspace.getWorkspaceFolder(active.uri)) ??
		vscode.workspace.workspaceFolders?.[0];
	const configuration = vscode.workspace.getConfiguration('xph', active?.uri);
	let configFile =
		active?.uri.scheme === 'file'
			? findProjectConfig(active.uri.fsPath, folder?.uri.fsPath)
			: folder && findProjectConfig(join(folder.uri.fsPath, '__xph__.xph'), folder.uri.fsPath);
	if (!configFile && folder) {
		const configs = await vscode.workspace.findFiles(
			new vscode.RelativePattern(folder, '**/xph.config.ts'),
			'**/{node_modules,.git,dist}/**',
			2,
		);
		if (configs.length === 1) configFile = configs[0].fsPath;
		else if (configs.length > 1)
			output.appendLine(
				'Multiple xph projects found. Open a .xph file in the project you want and reload the window.',
			);
	}
	/** Switch a component to the language of its project's target, for its server block's colors. */
	const setLanguage = async (document: vscode.TextDocument) => {
		if (!['file', 'git'].includes(document.uri.scheme)) return;
		const path = document.uri.fsPath;
		const config =
			findProjectConfig(path, vscode.workspace.getWorkspaceFolder(document.uri)?.uri.fsPath) ??
			configFile;
		const text = config && (await readFile(config, 'utf8').catch(() => undefined));
		if (text === undefined || text === '' || document.isClosed) return;
		const language = projectLanguage(text);
		if (document.languageId !== language)
			await vscode.languages.setTextDocumentLanguage(document, language);
	};
	// Only `xph` is automatic: another id is this function's choice, or the user's.
	const detectLanguage = (document: vscode.TextDocument) => {
		if (document.languageId === 'xph')
			setLanguage(document).catch((error) => output.appendLine(String(error)));
	};
	vscode.workspace.textDocuments.forEach(detectLanguage);
	output.appendLine(
		`Starting xph with config: ${configFile || join(folder?.uri.fsPath ?? '.', 'xph.config.ts')}`,
	);
	const cwd = configFile ? dirname(configFile) : folder?.uri.fsPath;
	const cli = xphCommand(configuration.get('executable'), cwd, folder?.uri.fsPath);
	output.appendLine(`Using the CLI: ${[cli.command, ...cli.args].join(' ')}`);
	const child = spawn(cli.command, [...cli.args, 'lsp', ...(configFile ? [configFile] : [])], {
		shell: false,
		cwd,
	});
	let seq = 0,
		buffer = Buffer.alloc(0);
	const pending = new Map<number, (value: unknown) => void>();
	let stopped = false;
	/** Answer what waits for the server, which would otherwise show as loading forever. */
	const stop = () => {
		stopped = true;
		for (const done of pending.values()) done(null);
		pending.clear();
	};
	const send = (method: string, params: unknown, id?: number) => {
		if (stopped) return;
		const body = JSON.stringify({
			jsonrpc: '2.0',
			method,
			params,
			...(id === undefined ? {} : { id }),
		});
		child.stdin.write(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
	};
	// Results are trusted to match the LSP method's result type; null when the server is not running.
	const request = <T>(method: string, params: unknown) =>
		new Promise<T | null>((resolve) => {
			if (stopped) return resolve(null);
			const id = ++seq;
			pending.set(id, resolve as (value: unknown) => void);
			send(method, params, id);
		});
	child.stderr.on('data', (d) => output.append(d.toString()));
	// Writing to a server that failed to start or exited; `error` and `exit` report it.
	child.stdin.on('error', () => {});
	// A process that cannot be spawned emits this without `exit`.
	child.on('error', (e) => {
		stop();
		output.appendLine(e.message);
		vscode.window.showErrorMessage(
			'Cannot start xph. Install xph in your project, or set xph.executable.',
		);
	});
	child.on('exit', stop);
	child.stdout.on('data', (chunk: Buffer) => {
		buffer = Buffer.concat([buffer, chunk]);
		while (true) {
			const end = buffer.indexOf('\r\n\r\n');
			if (end < 0) return;
			const length = Number(
				/Content-Length:\s*(\d+)/i.exec(buffer.subarray(0, end).toString())?.[1],
			);
			if (buffer.length < end + 4 + length) return;
			const message = JSON.parse(buffer.subarray(end + 4, end + 4 + length).toString());
			buffer = buffer.subarray(end + 4 + length);
			if (message.id !== undefined) {
				pending.get(message.id)?.(message.result);
				pending.delete(message.id);
			} else if (message.method === 'window/logMessage') {
				output.appendLine(message.params.message);
			} else if (message.method === 'textDocument/publishDiagnostics')
				diagnostics.set(
					vscode.Uri.parse(message.params.uri),
					message.params.diagnostics.map(
						(d: LspDiagnostic) =>
							new vscode.Diagnostic(
								toRange(d.range),
								d.message,
								d.severity === 1
									? vscode.DiagnosticSeverity.Error
									: vscode.DiagnosticSeverity.Warning,
							),
					),
				);
		}
	});
	const open = (d: vscode.TextDocument) => {
		if (isComponent(d))
			send('textDocument/didOpen', {
				textDocument: {
					uri: d.uri.toString(),
					languageId: 'xph',
					version: d.version,
					text: d.getText(),
				},
			});
	};
	const intelephense = vscode.workspace.getConfiguration('intelephense', active?.uri);
	const phpBackend = installedIntelephense(
		configuration.get('php.autoDetect', true)
			? vscode.extensions.getExtension('bmewburn.vscode-intelephense-client')?.extensionPath
			: undefined,
		intelephense.get<string>('runtime') || 'node',
	);
	if (phpBackend)
		output.appendLine(
			'Found installed Intelephense; using it unless the project config specifies a PHP backend.',
		);
	const rustAnalyzer = vscode.workspace.getConfiguration('rust-analyzer', active?.uri);
	const rustBackend = configuration.get('rust.autoDetect', true)
		? installedRustAnalyzer(
				vscode.extensions.getExtension('rust-lang.rust-analyzer')?.extensionPath,
				rustAnalyzer.get<string | null>('server.path') ?? undefined,
			)
		: undefined;
	if (rustBackend)
		output.appendLine(
			'Found rust-analyzer; using it for Rust server blocks unless the project config specifies a Rust backend.',
		);
	const goTools = vscode.workspace.getConfiguration('go', active?.uri);
	const gopls = vscode.workspace.getConfiguration('gopls', active?.uri);
	const goBackend = configuration.get('go.autoDetect', true)
		? installedGopls(goTools.get<Record<string, string>>('alternateTools')?.gopls)
		: undefined;
	if (goBackend)
		output.appendLine(
			'Found gopls; using it for Go server blocks unless the project config specifies a Go backend.',
		);
	const ready = request('initialize', {
		processId: process.pid,
		rootUri: (configFile ? vscode.Uri.file(dirname(configFile)) : folder?.uri)?.toString(),
		initializationOptions: {
			phpLanguageServerFallback: phpBackend && {
				...phpBackend,
				settings: { intelephense: JSON.parse(JSON.stringify(intelephense)) },
			},
			rustLanguageServerFallback: rustBackend && {
				...rustBackend,
				// The editor's rust-analyzer settings, such as cargo features, apply here too.
				initializationOptions: JSON.parse(JSON.stringify(rustAnalyzer)),
				settings: { 'rust-analyzer': JSON.parse(JSON.stringify(rustAnalyzer)) },
			},
			goLanguageServerFallback: goBackend && {
				...goBackend,
				// The editor's gopls settings, such as build flags, apply here too.
				initializationOptions: JSON.parse(JSON.stringify(gopls)),
				settings: { gopls: JSON.parse(JSON.stringify(gopls)) },
			},
		},
	}).then(() => {
		send('initialized', {});
		vscode.workspace.textDocuments.forEach(open);
	});
	const params = (doc: vscode.TextDocument, pos: vscode.Position) => ({
		textDocument: { uri: doc.uri.toString() },
		position: { line: pos.line, character: pos.character },
	});
	/** What the server sent for each item, to resolve it. */
	const completions = new WeakMap<vscode.CompletionItem, LspCompletionItem>();
	context.subscriptions.push(
		output,
		diagnostics,
		{ dispose: () => child.kill() },
		vscode.workspace.onDidOpenTextDocument(async (d) => {
			detectLanguage(d);
			await ready;
			open(d);
		}),
		vscode.workspace.onDidChangeTextDocument((e) => {
			if (isComponent(e.document))
				send('textDocument/didChange', {
					textDocument: { uri: e.document.uri.toString(), version: e.document.version },
					contentChanges: [{ text: e.document.getText() }],
				});
		}),
		vscode.workspace.onDidCloseTextDocument((d) =>
			send('textDocument/didClose', { textDocument: { uri: d.uri.toString() } }),
		),
		vscode.languages.registerCompletionItemProvider(
			languageIds,
			{
				async resolveCompletionItem(item) {
					const unresolved = completions.get(item);
					if (!unresolved?.data) return item;
					const resolved = await request<LspCompletionItem>('completionItem/resolve', unresolved);
					if (!resolved) return item;
					item.detail = resolved.detail ?? item.detail;
					item.documentation = toDocumentation(resolved.documentation) ?? item.documentation;
					item.additionalTextEdits =
						resolved.additionalTextEdits?.map(toEdit) ?? item.additionalTextEdits;
					return item;
				},
				async provideCompletionItems(d, p) {
					await ready;
					const r = await request<{ isIncomplete?: boolean; items?: LspCompletionItem[] }>(
						'textDocument/completion',
						params(d, p),
					);
					const items = r?.items?.map((i) => {
						const item = new vscode.CompletionItem(
							i.labelDetails ? { label: i.label, ...i.labelDetails } : i.label,
							i.kind ? i.kind - 1 : vscode.CompletionItemKind.Property,
						);
						item.detail = i.detail;
						item.documentation = toDocumentation(i.documentation);
						item.sortText = i.sortText;
						item.filterText = i.filterText;
						const text = i.textEdit?.newText ?? i.insertText ?? i.label;
						item.insertText = i.insertTextFormat === 2 ? new vscode.SnippetString(text) : text;
						if (i.textEdit)
							item.range = i.textEdit.range
								? toRange(i.textEdit.range)
								: {
										inserting: toRange(i.textEdit.insert!),
										replacing: toRange(i.textEdit.replace!),
									};
						item.additionalTextEdits = i.additionalTextEdits?.map(toEdit);
						completions.set(item, i);
						return item;
					});
					return items && new vscode.CompletionList(items, r?.isIncomplete);
				},
			},
			'.',
			'$',
			'>',
			':',
			'\\',
			'<',
			' ',
			'"',
			"'",
			'=',
		),
		vscode.languages.registerDocumentFormattingEditProvider(languageIds, {
			async provideDocumentFormattingEdits(document, options) {
				await ready;
				const version = document.version;
				const edits = await request<LspTextEdit[]>('textDocument/formatting', {
					textDocument: { uri: document.uri.toString() },
					options,
				});
				if (document.version !== version) return [];
				return (edits ?? []).map(toEdit);
			},
		}),
		vscode.languages.registerCodeActionsProvider(
			languageIds,
			{
				async provideCodeActions(document, range, context) {
					await ready;
					const version = document.version;
					const actions = await request<LspCodeAction[]>('textDocument/codeAction', {
						textDocument: { uri: document.uri.toString() },
						range: {
							start: { line: range.start.line, character: range.start.character },
							end: { line: range.end.line, character: range.end.character },
						},
						context: {
							diagnostics: [],
							only: context.only ? [context.only.value] : undefined,
							triggerKind: context.triggerKind,
						},
					});
					if (document.version !== version) return [];
					return (actions ?? []).map((action) => {
						const item = new vscode.CodeAction(
							action.title,
							action.kind ? vscode.CodeActionKind.Empty.append(action.kind) : undefined,
						);
						item.isPreferred = action.isPreferred;
						item.edit = new vscode.WorkspaceEdit();
						for (const change of action.edit.documentChanges) {
							item.edit.set(vscode.Uri.parse(change.textDocument.uri), change.edits.map(toEdit));
						}
						return item;
					});
				},
			},
			{
				providedCodeActionKinds: [
					vscode.CodeActionKind.QuickFix,
					vscode.CodeActionKind.Refactor,
					vscode.CodeActionKind.SourceFixAll,
					vscode.CodeActionKind.SourceOrganizeImports,
				],
			},
		),
		vscode.languages.registerHoverProvider(languageIds, {
			async provideHover(d, p) {
				await ready;
				const r = await request<{ contents: LspMarkup | LspMarkup[] }>(
					'textDocument/hover',
					params(d, p),
				);
				if (!r) return null;
				const contents = (Array.isArray(r.contents) ? r.contents : [r.contents]).map((content) => {
					if (typeof content === 'string') return new vscode.MarkdownString(content);
					if (content.language)
						return new vscode.MarkdownString().appendCodeblock(content.value, content.language);
					return content.kind === 'plaintext'
						? new vscode.MarkdownString().appendText(content.value)
						: new vscode.MarkdownString(content.value);
				});
				return new vscode.Hover(contents);
			},
		}),
		vscode.languages.registerDefinitionProvider(languageIds, {
			async provideDefinition(d, p) {
				await ready;
				const r = await request<LspLocation | LspLocation[]>(
					'textDocument/definition',
					params(d, p),
				);
				if (!r) return null;
				return (Array.isArray(r) ? r : [r]).map((location) =>
					'uri' in location
						? new vscode.Location(vscode.Uri.parse(location.uri), toRange(location.range))
						: new vscode.Location(
								vscode.Uri.parse(location.targetUri),
								toRange(location.targetSelectionRange),
							),
				);
			},
		}),
	);
	// PHP, Rust and Go files reach the language server xph runs, such as a regenerated
	// acf.generated.php or a rebuilt view;
	// TypeScript files can declare types components import, such as ACF groups.
	const watcher = vscode.workspace.createFileSystemWatcher(
		'**/{*.xph,*.css,*.scss,*.sass,*.php,*.rs,*.go,*.ts,*.mts,*.cts,*.tsx,*.js,*.mjs,*.cjs,go.mod,go.sum,Cargo.toml,Cargo.lock,tsconfig.json}',
	);
	const changed = (type: number) => (uri: vscode.Uri) => {
		send('workspace/didChangeWatchedFiles', { changes: [{ uri: uri.toString(), type }] });
		// The project's target may have changed.
		if (configFiles.includes(basename(uri.fsPath)))
			for (const document of vscode.workspace.textDocuments.filter(isComponent))
				setLanguage(document).catch((error) => output.appendLine(String(error)));
	};
	watcher.onDidCreate(changed(1));
	watcher.onDidChange(changed(2));
	watcher.onDidDelete(changed(3));
	context.subscriptions.push(watcher);
}
