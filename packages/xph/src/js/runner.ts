import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { exec } from '../process.js';
import type { TargetRunner } from '../target.js';

/**
 * Props and slots arrive on stdin. Server blocks may log, which must not end up in the HTML, and
 * may leave connections open, which must not keep the process running.
 */
const SCRIPT = `
console.log = console.info = console.debug = console.error;
let input = '';
for await (const chunk of process.stdin) input += chunk;
const { module, props, restored, slots } = JSON.parse(input);
for (const { path, kind, millis, key } of restored) {
  const last = path.pop();
  const parent = path.reduce((data, name) => data[name], props);
  parent[last] = kind === 'date' ? new Date(millis)
    : new Map(Object.entries(parent[last]).map(([name, item]) => [key === 'number' ? Number(name) : name, item]));
}
try {
  const { default: component } = await import(module);
  const html = await component.render(props, slots);
  process.stdout.write(html, () => process.exit(0));
} catch (error) {
  // The first place in a component's server block, through its source map.
  const place = /[^\\s(]+\\.xph(?:\\.[jt]s)?:\\d+:\\d+/.exec(error?.cause?.stack ?? '')?.[0];
  const text = typeof error?.details === 'function' ? error.details() : String(error?.stack ?? error);
  process.stderr.write('\\0' + text + (place ? '\\nat ' + place : ''), () => process.exit(1));
}
`;

export const jsRunner: TargetRunner = {
	// Inside the project, so that the packages server blocks import resolve.
	directory(projectOutDir) {
		let directory = dirname(projectOutDir);
		while (!existsSync(directory)) directory = dirname(directory);
		return directory;
	},
	async run({ root, id, props, restored, slots, outDir, signal }) {
		const module = pathToFileURL(join(outDir, 'components', id + '.js')).href;
		try {
			const { code, stdout, stderr } = await exec(
				process.execPath,
				['--enable-source-maps', '--input-type=module', '-e', SCRIPT],
				{ cwd: root, signal, input: JSON.stringify({ module, props, restored, slots }) },
			);
			if (!code) return { html: stdout };
			// What the server block logged comes before the marker.
			return { error: stderr.split('\0').at(-1)!.trim() || `Node exited with code ${code}.` };
		} catch (e) {
			return { error: `Cannot run Node. ${(e as Error).message}` };
		}
	},
};
