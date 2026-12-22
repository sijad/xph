// Renders the website's rendering benchmark chart from benchmarks/results.json.
// The chart is static HTML: one panel per server language for the nested dashboard fixture,
// the most realistic one, with bars drawn in CSS.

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

export function renderBenchmarks(results) {
	const fixture = results.fixtures.find((candidate) => candidate.name === fixtureName);
	if (!fixture) throw new Error(`Benchmark results have no ${fixtureName} fixture.`);
	const environment = results.environment;
	const versions = {
		php: `PHP ${environment.php} · Blade ${environment.blade} · Twig ${environment.twig} · React ${environment.react}`,
		rust: `Rust ${environment.rustc} · MiniJinja ${environment.minijinja} · inertia-laravel-rust ${environment.inertiaRust}`,
		go: `Go ${environment.go} · Laravel Go ${environment.laravelGo}`,
		js: `Node ${environment.node} · React ${environment.react}`,
	};
	const panels = stacks.map(({ target, engines }) => {
		const rows = engines
			.filter(([, key]) => fixture.render[key])
			.map(([label, key]) => ({ label, time: median(fixture.render[key]) }));
		const [xph, incumbent] = rows;
		const slowest = Math.max(...rows.map((row) => row.time));
		const ratio = incumbent.time / xph.time;
		const headline =
			ratio >= 1
				? `<strong>${formatRatio(ratio)}</strong> faster than ${escape(incumbent.label)}`
				: `<strong>${formatRatio(1 / ratio)}</strong> slower than ${escape(incumbent.label)}`;
		const body = rows
			.map(
				(row, index) =>
					`<tr${index === 0 ? ' class="bench-xph"' : ''}><th scope="row">${escape(row.label)}</th><td><span class="bench-bar" style="--size:${((row.time / slowest) * 100).toFixed(2)}%"></span><span class="bench-value">${formatTime(row.time)}</span></td></tr>`,
			)
			.join('');
		return (
			`<div class="bench-panel" data-bench="${target}">` +
			`<p class="bench-headline">${headline} <span>rendering a nested dashboard</span></p>` +
			`<table class="bench-chart"><caption class="sr-only">Median time to render a nested dashboard; lower is better.</caption>` +
			`<thead class="sr-only"><tr><th scope="col">Engine</th><th scope="col">Median time</th></tr></thead>` +
			`<tbody>${body}</tbody></table>` +
			`<p class="bench-note">Median time per render, warm caches; lower is better. ${escape(environment.cpu)} · ${escape(versions[target])}. <a href="https://github.com/sijad/xph/tree/main/benchmarks">All templates, methodology and compile times ↗</a></p></div>`
		);
	});
	return `<div class="bench">${panels.join('')}</div>`;
}
