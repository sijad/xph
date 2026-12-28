#!/usr/bin/env node
import { writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { createLogger, dev, inside } from './dev.js';
import {
	configPath,
	configReloader,
	inputsOf,
	jsonReport,
	loadConfig,
	outDirOf,
	projectPaths,
	reportInProject,
	type Diagnostic,
} from 'xph';
import { build, createBuilder, updateOf, type Result } from './build.js';

const logger = createLogger('xph-wordpress');

async function main() {
	const [command = 'build', ...args] = process.argv.slice(2);
	const json = args.includes('--format=json');
	const allowed: Record<string, string[]> = {
		build: [],
		dev: [],
		check: ['--format=json', '--format=text'],
	};
	const paths = args.filter((arg) => !arg.startsWith('--'));
	// check takes component files to report on; other commands take only a config.
	const files = command === 'check' ? paths.filter((path) => path.endsWith('.xph')) : [];
	const configs = paths.filter((path) => !files.includes(path));
	if (
		!Object.hasOwn(allowed, command) ||
		configs.length > 1 ||
		args.some((arg) => arg.startsWith('--') && !allowed[command].includes(arg))
	)
		throw new Error(
			'Usage: xph-wordpress <build|dev> [config.ts] | xph-wordpress check [config.ts] [file.xph…] [--format=json]',
		);
	const path = configPath(configs[0]);
	const config = await loadConfig(path);
	const { root, srcDir } = projectPaths(config);
	const outDir = resolve(root, outDirOf(config));

	const report = (diagnostics: Diagnostic[]) =>
		reportInProject(diagnostics, root, (message) => logger.warn(message));
	const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? '' : 's'}`;
	const summary = (result: Result, started: number) =>
		`${count(Object.keys(result.signatures).length, 'block')}, ${result.compiled} of ${result.components.size} components compiled ${logger.dim(`in ${Math.round(performance.now() - started)}ms`)}`;

	if (command !== 'dev') {
		const started = performance.now();
		const result = await build(config, { write: command !== 'check' });
		if (files.length) {
			const wanted = new Set(files.map((file) => resolve(file)));
			// Project-level diagnostics have no file and always show.
			result.diagnostics = result.diagnostics.filter((d) => !d.filename || wanted.has(d.filename));
		}
		if (json) {
			process.stdout.write(jsonReport(result.diagnostics));
			if (result.diagnostics.some((d) => d.severity === 'error')) process.exitCode = 1;
			return;
		}
		const errors = report(result.diagnostics);
		if (errors) {
			logger.error(errors);
			process.exitCode = 1;
		} else if (command === 'check') logger.info('check passed');
		else logger.info(`built ${summary(result, started)} → ${logger.dim(outDir)}`);
		return;
	}

	const reloadConfig = configReloader(path, config, () => loadConfig(path), 'xph-wordpress dev');
	let rebuild = createBuilder(config);
	let previous: Result | undefined;
	const server = await dev({
		root,
		paths: [srcDir, path],
		logger,
		// outDir may be inside srcDir.
		ignore: (file) => inside(outDir, file),
		async build({ sourceOnly, changed, client, watch }) {
			const next = await reloadConfig(changed);
			if (next) {
				rebuild = createBuilder(next);
				logger.info('config changed, rebuilding');
			}
			const started = performance.now();
			const result = await rebuild({ dev: true, client, sourceOnly, changed }).catch((error) => {
				watch(inputsOf(error));
				throw error;
			});
			watch(result.inputs);
			const errors = report(result.diagnostics);
			if (errors) throw new Error(errors);
			if (!changed.length) logger.info(`built ${summary(result, started)}`);
			const before = previous;
			previous = result;
			return { update: updateOf(before, result, changed), build: result.revision };
		},
		async onError(message) {
			// The block editor preview polls dev.json for errors.
			try {
				await writeFile(resolve(outDir, 'dev.json'), JSON.stringify({ errors: [message] }));
			} catch (e) {
				if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
			}
		},
	});
	const stop = () => void server.close().then(() => process.exit());
	process.once('SIGINT', stop);
	process.once('SIGTERM', stop);
}

main().catch((error) => {
	logger.error(error.message);
	process.exitCode = 1;
});
