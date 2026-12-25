// Renders the website's rendering benchmark charts from benchmarks/results.json.
// They are static HTML: one panel per server language, with the times of the nested
// dashboard fixture, the most realistic one, and bars drawn in CSS.

const fixtureName = 'dashboard-nested';

// The first engine is xph; the second is what xph is compared against in the headline.
const stacks = [
	{
		target: 'php',
		engines: [
			['xph', 'xph'],
			['Blade', 'blade'],
			['Twig', 'twig'],
			['Inertia (React SSR)', 'inertia'],
		],
	},
	{
		target: 'rust',
		engines: [
			['xph', 'xph-rust'],
			['MiniJinja', 'minijinja'],
			['Inertia (React SSR)', 'inertia-rust'],
		],
	},
	{
		target: 'go',
		engines: [
			['xph', 'xph-go'],
			['html/template', 'go-template'],
			['Inertia (React SSR)', 'inertia-go'],
		],
	},
	{
		target: 'js',
		engines: [
			['xph', 'xph-js'],
			['React SSR', 'react'],
			['Next.js', 'next'],
			['Astro', 'astro'],
		],
	},
];

const median = (values) => {
	const sorted = [...values].sort((a, b) => a - b);
	const middle = Math.floor(sorted.length / 2);
	return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};

const escape = (text) =>
	String(text).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

// Microseconds in, a short label out: sub-microsecond times read better in nanoseconds.
export const formatTime = (us) => {
	if (us < 1) return `${Math.max(1, Math.round(us * 1000))} ns`;
	if (us < 10) return `${us.toFixed(1)} µs`;
	return `${Math.round(us).toLocaleString('en-US')} µs`;
};

const formatRatio = (ratio) => `${ratio < 10 ? ratio.toFixed(1) : Math.round(ratio)}×`;

// A bar of the chart, with its time and how it compares to xph's.
const renderRow = ({ label, time, xph, comparison }, slowest) =>
	`<tr${xph ? ' class="bench-xph"' : ''}><th scope="row">${escape(label)}</th><td><span class="bench-bar" style="--size:${((time / slowest) * 100).toFixed(2)}%"></span><span class="bench-value">${formatTime(time)}${comparison ? ` <span class="bench-ratio">${comparison}</span>` : ''}</span></td></tr>`;

const compare = (time, xph, more, less) => {
	const ratio = time >= xph ? time / xph : xph / time;
	if (ratio < 1.05) return 'about the same';
	return `${formatRatio(ratio)} ${time >= xph ? more : less}`;
};

// The rows of a chart, fastest first. The first one given is the xph row that others are compared to.
const renderRows = (rows, more, less) => {
	const slowest = Math.max(...rows.map((row) => row.time));
	return rows
		.toSorted((a, b) => a.time - b.time)
		.map((row) =>
			renderRow(
				row.xph ? row : { ...row, comparison: compare(row.time, rows[0].time, more, less) },
				slowest,
			),
		)
		.join('');
};

// The headline speedups for the top of the page, largest first.
export function renderSpeedups(results) {
	const fixture = results.fixtures.find((candidate) => candidate.name === fixtureName);
	if (!fixture) throw new Error(`Benchmark results have no ${fixtureName} fixture.`);
	const items = stacks
		.map(({ engines: [[, xph], [label, incumbent]] }) => ({
			label,
			ratio: median(fixture.render[incumbent]) / median(fixture.render[xph]),
		}))
		.filter(({ ratio }) => ratio > 1)
		.sort((a, b) => b.ratio - a.ratio)
		.map(
			({ label, ratio }) =>
				`<li><strong>${formatRatio(ratio)}</strong> faster than ${escape(label)}</li>`,
		);
	return `<ul class="speedups wrap" aria-label="Rendering speed">${items.join('')}</ul>
<p class="speedups-note wrap">Rendering a nested dashboard. <a href="#performance">See the benchmarks</a></p>`;
}

