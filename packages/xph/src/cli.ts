#!/usr/bin/env node
// Must stay the first import: it enables the compile cache before TypeScript loads.
import './compile-cache.js';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, relative, resolve, sep } from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
	build,
	createBuilder,
	outDirOf,
	stylesOnly,
	type BuildOptions,
	type BuildResult,
} from './build.js';
import { check } from './check.js';
import { findConfig, loadConfig } from './config.js';
import { readDocs } from './docs.js';
import { unifiedDiff } from './diff.js';
import { init, updateAgents, type FileEdit, type InitResult } from './init.js';
import { templateNames } from './templates.js';
import { formatComponents, inspectComponents } from './inspect.js';
import { renderComponent } from './render.js';
import { formatDiagnostics, jsonReport } from './report.js';
import { devFile, liveDev, readDev, reportCargo, writeDev, writeDevSync } from './rust/cargo.js';
import { diagnosticLocation } from './source.js';
import type { Config, Diagnostic } from './types.js';
const USAGE = `Usage:
  xph build [config.ts] [--format=json] [--skip-php-check] [--out-dir=<dir>] [--cargo]
  xph dev [config.ts] [--skip-php-check] [--cargo]
  xph check [config.ts] [file.xph…] [--format=json]
  xph components [config.ts] [--format=json]
  xph render <component> [config.ts] [--props=<json|@file>] [--server=<json|@file>] [--slots=<json|@file>] [--format=json]
  xph init [directory] [--template=<name>] [--yes]   templates: ${templateNames.join(', ')}
  xph agents [config.ts]   create or update the xph section of AGENTS.md
  xph docs [reference|start|rust|go|js|all|<search>]
  xph lsp [config.ts]`;

function usage(): never {
	throw new Error(USAGE);
}

function report(diagnostics: Diagnostic[]) {
	for (const text of formatDiagnostics(diagnostics)) console.error(text);
	return diagnostics.some((d) => d.severity === 'error');
}

const commands = ['build', 'dev', 'check', 'components', 'render', 'init', 'agents', 'docs', 'lsp'];

/** A JSON object given as `--name={…}`, or as `--name=@file` to avoid shell quoting. */
function jsonFlag(name: string, value: string | true | undefined): Record<string, unknown> {
	if (value === undefined) return {};
	if (value === true) usage();
	let data: unknown;
	try {
		data = JSON.parse(value.startsWith('@') ? readFileSync(value.slice(1), 'utf8') : value);
	} catch (e) {
		throw new Error(`--${name}: ${(e as Error).message}`);
	}
	if (typeof data !== 'object' || data === null || Array.isArray(data))
		throw new Error(`--${name} must be a JSON object, such as --${name}='{"title":"Hi"}'.`);
	return data as Record<string, unknown>;
}

