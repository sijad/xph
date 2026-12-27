import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import {
	fullSource,
	located,
	offsetAt,
	targetOf,
	type CompileResult,
	type Config,
	type Diagnostic,
} from 'xph';
import { projectRoot } from './project.js';
import { serverLanguage, type CheckedComponent } from './server-language.js';

/**
 * The errors and warnings of the target's language server in server blocks, for `xph check`:
 * of the components in `files`, or of all. `components` are those of a build, by file. A server
 * that is missing or fails is reported as `failed`, so that a clean result means it checked them.
 */
export async function checkServerBlocks(
	config: Config,
	components: Map<string, CompileResult>,
	files?: Set<string>,
	failed: Diagnostic['severity'] = 'error',
): Promise<Diagnostic[]> {
	const target = targetOf(config.target);
	const checked = new Map<string, CheckedComponent>();
	for (const [file, result] of components)
		checked.set(file, {
			// Its server code may be in a file beside it.
			source: fullSource(await readFile(file, 'utf8'), result),
			result,
			// Without generated code, the component has errors that the build reports.
			wanted: !!result.hasServerBlock && !!target.output(result) && (!files || files.has(file)),
		});
	if (![...checked.values()].some(({ wanted }) => wanted)) return [];
	const failure = (message: string): Diagnostic => ({
		source: 'xph',
		severity: failed,
		start: 0,
		end: 0,
		message: `Server blocks were not checked by a language server: ${message}`,
	});
	const language = serverLanguage(config);
	const log: string[] = [];
	const host = {
		rootUri: pathToFileURL(projectRoot(config)).href,
		diagnostics() {},
		log: (message: string) => void log.push(message.trim()),
	};
	const configured = language.client(config, host);
	const found = configured ? undefined : language.installed?.(config);
	const client = configured ?? (found && language.client(found, host));
	if (!client)
		return [
			failure(
				`none for ${target.serverBlock.name} was found. Install ${language.server}, set ${target.name}.languageServer in xph.config.ts, or use --no-lsp.`,
			),
		];
	try {
		const diagnostics: Diagnostic[] = [];
		for (const [filename, items] of await client.diagnose(checked)) {
			const { source, result } = checked.get(filename)!;
			for (const { range, severity = 1, message, code } of items)
				// The others are information and hints, such as an unused variable to fade out.
				if (severity <= 2)
					diagnostics.push(
						located(
							{
								source: target.name as Diagnostic['source'],
								severity: severity === 1 ? 'error' : 'warning',
								message,
								...(code === undefined ? {} : { code: String(code) }),
								start: offsetAt(source, range.start),
								end: offsetAt(source, range.end),
							},
							result,
							filename,
						),
					);
		}
		return diagnostics;
	} catch (error) {
		const detail = log.at(-1);
		const message = `${target.serverBlock.name} language server: ${(error as Error).message}`;
		return [failure(detail && !detail.includes(message) ? `${message}\n${detail}` : message)];
	} finally {
		client.dispose();
	}
}
