import { lstat, readdir, stat } from 'node:fs/promises';
import { createServer, type ServerResponse } from 'node:http';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { watch } from 'chokidar';
import { client } from './client.js';
import { createLogger, type Logger } from './logger.js';

export { createLogger, type Logger, type Level } from './logger.js';

export interface BuildContext {
	/** Only .xph files changed since the last build, so other inputs can be reused. */
	sourceOnly: boolean;
	/** Absolute paths changed since the last successful build; empty for the initial build. */
	changed: string[];
	/**
	 * URL of the live reload script to load on every page in development. Add `?build=` with the
	 * build's `build` tag, if the build returns one.
	 */
	client: string;
	/**
	 * Also watch files the build read outside `paths`, such as imported modules. Report them even
	 * when the build fails; after a successful build, files it no longer reported are unwatched.
	 */
	watch(files: Iterable<string>): void;
}

export interface DevOptions {
	/** Project directory; changed paths are logged relative to it. */
	root: string;
	/** Files and directories to watch. Defaults to the project directory. */
	paths?: string[];
	/** Paths that never trigger a rebuild, such as the output directory. */
	ignore?: (path: string) => boolean;
	/** Live reload server port. Defaults to a free port. */
	port?: number;
	/**
	 * Build once, then after each batch of changes. Throw to report a failure and keep the last good output.
	 * Return 'styles' when only stylesheets changed, 'islands' when the code of islands did too, or
	 * 'reload' when the page did; by default only a batch
	 * of stylesheets updates styles in place. Return `{ update, build }` to tag the build: pages wait
	 * until the server renders them with the client URL tagged so, for servers that serve a build
	 * only after a restart.
	 */
	build(context: BuildContext): Promise<Update | BuildOutcome | void>;
	/** Called with the message of each failed build, after it is logged. */
	onError?(message: string): void | Promise<void>;
	logger?: Logger;
}

/** How open pages pick up a successful build. */
export type Update = 'styles' | 'islands' | 'reload';

export interface BuildOutcome {
	update?: Update;
	/** The tag in the client URL of pages this build renders. */
	build?: string;
}

export interface DevServer {
	/** URL of the live reload script. */
	client: string;
	/** Resolves once pending changes are built. */
	settled(): Promise<void>;
	close(): Promise<void>;
}

const excluded = /(?:^|[/\\])(?:node_modules|\.git|\.xph)(?:[/\\]|$)/;
// Components in packages, and what package managers write on every install.
const packaged =
	/[/\\]node_modules[/\\](?:.*\.xph|\.(?:package-lock\.json|modules\.yaml|yarn-state\.yml|yarn-integrity)|\.pnpm[/\\]lock\.yaml)$/;
