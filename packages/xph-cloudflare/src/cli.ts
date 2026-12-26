#!/usr/bin/env node
import { relative } from 'node:path';
import {
	configPath,
	formatInProject,
	jsonReport,
	loadConfig,
	pathFrom,
	projectPaths,
	type Diagnostic,
} from 'xph';
import { build } from './build.js';

const USAGE = 'Usage: xph-cloudflare <build|check> [config.ts] [--format=json]';

async function main() {
	const [command = 'build', ...args] = process.argv.slice(2);
	const json = args.includes('--format=json');
	const paths = args.filter((arg) => !arg.startsWith('--'));
	if (
		!['build', 'check'].includes(command) ||
		paths.length > 1 ||
		args.some((arg) => arg.startsWith('--') && arg !== '--format=json')
	)
		throw new Error(USAGE);
	const config = await loadConfig(configPath(paths[0]));
	const { root } = projectPaths(config);
	const started = performance.now();
	const result = await build(config, { write: command === 'build' });
	if (json) {
		process.stdout.write(jsonReport(result.diagnostics));
		if (result.diagnostics.some((d) => d.severity === 'error')) process.exitCode = 1;
		return;
	}
	const sources = new Map<string, string | undefined>();
	const format = (d: Diagnostic) => formatInProject(d, root, sources);
	for (const d of result.diagnostics.filter((d) => d.severity === 'warning'))
		console.warn('warning: ' + format(d));
	const errors = result.diagnostics.filter((d) => d.severity === 'error');
	if (errors.length) {
		console.error(errors.map((d) => 'error: ' + format(d)).join('\n'));
		process.exitCode = 1;
		return;
	}
	const ms = Math.round(performance.now() - started);
	if (command === 'check')
		console.log(`xph-cloudflare: check passed, ${result.routes.length} routes`);
	else
		console.log(
			`xph-cloudflare: ${result.routes.length} routes, ${result.components.size} components built in ${ms}ms → ${relative(process.cwd(), result.outDir) || '.'}`,
		);
	for (const route of result.routes) console.log(`  ${route.route}  ${pathFrom(root, route.file)}`);
}

main().catch((error) => {
	console.error(`xph-cloudflare: ${error.message}`);
	process.exitCode = 1;
});