async function main() {
	const command = process.argv[2] ?? 'build';
	const args = process.argv.slice(3);
	if (command === '--help' || command === '-h' || command === 'help') {
		console.log(USAGE);
		return;
	}
	if (!commands.includes(command)) usage();
	const flags = new Map<string, string | true>();
	for (const arg of args.filter((arg) => arg.startsWith('--'))) {
		const [name, ...value] = arg.slice(2).split('=');
		flags.set(name, value.length ? value.join('=') : true);
	}
	const allowed: Record<string, string[]> = {
		build: ['skip-php-check', 'compact-php', 'no-compact-php', 'out-dir', 'cargo', 'format'],
		dev: ['skip-php-check', 'compact-php', 'no-compact-php', 'cargo'],
		check: ['format'],
		components: ['format'],
		render: ['props', 'server', 'slots', 'format'],
		agents: [],
		init: ['template', 'yes'],
		docs: [],
		lsp: [],
	};
	if ([...flags.keys()].some((flag) => !allowed[command].includes(flag))) usage();
	const format = flags.get('format');
	if (format !== undefined && format !== 'json' && format !== 'text') usage();
	const json = format === 'json';
	const paths = args.filter((arg) => !arg.startsWith('--'));

	if (command === 'docs') {
		process.stdout.write(readDocs(paths.length ? paths.join(' ') : undefined));
		return;
	}
	if (command === 'init') {
		const template = flags.get('template') ?? 'php';
		if (paths.length > 1 || typeof template !== 'string') usage();
		const directory = resolve(paths[0] ?? '.');
		let unasked = 0;
		const result = await init(directory, {
			template,
			async confirm(edits) {
				if (flags.has('yes')) return true;
				if (!process.stdin.isTTY || !process.stdout.isTTY) {
					unasked = edits.length;
					return false;
				}
				return confirmEdits(edits);
			},
		});
		console.log(describeInit(directory, result));
		if (unasked)
			console.log(
				`\nRun again with --yes to have xph make the changes above to ${unasked === 1 ? '1 file' : `${unasked} files`}.`,
			);
		return;
	}
	if (command === 'lsp') {
		if (paths.length > 1) usage();
		const { start } = await import('./lsp.js');
		const path = configPath(paths[0]);
		let config: Config = { srcDir: 'src' };
		try {
			config = await loadConfig(path);
		} catch (e) {
			if ((e as NodeJS.ErrnoException).code !== 'ENOENT') console.error((e as Error).message);
		}
		start(process.stdin, process.stdout, config);
		return;
	}

	// check takes component files to report on; other commands take only a config.
	const files = command === 'check' ? paths.filter((path) => path.endsWith('.xph')) : [];
	const component = command === 'render' ? (paths.shift() ?? usage()) : '';
	const configs = paths.filter((path) => !files.includes(path));
	if (configs.length > 1) usage();
	const outDirArg = flags.get('out-dir');
	if (outDirArg === true || outDirArg === '') usage();
	const compactPHP = flags.has('compact-php')
		? true
		: flags.has('no-compact-php')
			? false
			: undefined;
	const skipPhpCheck = flags.has('skip-php-check');
	// Machine output for Cargo build scripts: rerun-if-changed lines and warnings on stdout.
	const cargo = flags.has('cargo');
	const path = configPath(configs[0]);

	try {
		const loaded = await loadConfig(path);
		const config = outDirArg === undefined ? loaded : { ...loaded, outDir: resolve(outDirArg) };
		if (command === 'dev') return await develop(config, path, { skipPhpCheck, compactPHP }, cargo);
		if (command === 'agents') {
			const directory = dirname(path);
			const result = await updateAgents(directory, config);
			for (const file of result.created) console.log(`created  ${file}`);
			for (const file of result.updated) console.log(`updated  ${file}`);
			for (const file of result.skipped) console.log(`current  ${file}`);
			return;
		}
		if (command === 'render') {
			// Stop through the render, so that it removes its temporary files.
			const interrupt = new AbortController();
			process.once('SIGINT', () => {
				process.exitCode = 130;
				interrupt.abort();
			});
			const slots = jsonFlag('slots', flags.get('slots'));
			for (const [name, html] of Object.entries(slots))
				if (typeof html !== 'string') throw new Error(`--slots: ${name} must be an HTML string.`);
			const rendered = await renderComponent(config, component, {
				props: jsonFlag('props', flags.get('props')),
				server: flags.has('server') ? jsonFlag('server', flags.get('server')) : undefined,
				slots: slots as Record<string, string>,
				signal: interrupt.signal,
			}).catch((error: unknown) => {
				if (interrupt.signal.aborted) return undefined;
				throw error;
			});
			if (!rendered) return;
			const { html, diagnostics } = rendered;
			if (json) process.stdout.write(jsonReport(diagnostics, html === undefined ? {} : { html }));
			else {
				report(diagnostics);
				if (html !== undefined) process.stdout.write(html.endsWith('\n') ? html : html + '\n');
			}
			if (html === undefined) process.exitCode = 1;
			return;
		}
		if (command === 'components') {
			const { components, diagnostics } = await inspectComponents(config);
			if (json) process.stdout.write(jsonReport(diagnostics, { components }));
			else {
				if (components.length) console.log(formatComponents(components));
				else
					console.log(
						'No components found in ' + resolve(config.root ?? '.', config.srcDir ?? 'src'),
					);
				report(diagnostics);
			}
			if (diagnostics.some((d) => d.severity === 'error')) process.exitCode = 1;
			return;
		}
		if (command === 'check') {
			let diagnostics = await check(config);
			if (files.length) {
				const wanted = new Set(files.map((file) => resolve(file)));
				// Project-level diagnostics have no file and always show.
				diagnostics = diagnostics.filter((d) => !d.filename || wanted.has(d.filename));
			}
			const failed = diagnostics.some((d) => d.severity === 'error');
			if (json) process.stdout.write(jsonReport(diagnostics));
			else {
				report(diagnostics);
				if (!diagnostics.length) console.error('No problems found.');
			}
			if (failed) process.exitCode = 1;
			return;
		}
		// Debug builds load the live reload script of a running `xph dev --cargo`.
		const dev = cargo ? await liveDev(path) : undefined;
		const client = process.env.PROFILE === 'release' ? undefined : dev?.client;
		const result = await build(config, { skipPhpCheck, compactPHP, client });
		if (cargo) return reportCargo(config, path, result, xphFiles(), devFile(path));
		const failed = result.diagnostics.some((d) => d.severity === 'error');
		if (json)
			process.stdout.write(
				jsonReport(result.diagnostics, {
					compiled: result.compiled,
					components: result.components.size,
					outDir: result.outDir,
				}),
			);
		else {
			report(result.diagnostics);
			console.error(
				failed
					? 'Build failed.'
					: `Compiled ${result.compiled} of ${result.components.size} components in ${result.outDir}`,
			);
		}
		if (failed) process.exitCode = 1;
	} catch (e) {
		if (!json) throw e;
		// Configuration and project errors, such as a missing config, in the same shape.
		process.stdout.write(
			jsonReport([
				{
					message: (e as Error).message,
					severity: 'error',
					source: 'xph',
					start: 0,
					end: 0,
				},
			]),
		);
		process.exitCode = 1;
	}
}