export function renderBenchmarks(results, cloudflareResults) {
	const fixture = results.fixtures.find((candidate) => candidate.name === fixtureName);
	if (!fixture) throw new Error(`Benchmark results have no ${fixtureName} fixture.`);
	const environment = results.environment;
	const versions = {
		php: `PHP ${environment.php} · Blade ${environment.blade} · Twig ${environment.twig} · React ${environment.react}`,
		rust: `Rust ${environment.rustc} · MiniJinja ${environment.minijinja} · inertia-laravel-rust ${environment.inertiaRust}`,
		go: `Go ${environment.go} · Laravel Go ${environment.laravelGo}`,
		js: `Node ${environment.node} · Next.js ${environment.next} · React ${environment.react} · Astro ${environment.astro}`,
	};
	const notes = {
		js: ' Next.js’s time is its whole request handler: routing, the document and its hydration data.',
	};
	const panels = stacks.map(({ target, engines }) => {
		const rows = engines
			.filter(([, key]) => fixture.render[key])
			.map(([label, key], index) => ({
				label,
				time: median(fixture.render[key]),
				xph: index === 0,
			}));
		const [xph, incumbent] = rows;
		const ratio = incumbent.time / xph.time;
		const headline =
			ratio >= 1
				? `<strong>${formatRatio(ratio)}</strong> faster than ${escape(incumbent.label)}`
				: `<strong>${formatRatio(1 / ratio)}</strong> slower than ${escape(incumbent.label)}`;
		return (
			`<div class="bench-panel" data-bench="${target}">` +
			`<p class="bench-headline">${headline} <span>rendering a nested dashboard</span></p>` +
			`<table class="bench-chart"><caption class="sr-only">Median time to render a nested dashboard; lower is better.</caption>` +
			`<thead class="sr-only"><tr><th scope="col">Engine</th><th scope="col">Median time</th></tr></thead>` +
			`<tbody>${renderRows(rows, 'slower', 'faster')}</tbody></table>` +
			`<p class="bench-note">Median time per render, warm caches; lower is better.${escape(notes[target] ?? '')} ${escape(environment.cpu)} · ${escape(versions[target])}. <a href="https://github.com/sijad/xph/tree/main/benchmarks">All templates, methodology and compile times ↗</a></p></div>`
		);
	});
	return `<div class="bench">${panels.join('')}${renderCloudflarePanel(cloudflareResults)}</div>`;
}

// CPU time that Cloudflare recorded, from benchmarks/cloudflare-live-results.json.
function renderCloudflarePanel(results) {
	const page = results.pages[fixtureName];
	if (!page) throw new Error(`Cloudflare benchmark results have no ${fixtureName} page.`);
	const { environment } = results;
	const rows = [
		['xph (Rust)', 'xph-rust'],
		['xph (JS)', 'xph-js'],
		['Astro', 'astro'],
	].map(([label, key]) => ({ label, xph: key !== 'astro', time: page[key].cpuP50 }));
	const ratio = rows.at(-1).time / rows[0].time;
	const headline =
		ratio >= 1
			? `<strong>${formatRatio(ratio)}</strong> less CPU than Astro`
			: `<strong>${formatRatio(1 / ratio)}</strong> more CPU than Astro`;
	return (
		`<div class="bench-panel" data-bench="cloudflare">` +
		`<p class="bench-headline">${headline} <span>on a live Cloudflare Worker, with xph’s Rust target</span></p>` +
		`<table class="bench-chart"><caption class="sr-only">Median CPU time per request on Cloudflare Workers; lower is better.</caption>` +
		`<thead class="sr-only"><tr><th scope="col">Framework</th><th scope="col">Median CPU time</th></tr></thead>` +
		`<tbody>${renderRows(rows, 'more CPU', 'less CPU')}</tbody></table>` +
		`<p class="bench-note">Median CPU time per request, as measured by Cloudflare on deployed Workers; lower is better. ${escape(environment.date)} · Astro ${escape(environment.astro)}. <a href="https://github.com/sijad/xph/blob/main/benchmarks/CLOUDFLARE.md">All pages, methodology and how to run it ↗</a></p></div>`
	);
}