// Editors write backups, swap files and Vim's 4913 write probe next to the file being saved.
const scratch = /(?:~|\.sw[nop]|[/\\]4913|[/\\]\.#[^/\\]*)$/;

/** Watch a project, rebuild it one batch at a time, and reload connected browsers. */
export async function dev(options: DevOptions): Promise<DevServer> {
	const root = resolve(options.root);
	const logger = options.logger ?? createLogger();
	const names = (files: string[]) =>
		logger.dim(files.map((file) => relative(root, file)).join(', '));
	const clients = new Set<ServerResponse>();
	let failure: string | undefined;
	/** The tag of the last successful build, if it has one. */
	let current: string | null = null;
	let building = false;
	/**
	 * Pages that connected during a build. They may show that build already, or miss an earlier one,
	 * so they are told the current build after it instead of its update.
	 */
	const late = new Set<ServerResponse>();
	const write = (response: ServerResponse, event: string, data: unknown = null) =>
		response.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
	const send = (event: string, data?: unknown) => {
		for (const response of clients) write(response, event, data);
	};
	/** Send an update to the pages that were connected before its build. */
	const sendUpdate = (update: Update, build: string | null) => {
		for (const response of clients)
			if (build === null || !late.has(response)) write(response, update, build);
			else write(response, 'ok');
	};
	/** Tell the pages that connected during a build which one is current. */
	const settle = () => {
		building = false;
		if (current !== null) for (const response of late) write(response, 'current', current);
		late.clear();
	};
	const server = createServer((request, response) => {
		const path = new URL(request.url ?? '/', 'http://localhost').pathname;
		// Pages load the client from the runtime's own origin.
		response.setHeader('Access-Control-Allow-Origin', '*');
		if (path === '/client.js') {
			response.writeHead(200, {
				'Content-Type': 'text/javascript',
				'Cache-Control': 'no-store',
			});
			response.end(client);
		} else if (path === '/events') {
			response.writeHead(200, {
				'Content-Type': 'text/event-stream',
				'Cache-Control': 'no-store',
				Connection: 'keep-alive',
			});
			response.write(': connected\n\n');
			// A page rendered just before a build may connect only after its update was sent.
			if (building) late.add(response);
			else if (current !== null) write(response, 'current', current);
			if (failure !== undefined) write(response, 'failed', failure);
			clients.add(response);
			request.once('close', () => {
				clients.delete(response);
				late.delete(response);
			});
		} else {
			response.writeHead(404).end();
		}
	});
	await new Promise<void>((done, fail) => {
		server.once('error', fail);
		server.listen(options.port ?? 0, '127.0.0.1', () => {
			server.off('error', fail);
			done();
		});
	});
	const { port } = server.address() as { port: number };
	const url = `http://127.0.0.1:${port}/client.js`;

	let closed = false;
	const watched = (options.paths ?? [root]).map((path) => resolve(root, path));
	const inputs = new Set<string>();
	/** Files of packages that a build read. */
	const named = new Set<string>();
	/** The directories of those files, which the watcher has to see to find files created later. */
	const leading = new Set<string>();
	/** Watch the files a build reported; a successful build also drops the ones it no longer read. */
	function track(files: Set<string>, complete: boolean) {
		if (closed) return;
		for (const file of files) {
			if (!packaged.test(file) || named.has(file)) continue;
			named.add(file);
			for (let at = dirname(file); excluded.test(at) && !leading.has(at); at = dirname(at))
				leading.add(at);
		}
		const wanted = new Set(
			[...files].filter(
				(file) =>
					!ignored(file) &&
					(named.has(file) || !watched.some((directory) => inside(directory, file))),
			),
		);
		const added = [...wanted].filter((file) => !inputs.has(file));
		const removed = complete ? [...inputs].filter((file) => !wanted.has(file)) : [];
		for (const file of added) inputs.add(file);
		for (const file of removed) inputs.delete(file);
		if (added.length) {
			watcher.add(added);
			setTimeout(() => void recheck(added), 1000).unref();
		}
		if (removed.length) watcher.unwatch(removed);
	}
	/**
	 * Chokidar starts watching added files asynchronously and takes their mtime at that point as the
	 * baseline, so an edit made in between goes unreported. Queue files edited after the last build began.
	 */
	async function recheck(files: string[]) {
		for (const file of files) {
			if (closed || !inputs.has(file)) continue;
			try {
				if ((await stat(file)).mtimeMs > started) queueChange(file);
			} catch {
				/* Deleted; chokidar reports that once it is watching. */
			}
		}
	}
	let started = 0;
	/** Files changed by builds that failed. */
	const unbuilt = new Set<string>();
	async function run(batch: string[]) {
		if (closed) return;
		const changed = [...new Set([...unbuilt, ...batch])];
		started = Date.now();
		building = true;
		const sourceOnly = changed.length > 0 && changed.every((file) => file.endsWith('.xph'));
		const read = new Set<string>();
		const watch = (files: Iterable<string>) => {
			for (const file of files) read.add(resolve(root, file));
		};
		try {
			const outcome = await options.build({
				sourceOnly,
				changed,
				client: url,
				watch,
			});
			const { update: chosen, build = null } =
				typeof outcome === 'object' ? outcome : { update: outcome || undefined };
			const update =
				chosen ??
				(changed.every((file) => /\.(?:css|scss|sass)$/.test(file)) ? 'styles' : 'reload');
			track(read, true);
			if (closed) return;
			// After a failure, the build has to say that the page need not reload.
			const reload = failure !== undefined && !chosen;
			failure = undefined;
			current = build;
			unbuilt.clear();
			// Stylesheets and islands swap in place; anything else may change the page itself.
			if (!reload && changed.length > 0 && update !== 'reload') {
				sendUpdate(update, build);
				logger.info(
					`${logger.bold(update === 'styles' ? 'css update' : 'island update')} ${names(changed)}`,
				);
			} else {
				send('ok');
				sendUpdate('reload', build);
				if (changed.length) logger.info(`${logger.bold('page reload')} ${names(changed)}`);
			}
			settle();
		} catch (e) {
			track(read, false);
			for (const file of batch) unbuilt.add(file);
			failure = (e as Error).message;
			settle();
			send('failed', failure);
			logger.error(failure);
			await options.onError?.(failure);
		}
	}

	let queue = Promise.resolve();
	let timer: ReturnType<typeof setTimeout> | undefined;
	let pending: Promise<void> | undefined;
	let finish: (() => void) | undefined;
	const changed = new Set<string>();
	const ignored = (path: string) => {
		const file = resolve(path);
		// Files of packages are watched only when the build names them.
		return (
			(excluded.test(file) && !named.has(file)) ||
			scratch.test(file) ||
			options.ignore?.(file) === true
		);
	};
	const watcher = watch(watched, {
		ignoreInitial: true,
		followSymlinks: false,
		ignored: (path) => ignored(path) && !leading.has(resolve(path)),
	});
	/** Files the watcher reported before `sweep`. */
	let reported: Set<string> | undefined = new Set();
	watcher.on('all', (_event, path) => {
		reported?.add(resolve(path));
		queueChange(path);
	});
	/**
	 * macOS starts to deliver changes slightly after the watcher is ready, so ones made right then go
	 * unreported. Queue files edited since `time` that the watcher did not report.
	 */
	async function sweep(time: number) {
		const visit = async (path: string): Promise<void> => {
			if (closed || ignored(path)) return;
			try {
				const stats = await lstat(path);
				if (stats.isDirectory())
					for (const name of await readdir(path)) await visit(join(path, name));
				else if (stats.isFile() && stats.mtimeMs > time && !reported?.has(path)) queueChange(path);
			} catch {
				/* Deleted meanwhile. */
			}
		};
		for (const path of watched) await visit(path);
		reported = undefined;
	}
	function queueChange(path: string) {
		if (closed || ignored(path)) return;
		changed.add(resolve(path));
		pending ??= new Promise<void>((done) => {
			finish = done;
		});
		clearTimeout(timer);
		timer = setTimeout(() => {
			const done = finish!;
			const batch = [...changed];
			changed.clear();
			pending = undefined;
			finish = undefined;
			queue = queue.then(() => run(batch)).finally(done);
		}, 100);
	}
	await new Promise<void>((done) => watcher.once('ready', done));
	// More precise than `Date.now()`: files written just before are not edits.
	const ready = performance.timeOrigin + performance.now();
	setTimeout(() => void sweep(ready), 500).unref();
	queue = run([]);
	await queue;
	logger.info(`watching for changes ${logger.dim('— live reload at')} ${logger.bold(url)}`);
	return {
		client: url,
		async settled() {
			// Chokidar may still be delivering events for a write that just finished.
			await Promise.resolve();
			await (pending ?? queue);
			await queue;
		},
		async close() {
			closed = true;
			clearTimeout(timer);
			finish?.();
			await watcher.close();
			for (const response of clients) response.end();
			await new Promise<void>((done) => server.close(() => done()));
			await queue;
		},
	};
}

/** Whether `path` is `directory` or inside it. */
export function inside(directory: string, path: string): boolean {
	return path === directory || path.startsWith(directory + sep);
}