/** Show the changes init would make to existing files, and ask before making them. */
async function confirmEdits(edits: FileEdit[]): Promise<boolean> {
	const color = (code: number, text: string) => `\x1b[${code}m${text}\x1b[0m`;
	const lines = ['xph will make these changes:'];
	for (const edit of edits) {
		lines.push('', color(1, edit.before === undefined ? `${edit.path} (new file)` : edit.path));
		for (const line of unifiedDiff(edit.before ?? '', edit.after))
			lines.push(
				'  ' +
					(line[0] === '+' ? color(32, line) : line[0] === '-' ? color(31, line) : color(2, line)),
			);
	}
	console.log(lines.join('\n') + '\n');
	const { createInterface } = await import('node:readline/promises');
	const prompt = createInterface({
		input: process.stdin,
		output: process.stdout,
	});
	try {
		const answer = (await prompt.question('Continue? (Y/n) ')).trim().toLowerCase();
		return answer === '' || answer === 'y' || answer === 'yes';
	} finally {
		prompt.close();
	}
}

/** What init did, and what to do next. */
function describeInit(directory: string, result: InitResult) {
	const fromHere = relative(process.cwd(), directory);
	const where = fromHere.startsWith('..') ? directory : fromHere || '.';
	const lines = [`From ${result.source}`];
	for (const file of result.created) lines.push(`  created  ${file}`);
	for (const file of result.updated) lines.push(`  updated  ${file}`);
	for (const file of result.skipped) lines.push(`  kept     ${file} (already exists)`);
	const next = [...(where === '.' ? [] : [`cd ${where}`]), ...result.next];
	return `${lines.join('\n')}\n\nNext:\n${next.map((line) => '  ' + line).join('\n')}`;
}

/** `port` when it is set and free, so a restarted dev server keeps the URL that open pages load. */
async function freePort(port?: number): Promise<number | undefined> {
	if (!port) return undefined;
	const { createServer } = await import('node:net');
	return new Promise((done) => {
		const probe = createServer();
		probe.once('error', () => done(undefined));
		probe.listen(port, '127.0.0.1', () => probe.close(() => done(port)));
	});
}

