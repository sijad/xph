import { dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { clientTypes, ts, withoutAlias } from 'xph';
import { islandFile } from './islands.js';
import type { Node } from 'vscode-html-languageservice';
import { TypeScriptServer } from './typescript.js';

/** How `xph check` type-checks browser scripts; see `checkBrowser` in xph. */
const optionsOf = (file: string): ts.CompilerOptions => ({
	...ts.expressionOptionsIn(dirname(file)),
	lib: ['lib.es2022.d.ts', 'lib.dom.d.ts'],
});

/** The file that the `src` of a `<script>` names, if `offset` is in it. */
export function scriptFile(component: string, text: string, offset: number): string | undefined {
	for (const match of text.matchAll(/<script\b[^>]*?\ssrc\s*=\s*(["'])(.*?)\1/gi)) {
		const end = match.index + match[0].length - 1;
		if (offset >= end - match[2].length && offset <= end)
			return islandFile(component, withoutAlias(match[2], dirname(component)));
	}
}

/** Whether a `<script>` holds a program, and not data such as JSON. */
function isProgram(source: string, node: Node) {
	const type = /\stype\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(
		source.slice(node.start, node.startTagEnd),
	);
	const value = type?.[1] ?? type?.[2] ?? type?.[3];
	return !value || /^(?:module|(?:text|application)\/(?:java|type)script)$/i.test(value);
}

/** TypeScript's language server for the browser scripts of components, with the DOM's types. */
export class ScriptLanguageService {
	/** Started by the first question about a script. */
	private typescript = new TypeScriptServer();
	/** The file that stands for the script last asked about in each component. */
	private files = new Map<string, string>();

	async query(
		method: string,
		uri: string,
		source: string,
		position: object,
		node: Node,
		unsaved: ReadonlyMap<string, string>,
	) {
		if (!isProgram(source, node)) return null;
		const start = node.startTagEnd!;
		const end = node.endTagStart ?? node.end;
		// Markup is blank, so that positions are those of the component. Always a module: scripts
		// do not see each other's names.
		const code =
			source.slice(0, start).replace(/[^\r\n]/g, ' ') + source.slice(start, end) + '\nexport {};\n';
		const file = `${fileURLToPath(uri)}.script.ts`;
		this.files.set(uri, file);
		await this.typescript.use(new Map([[file, code]]), optionsOf(file), [clientTypes]);
		this.typescript.edit(unsaved);
		const response = await this.typescript.request(method, file, { position });
		if (!response) return null;
		if (method === 'textDocument/definition') {
			const own = pathToFileURL(file).href;
			const locations = [response].flat().map((location: any) => ({
				uri: location.uri === own ? uri : location.uri,
				range: location.range,
			}));
			return locations.length ? locations : null;
		}
		if (method === 'textDocument/completion')
			return {
				isIncomplete: !!response.isIncomplete,
				items: (response.items ?? response).flatMap((item: any) => {
					// An import would be added at the top of the file, which is not the script's.
					if (item.data?.autoImport) return [];
					const { data: _data, command: _command, ...rest } = item;
					return [rest];
				}),
			};
		return response;
	}

	changed(changes: { uri: string; type: number }[]) {
		this.typescript.changed(changes);
	}

	close(uri: string) {
		const file = this.files.get(uri);
		if (file && this.files.delete(uri)) this.typescript.forget(file);
	}

	dispose() {
		this.typescript.dispose();
	}
}
