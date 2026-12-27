import { existsSync, writeFileSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { connect } from 'node:net';
import { dirname, resolve } from 'node:path';
import type { BuildResult } from '../build.js';
import type { Revisions } from '../islands.js';
import { formatDiagnostic } from '../report.js';
import type { Config } from '../types.js';

/**
 * Tell Cargo which files the build read, so it reruns the build script when one changes, and
 * report warnings as `cargo:warning`. Errors go to stderr and fail the build script.
 */
export function reportCargo(
	config: Config,
	path: string,
	result: BuildResult,
	/** xph's own files: upgrading or rebuilding it can change the generated code. */
	xph: string[],
	/** The file `xph dev --cargo` publishes its live reload script in. */
	dev?: string,
) {
	const root = resolve(config.root ?? '.');
	const watched = new Set([
		path,
		// A directory reruns the script when any file in it changes, including added components.
		resolve(root, config.srcDir ?? 'src'),
		...result.components.keys(),
		// Cargo would rerun the script every time for one that is missing; a failed build runs again anyway.
		...result.inputs.filter((file) => existsSync(file)),
		...xph,
		// Starting or stopping `xph dev --cargo` adds or removes the live reload script.
		...(dev ? [dev] : []),
	]);
	const lines = [...watched].map((file) => `cargo::rerun-if-changed=${file}`);
	const sources = new Map<string, string | undefined>();
	const errors: string[] = [];
	for (const d of result.diagnostics) {
		const message = formatDiagnostic(d, sources);
		if (d.severity === 'error') errors.push(message);
		// One warning per line: Cargo ends a directive at the newline.
		else lines.push(...message.split('\n').map((line) => `cargo::warning=${line}`));
	}
	process.stdout.write(lines.join('\n') + '\n');
	if (errors.length) {
		console.error(errors.join('\n'));
		process.exitCode = 1;
	}
}

/**
 * Where `xph dev --cargo` tells the build script about its live reload server: `{ port, client }`
 * while it runs, `{ port }` after, so the next run keeps the port and open pages reconnect.
 */
export function devFile(path: string): string {
	return resolve(dirname(path), 'node_modules', '.cache', 'xph', 'dev.json');
}

export async function readDev(
	path: string,
): Promise<{ port?: number; client?: string } | undefined> {
	try {
		const value = JSON.parse(await readFile(devFile(path), 'utf8'));
		return typeof value === 'object' && value ? value : {};
	} catch {
		return undefined;
	}
}

/** Write the dev file when its content changes: Cargo reruns the build script on any write. */
export async function writeDev(path: string, value: { port: number; client?: string }) {
	const file = devFile(path);
	const content = JSON.stringify(value) + '\n';
	if ((await readFile(file, 'utf8').catch(() => undefined)) === content) return;
	await mkdir(dirname(file), { recursive: true });
	await writeFile(file, content);
}

/**
 * The dev file as the build script should use it. A missing file is created empty, since Cargo
 * cannot notice a file it was never told to watch. A client whose server is gone, after `xph dev`
 * was killed or crashed, is dropped from the file, so pages do not load a dead script and the next
 * `xph dev` reruns the build script when it writes the client back.
 */
export async function liveDev(path: string): Promise<{ port?: number; client?: string }> {
	const dev = await readDev(path);
	if (!dev) {
		const file = devFile(path);
		await mkdir(dirname(file), { recursive: true });
		// 'wx': never overwrite what a starting `xph dev` just wrote.
		await writeFile(file, '{}\n', { flag: 'wx' }).catch(() => undefined);
		return (await readDev(path)) ?? {};
	}
	if (!dev.client || (await listening(new URL(dev.client)))) return dev;
	const rest = { port: dev.port };
	await writeFile(devFile(path), JSON.stringify(rest) + '\n');
	return rest;
}

function listening(url: URL): Promise<boolean> {
	return new Promise((done) => {
		const socket = connect({ host: url.hostname, port: Number(url.port), timeout: 500 });
		const finish = (alive: boolean) => {
			socket.destroy();
			done(alive);
		};
		socket.once('connect', () => finish(true));
		socket.once('error', () => finish(false));
		socket.once('timeout', () => finish(false));
	});
}

/** {@link writeDev} for exit handlers, which cannot wait. */
export function writeDevSync(path: string, value: { port: number; client?: string }) {
	try {
		writeFileSync(devFile(path), JSON.stringify(value) + '\n');
	} catch {
		// The cache directory is gone; the next build script recreates it.
	}
}

/**
 * What the build script's earlier development builds were, as each runs in a process of its own.
 * Cargo does not watch this file, which every such build writes.
 */
const revisionsFile = (path: string) => resolve(dirname(devFile(path)), 'revisions.json');

export async function readRevisions(path: string): Promise<Revisions> {
	try {
		return JSON.parse(await readFile(revisionsFile(path), 'utf8')) as Revisions;
	} catch {
		return {};
	}
}

export async function writeRevisions(path: string, revisions: Revisions) {
	await mkdir(dirname(revisionsFile(path)), { recursive: true });
	await writeFile(revisionsFile(path), JSON.stringify(revisions));
}