/** The running xph package's code directory and its package.json, for Cargo to watch. */
function xphFiles(): string[] {
	const code = dirname(realpathSync(fileURLToPath(import.meta.url)));
	const manifest = resolve(code, '..', 'package.json');
	return existsSync(manifest) ? [code, manifest] : [code];
}

/**
 * Rebuild on changes to srcDir or the config, and live reload open pages. With `cargo`, the crate's
 * build script compiles the components: only check them, and publish the live reload script to it.
 */
async function develop(config: Config, path: string, options: BuildOptions, cargo: boolean) {
	const { createLogger, dev, inside } = await import('./dev.js');
	const logger = createLogger('xph');
	const root = resolve(config.root ?? '.');
	const srcDir = resolve(root, config.srcDir ?? 'src');
	const outDir = resolve(root, outDirOf(config));
	let rebuild = createBuilder(config);
	let previous: BuildResult | undefined;
	const port = cargo ? await freePort((await readDev(path))?.port) : undefined;
	const server = await dev({
		root,
		port,
		paths: [srcDir, path],
		logger,
		// outDir, or the directory it is staged in, may be inside srcDir.
		ignore: (file) => inside(outDir, file) || file.startsWith(outDir + '.xph-'),
		async build({ sourceOnly, changed, client, watch }) {
			if (changed.includes(path)) {
				const next = await loadConfig(path);
				const nextRoot = resolve(next.root ?? '.');
				if (
					resolve(nextRoot, outDirOf(next)) !== outDir ||
					resolve(nextRoot, next.srcDir ?? 'src') !== srcDir
				)
					throw new Error('Source or output directory changed. Restart xph dev.');
				rebuild = createBuilder(next);
				logger.info('config changed, rebuilding');
			}
			const started = performance.now();
			const result = await rebuild({
				...options,
				sourceOnly,
				changed,
				...(cargo ? { write: false } : { client }),
			});
			watch(result.inputs);
			const sources = new Map<string, string | undefined>();
			const errors: string[] = [];
			for (const d of result.diagnostics) {
				const location = diagnosticLocation(d, sources);
				const message = `${location.startsWith(root + sep) ? location.slice(root.length + 1) : location} ${d.message}${d.hint ? `\n  hint: ${d.hint}` : ''}`;
				if (d.severity === 'error') errors.push(message);
				else logger.warn(message);
			}
			if (errors.length) throw new Error(errors.join('\n'));
			if (!changed.length)
				logger.info(
					`${cargo ? 'checked' : 'compiled'} ${result.compiled} of ${result.components.size} components ${logger.dim(`in ${Math.round(performance.now() - started)}ms`)}${cargo ? ' — cargo builds them' : ` → ${logger.dim(outDir)}`}`,
				);
			// Only now: the build script must not load the client of a build that failed.
			if (cargo) await writeDev(path, { port: Number(new URL(client).port), client });
			const before = previous;
			previous = result;
			// Editing a <style> block changes only the component's stylesheet, not its PHP.
			const update: 'styles' | 'reload' =
				before &&
				changed.length > 0 &&
				changed.every((file) => /\.(?:xph|css)$/.test(file)) &&
				stylesOnly(before, result)
					? 'styles'
					: 'reload';
			return { update, build: result.build };
		},
	});
	// However dev ends, debug builds must stop loading its live reload script. A process that is
	// killed outright cannot do this; the build script then finds the server gone itself.
	if (cargo) {
		const port = Number(new URL(server.client).port);
		process.once('exit', () => writeDevSync(path, { port }));
	}
	const stop = () => void server.close().finally(() => process.exit());
	process.once('SIGINT', stop);
	process.once('SIGTERM', stop);
	process.once('SIGHUP', stop);
}
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href)
	main().catch((e) => {
		console.error(e.message);
		process.exitCode = 1;
	});

/** An explicit config, or xph.config.ts in the working directory. */
function configPath(path?: string): string {
	return path ? resolve(path) : (findConfig(process.cwd()) ?? resolve('xph.config.ts'));
}
