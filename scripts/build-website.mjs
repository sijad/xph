import { createHash } from 'node:crypto';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { decodeHTML } from 'entities';
import { createHighlighter } from 'shiki';
import { renderBenchmarks, renderSpeedups } from './benchmarks-chart.mjs';
import { readGrammar, targetGrammars } from './grammars.mjs';
import { llmsFull } from './llms-full.mjs';
import { renderReference } from './reference.mjs';

export const referencePath = resolve(import.meta.dirname, '../docs/reference.md');
export const benchmarksPath = resolve(import.meta.dirname, '../benchmarks/results.json');
export const cloudflareBenchmarksPath = resolve(
	import.meta.dirname,
	'../benchmarks/cloudflare-live-results.json',
);

const root = resolve(import.meta.dirname, '..');
const lenisPath = resolve(root, 'node_modules/lenis/dist/lenis.min.js');

export async function buildWebsite({
	sourceDir = resolve(root, 'website'),
	outDir = resolve(sourceDir, 'dist'),
	referenceFile = referencePath,
	benchmarksFile = benchmarksPath,
	cloudflareBenchmarksFile = cloudflareBenchmarksPath,
} = {}) {
	const grammar = await readGrammar();
	const highlighter = await createHighlighter({
		themes: ['github-light', 'github-dark'],
		langs: [
			'typescript',
			'tsx',
			'javascript',
			'css',
			'php',
			'json',
			'shellscript',
			'html',
			'rust',
			'go',
			'toml',
			grammar,
			...targetGrammars(grammar),
		],
	});
	try {
		let source = await readFile(resolve(sourceDir, 'index.html'), 'utf8');
		if (source.includes('<!-- xph:reference -->')) {
			const reference = renderReference(await readFile(referenceFile, 'utf8'));
			source = source.replace(/^\t*<!-- xph:reference -->/m, () => reference);
		}
		if (source.includes('<!-- xph:benchmarks -->')) {
			const results = JSON.parse(await readFile(benchmarksFile, 'utf8'));
			const cloudflareResults = JSON.parse(await readFile(cloudflareBenchmarksFile, 'utf8'));
			source = source
				.replace(/^\t*<!-- xph:benchmarks -->/m, () => renderBenchmarks(results, cloudflareResults))
				.replace(/^\t*<!-- xph:speedups -->/m, () => renderSpeedups(results));
		}
		let count = 0;
		const html = source.replace(
			/<pre\b([^>]*)><code\b([^>]*)>([\s\S]*?)<\/code><\/pre>/g,
			(_, preAttributes, codeAttributes, content) => {
				const language = /\bdata-language="([^"]+)"/.exec(codeAttributes)?.[1];
				if (!language) throw new Error(`Missing data-language on example ${count + 1}.`);
				const theme = /\bdata-theme="dark"/.test(codeAttributes) ? 'github-dark' : 'github-light';
				const code = decodeHTML(content);
				// Reference fences use Astro for GitHub; render them with our XPH grammar here.
				const lang = language === 'astro' ? 'xph' : language;
				const highlighted = highlighter.codeToHtml(code, { lang, theme });
				const tokens = /<code>([\s\S]*)<\/code>/.exec(highlighted)?.[1];
				if (tokens === undefined) throw new Error(`Could not highlight example ${count + 1}.`);
				count++;
				return `<pre${preAttributes}><code${codeAttributes}>${tokens}</code></pre>`;
			},
		);
		if (!count) throw new Error('No website examples found.');
		// Bust caches: version local asset URLs by content, so a deploy never mixes old CSS/JS with new HTML.
		const versions = Object.fromEntries(
			await Promise.all(
				['style.css', 'site.js', 'particles.js', 'favicon.svg'].map(async (file) => [
					file,
					createHash('sha256')
						.update(await readFile(resolve(sourceDir, file)))
						.digest('hex')
						.slice(0, 10),
				]),
			),
		);
		const lenis = `/*! Lenis, © darkroom.engineering, MIT license: https://github.com/darkroomengineering/lenis */\n${await readFile(lenisPath, 'utf8')}`;
		versions['lenis.js'] = createHash('sha256').update(lenis).digest('hex').slice(0, 10);
		const versioned = html.replace(
			/\b(href|src)="\.\/(style\.css|lenis\.js|site\.js|particles\.js|favicon\.svg)"/g,
			(_, attribute, file) => `${attribute}="./${file}?v=${versions[file]}"`,
		);
		// Finish highlighting before writing, so invalid examples leave the previous build intact.
		await mkdir(outDir, { recursive: true });
		await Promise.all(
			[
				'style.css',
				'site.js',
				'particles.js',
				'favicon.svg',
				'llms.txt',
				'robots.txt',
				'sitemap.xml',
				'og-image.png',
			].map((file) => copyFile(resolve(sourceDir, file), resolve(outDir, file))),
		);
		await writeFile(resolve(outDir, 'index.html'), versioned);
		await writeFile(resolve(outDir, 'lenis.js'), lenis);
		await writeFile(resolve(outDir, 'llms-full.txt'), await llmsFull({ referenceFile }));
		return { outDir, count };
	} finally {
		highlighter.dispose();
	}
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	const { outDir, count } = await buildWebsite();
	console.log(`Built ${outDir} with ${count} highlighted examples.`);
}
