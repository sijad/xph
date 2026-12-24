import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import type { Plugin } from 'rolldown';
import { parseTemplate, isTemplateElement } from './astro.js';

/** What an SVG file exports to browser scripts and islands: what Astro gives them. */
export const SVG_TYPE =
	"{ readonly src: string; readonly width: number; readonly height: number; readonly format: 'svg' }";

/** An SVG's size from its attributes, or from its `viewBox`, or else what browsers give it. */
async function sizeOf(svg: string): Promise<{ width: number; height: number }> {
	const { ast } = await parseTemplate(svg);
	const root = ast.children.find((node) => isTemplateElement(node) && node.name === 'svg');
	if (!root || !isTemplateElement(root)) throw new Error('SVG imports require a valid <svg> root.');
	const attribute = (name: string) => root.attributes.find((a) => a.name === name)?.value ?? '';
	const length = (name: string) => {
		const [, number] = /^\s*(\d*\.?\d+)(?:px)?\s*$/.exec(attribute(name)) ?? [];
		return number === undefined ? undefined : Number(number);
	};
	const box = attribute('viewBox')
		.trim()
		.split(/[\s,]+/)
		.map(Number);
	const [boxWidth, boxHeight] =
		box.length === 4 && box[2] > 0 && box[3] > 0 ? box.slice(2) : [undefined, undefined];
	const width = length('width');
	const height = length('height');
	const ratio = boxWidth && boxHeight ? boxWidth / boxHeight : undefined;
	return {
		width: width ?? (height !== undefined && ratio ? height * ratio : (boxWidth ?? 300)),
		height: height ?? (width !== undefined && ratio ? width / ratio : (boxHeight ?? 150)),
	};
}

/** Lets browser scripts import SVG files. `embed` puts them in the script, which is then one file. */
export function svgPlugin(embed = false): Plugin {
	return {
		name: 'xph-svg',
		load: {
			filter: { id: /\.svg$/ },
			async handler(id) {
				const source = await readFile(id, 'utf8');
				const size = await sizeOf(source);
				const url = embed
					? JSON.stringify(`data:image/svg+xml,${encodeURIComponent(source)}`)
					: `import.meta.ROLLUP_FILE_URL_${this.emitFile({ type: 'asset', name: basename(id), source })}`;
				return {
					code: `export default { src: ${url}, width: ${size.width}, height: ${size.height}, format: 'svg' };`,
					moduleType: 'js',
				};
			},
		},
	};
}
