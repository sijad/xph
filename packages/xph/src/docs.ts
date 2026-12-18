import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Documentation topics shipped with the package, so `xph docs` matches the installed version. */
export const docTopics = {
	reference: 'reference.md',
	start: 'README.md',
	rust: 'rust.md',
	go: 'go.md',
} as const;
export type DocTopic = keyof typeof docTopics | 'all';

/** The packaged docs (dist/docs), or the repository's when running from source. */
function docsDirectory(): string {
	const here = dirname(fileURLToPath(import.meta.url));
	const packaged = resolve(here, 'docs');
	return existsSync(packaged) ? packaged : resolve(here, '../../../docs');
}

/** The Markdown of a topic; `all` joins getting started, the reference and the Rust and Go guides. */
export function readDocs(topic: string = 'reference'): string {
	if (topic === 'all')
		return (['start', 'reference', 'rust', 'go'] as const)
			.map((name) => readDocs(name))
			.join('\n\n');
	if (!Object.hasOwn(docTopics, topic))
		throw new Error(
			`Unknown docs topic "${topic}". Topics: ${[...Object.keys(docTopics), 'all'].join(', ')}.`,
		);
	const directory = docsDirectory();
	const file = docTopics[topic as keyof typeof docTopics];
	// From source, the getting-started guide is the repository README.
	const path = existsSync(resolve(directory, file))
		? resolve(directory, file)
		: resolve(directory, '..', file);
	return readFileSync(path, 'utf8').trimEnd() + '\n';
}
