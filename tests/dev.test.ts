import { afterEach, expect, it } from 'vitest';
import { mkdtemp, mkdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dev, inside, type BuildContext, type DevServer } from '../packages/xph-dev/src/index.js';

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
	await Promise.all(cleanup.splice(0).map((task) => task()));
});
const silent = {
	info() {},
	warn() {},
	error() {},
	dim: (text: string) => text,
	bold: (text: string) => text,
};

async function project() {
	const root = await realpath(await mkdtemp(join(tmpdir(), 'xph-dev-')));
	await mkdir(join(root, 'src'));
	await mkdir(join(root, 'dist'));
	cleanup.push(() => rm(root, { recursive: true, force: true }));
	return root;
}

async function start(root: string, build: (context: BuildContext) => Promise<void>) {
	const builds: BuildContext[] = [];
	const errors: string[] = [];
	const server = await dev({
		root,
		logger: silent,
		ignore: (file) => inside(join(root, 'dist'), file),
		async build(context) {
			builds.push(context);
			await build(context);
		},
		onError: (message) => void errors.push(message),
	});
	cleanup.unshift(() => server.close());
	return { server, builds, errors };
}

/** Collect the server-sent events a page would receive. */
async function listen(server: DevServer) {
	const events: { event: string; data: unknown }[] = [];
	const controller = new AbortController();
	const response = await fetch(new URL('events', server.client), {
		signal: controller.signal,
	});
	const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
	let buffer = '';
	void (async () => {
		try {
			for (;;) {
				const { value, done } = await reader.read();
				if (done) return;
				buffer += value;
				let end;
				while ((end = buffer.indexOf('\n\n')) >= 0) {
					const chunk = buffer.slice(0, end);
					buffer = buffer.slice(end + 2);
					const event = chunk.match(/^event: (.*)$/m)?.[1];
					const data = chunk.match(/^data: (.*)$/m)?.[1];
					if (event) events.push({ event, data: data && JSON.parse(data) });
				}
			}
		} catch {
			/* Aborted. */
		}
	})();
	cleanup.unshift(async () => controller.abort());
	return events;
}

async function until(test: () => boolean) {
	for (let i = 0; i < 100; i++) {
		if (test()) return;
		await new Promise((resolve) => setTimeout(resolve, 50));
	}
	throw new Error('Timed out');
}

it('builds once, serves the client and batches changes into serialized rebuilds', async () => {
	const root = await project();
	let running = 0;
	let overlapped = false;
	const { server, builds } = await start(root, async () => {
		overlapped ||= running > 0;
		running++;
		await new Promise((resolve) => setTimeout(resolve, 150));
		running--;
	});
	expect(builds).toEqual([
		{ sourceOnly: false, changed: [], client: server.client, watch: expect.any(Function) },
	]);
	expect(server.client).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/client\.js$/);
	const script = await fetch(server.client);
	expect(script.headers.get('access-control-allow-origin')).toBe('*');
	expect(await script.text()).toContain('EventSource');
	const events = await listen(server);
	await Promise.all([
		writeFile(join(root, 'src/A.xph'), '<p>A</p>'),
		writeFile(join(root, 'src/B.xph'), '<p>B</p>'),
	]);
	await until(() => builds.length > 1);
	await server.settled();
	expect(builds[1].sourceOnly).toBe(true);
	expect(builds[1].changed.sort()).toEqual([join(root, 'src/A.xph'), join(root, 'src/B.xph')]);
	await until(() => events.some((e) => e.event === 'reload'));
	// An untagged build reloads pages at once.
	expect(events.find((e) => e.event === 'reload')?.data).toBe(null);
	await writeFile(join(root, 'src/A.xph'), '<p>A2</p>');
	await until(() => builds.length > 2);
	await writeFile(join(root, 'src/A.xph'), '<p>A3</p>');
	await until(() => builds.length > 3);
	await server.settled();
	expect(overlapped).toBe(false);
});

it('ignores output, dependencies and VCS paths', async () => {
	const root = await project();
	const { server, builds } = await start(root, async () => {});
	await mkdir(join(root, 'node_modules'));
	await writeFile(join(root, 'dist/out.php'), '<?php');
	await writeFile(join(root, 'node_modules/x.js'), '');
	await new Promise((resolve) => setTimeout(resolve, 300));
	await server.settled();
	expect(builds).toHaveLength(1);
	await writeFile(join(root, 'labels.ts'), 'export {};');
	await until(() => builds.length > 1);
	expect(builds[1].sourceOnly).toBe(false);
});

it('swaps styles for stylesheet-only changes and reloads for anything else', async () => {
	const root = await project();
	const { server, builds } = await start(root, async () => {});
	const events = await listen(server);
	await writeFile(join(root, 'src/site.css'), 'p { color: red }');
	await until(() => events.length > 0);
	expect(events.map((e) => e.event)).toEqual(['styles']);
	expect(builds[1].sourceOnly).toBe(false);
	events.length = 0;
	await writeFile(join(root, 'src/site.css'), 'p { color: blue }');
	await writeFile(join(root, 'src/A.xph'), '<p>A</p>');
	await until(() => events.some((e) => e.event === 'reload'));
	expect(events.map((e) => e.event)).toEqual(['ok', 'reload']);
});

it('reports failures to open pages and new connections, then reloads after recovery', async () => {
	const root = await project();
	let fail = false;
	const { server, errors } = await start(root, async () => {
		if (fail) throw new Error('Broken build');
	});
	const events = await listen(server);
	fail = true;
	await writeFile(join(root, 'src/site.css'), 'p {');
	await until(() => events.some((e) => e.event === 'failed'));
	expect(events).toEqual([{ event: 'failed', data: 'Broken build' }]);
	expect(errors).toEqual(['Broken build']);
	const late = await listen(server);
	await until(() => late.length > 0);
	expect(late).toEqual([{ event: 'failed', data: 'Broken build' }]);
	fail = false;
	// A stylesheet-only fix still reloads: the page may be stale from the failed build.
	await writeFile(join(root, 'src/site.css'), 'p {}');
	await until(() => events.some((e) => e.event === 'reload'));
	expect(events.slice(1).map((e) => e.event)).toEqual(['ok', 'reload']);
});

it('swaps changed stylesheets in place and refreshes unhashed same-origin ones', async () => {
	const { client } = await import('../packages/xph-dev/src/client.js');
	type Link = {
		rel: string;
		href: string;
		onload?: () => void;
		parent?: Link[];
	};
	const head: Link[] = [];
	const link = (href: string): Link => ({
		rel: 'stylesheet',
		href,
		parent: head,
	});
	const attribute = (l: Link) => l.href;
	const nodes = (list: Link[]) =>
		list.map((l) =>
			Object.assign(l, {
				getAttribute: () => attribute(l),
				before(other: Link) {
					other.parent = head;
					head.splice(head.indexOf(l), 0, other);
					setTimeout(() => other.onload?.());
				},
				after(other: Link) {
					other.parent = head;
					head.splice(head.indexOf(l) + 1, 0, other);
					setTimeout(() => other.onload?.());
				},
				compareDocumentPosition: (other: Link) => (head.indexOf(other) > head.indexOf(l) ? 4 : 2),
				remove: () => head.splice(head.indexOf(l), 1),
			}),
		);
	head.push(
		...nodes([
			link('http://wp.test/assets/old.css'),
			link('http://wp.test/style.css'),
			link('https://fonts.example/font.css'),
		]),
	);
	let html =
		'<link rel="stylesheet" href="/assets/new.css"><link rel="stylesheet" href="/style.css"><link rel="stylesheet" href="https://fonts.example/font.css">';
	const listeners: Record<string, (event: { data: string }) => void> = {};
	let reloaded = false;
	const globals = {
		location: {
			href: 'http://wp.test/page',
			origin: 'http://wp.test',
			reload: () => (reloaded = true),
		},
		EventSource: class {
			addEventListener(name: string, listener: (event: { data: string }) => void) {
				listeners[name] = listener;
			}
		},
		fetch: async () => ({ ok: true, text: async () => html }),
		DOMParser: class {
			parseFromString(text: string) {
				const hrefs = [...text.matchAll(/href="([^"]+)"/g)].map((m) => m[1]);
				return {
					querySelectorAll: () => hrefs.map((href) => ({ getAttribute: () => href })),
				};
			}
		},
		document: {
			querySelectorAll: () => [...head],
			createElement: () => nodes([{ rel: '', href: '' }])[0],
			head: {
				append(l: Link) {
					head.push(l);
					setTimeout(() => l.onload?.());
				},
			},
		},
	};
	const saved = Object.keys(globals).map((key) => [key, Reflect.get(globalThis, key)] as const);
	Object.assign(globalThis, globals);
	try {
		new Function(client.replace('import.meta.url', "'http://127.0.0.1:1/client.js'"))();
		listeners.styles({ data: 'null' });
		await until(() => head.length === 3 && !head.some((l) => l.href.endsWith('old.css')));
		expect(head.map((l) => l.href)).toEqual([
			'http://wp.test/assets/new.css',
			expect.stringMatching(/^http:\/\/wp\.test\/style\.css\?xph-dev=\d+$/),
			'https://fonts.example/font.css',
		]);
		// Several that change at once keep their order around those that don't.
		const order = [
			'/assets/newer.css',
			'/style.css',
			'https://fonts.example/font.css',
			'/last.css',
		];
		html = order.map((href) => `<link rel="stylesheet" href="${href}">`).join('');
		listeners.styles({ data: 'null' });
		await until(() => head.length === 4 && !head.some((l) => l.href.endsWith('new.css')));
		expect(head.map((l) => l.href.replace('http://wp.test', '').replace(/\?.*/, ''))).toEqual(
			order,
		);
		expect(reloaded).toBe(false);
	} finally {
		for (const [key, value] of saved)
			if (value === undefined) Reflect.deleteProperty(globalThis, key);
			else Reflect.set(globalThis, key, value);
	}
});

it('reloads once the server renders the new build', async () => {
	const { client } = await import('../packages/xph-dev/src/client.js');
	const listeners: Record<string, (event: { data: string }) => void> = {};
	let reloaded = false;
	// The old server answers first, then none while the new one starts, then the new one.
	const responses = ['b1', 'b1', 'down', 'b2'];
	let fetches = 0;
	const globals = {
		location: { href: 'http://go.test/page', reload: () => (reloaded = true) },
		EventSource: class {
			addEventListener(name: string, listener: (event: { data: string }) => void) {
				listeners[name] = listener;
			}
		},
		fetch: async () => {
			const build = responses[Math.min(fetches++, responses.length - 1)];
			if (build === 'down') throw new TypeError('Failed to fetch');
			return { ok: true, status: 200, text: async () => String(build) };
		},
		DOMParser: class {
			parseFromString(build: string) {
				const src = `http://127.0.0.1:1/client.js?build=${build}`;
				return { querySelectorAll: () => [{ getAttribute: () => src }] };
			}
		},
	};
	const saved = Object.keys(globals).map((key) => [key, Reflect.get(globalThis, key)] as const);
	Object.assign(globalThis, globals);
	try {
		new Function(client.replace('import.meta.url', "'http://127.0.0.1:1/client.js?build=b1'"))();
		listeners.reload({ data: JSON.stringify('b2') });
		await until(() => reloaded);
		expect(fetches).toBe(4);
	} finally {
		for (const [key, value] of saved)
			if (value === undefined) Reflect.deleteProperty(globalThis, key);
			else Reflect.set(globalThis, key, value);
	}
});

it.each([
	{
		name: 'reloads a page that missed an update',
		shown: 'b1',
		renders: ['b2'],
		ok: true,
		reloads: 1,
	},
	{
		name: 'reloads a 404 page that the old build still renders at first',
		shown: 'b1',
		renders: ['b1', 'b2'],
		ok: false,
		reloads: 1,
	},
	{
		name: 'leaves a page of the current build',
		shown: 'b2',
		renders: ['b2'],
		ok: true,
		reloads: 0,
	},
	// It could reload forever.
	{
		name: 'leaves a page that fails without the client until the next update',
		shown: 'b1',
		renders: [''],
		ok: false,
		reloads: 0,
	},
])('$name when it connects', async ({ shown, renders, ok, reloads }) => {
	const { client } = await import('../packages/xph-dev/src/client.js');
	const listeners: Record<string, (event: { data: string }) => void> = {};
	let reloaded = 0;
	let fetches = 0;
	const globals = {
		location: { href: 'http://php.test/page', reload: () => reloaded++ },
		EventSource: class {
			addEventListener(name: string, listener: (event: { data: string }) => void) {
				listeners[name] = listener;
			}
		},
		fetch: async () => {
			const build = renders[Math.min(fetches++, renders.length - 1)];
			return { ok, status: ok ? 200 : 404, text: async () => build };
		},
		DOMParser: class {
			parseFromString(build: string) {
				const src = `http://127.0.0.1:1/client.js?build=${build}`;
				return { querySelectorAll: () => (build ? [{ getAttribute: () => src }] : []) };
			}
		},
	};
	const saved = Object.keys(globals).map((key) => [key, Reflect.get(globalThis, key)] as const);
	Object.assign(globalThis, globals);
	try {
		new Function(
			client.replace('import.meta.url', `'http://127.0.0.1:1/client.js?build=${shown}'`),
		)();
		listeners.current({ data: JSON.stringify('b2') });
		await new Promise((resolve) => setTimeout(resolve, 200));
		expect(fetches).toBe(shown === 'b2' ? 0 : renders.length);
		expect(reloaded).toBe(reloads);
		if (shown === 'b2' || reloads) return;
		// The page still has the markup of the old build, which an update in place would keep.
		listeners.styles({ data: JSON.stringify('b3') });
		await until(() => reloaded === 1);
	} finally {
		for (const [key, value] of saved)
			if (value === undefined) Reflect.deleteProperty(globalThis, key);
			else Reflect.set(globalThis, key, value);
	}
});

it('tells new connections the last build that succeeded', async () => {
	const root = await project();
	let tag = 'b1';
	const server = await dev({
		root,
		logger: silent,
		async build() {
			if (tag === 'broken') throw new Error('Broken build');
			return { build: tag };
		},
	});
	cleanup.unshift(() => server.close());
	const first = await listen(server);
	await until(() => first.length > 0);
	expect(first).toEqual([{ event: 'current', data: 'b1' }]);
	tag = 'b2';
	await writeFile(join(root, 'src/A.xph'), '<p>A</p>');
	await until(() => first.some((e) => e.event === 'reload'));
	tag = 'broken';
	await writeFile(join(root, 'src/A.xph'), '<p>');
	await until(() => first.some((e) => e.event === 'failed'));
	const late = await listen(server);
	await until(() => late.length > 1);
	expect(late).toEqual([
		{ event: 'current', data: 'b2' },
		{ event: 'failed', data: 'Broken build' },
	]);
});

it('tells pages that connect during a build the current one only after it', async () => {
	const root = await project();
	let tag = 'b1';
	let running = false;
	let finish = () => {};
	const server = await dev({
		root,
		logger: silent,
		async build({ changed }) {
			if (changed.length) {
				running = true;
				await new Promise<void>((done) => (finish = done));
				running = false;
			}
			if (tag === 'broken') throw new Error('Broken build');
			return { update: 'styles', build: tag };
		},
	});
	cleanup.unshift(() => server.close());
	const first = await listen(server);
	await until(() => first.length === 1);
	tag = 'b2';
	await writeFile(join(root, 'src/A.xph'), '<p>A</p>');
	await until(() => running);
	const second = await listen(server);
	await new Promise((resolve) => setTimeout(resolve, 100));
	expect(second).toEqual([]);
	finish();
	await until(() => second.length > 1 && first.length > 1);
	expect(first.at(-1)).toEqual({ event: 'styles', data: 'b2' });
	expect(second).toEqual([
		{ event: 'ok', data: null },
		{ event: 'current', data: 'b2' },
	]);
	tag = 'broken';
	await writeFile(join(root, 'src/A.xph'), '<p>');
	await until(() => running);
	const third = await listen(server);
	finish();
	await until(() => third.length > 1);
	expect(third).toEqual([
		{ event: 'current', data: 'b2' },
		{ event: 'failed', data: 'Broken build' },
	]);
});

it('names the build a runtime tags in its updates', async () => {
	const root = await project();
	let tag = 'b1';
	const server = await dev({ root, logger: silent, build: async () => ({ build: tag }) });
	cleanup.unshift(() => server.close());
	const events = await listen(server);
	tag = 'b2';
	await writeFile(join(root, 'src/A.xph'), '<p>A</p>');
	await until(() => events.some((e) => e.event === 'reload'));
	expect(events.find((e) => e.event === 'reload')?.data).toBe('b2');
});

it('lets the runtime decide between swapping styles and reloading', async () => {
	const root = await project();
	let update: 'styles' | 'reload' | undefined;
	const server = await dev({ root, logger: silent, build: async () => update });
	cleanup.unshift(() => server.close());
	const events = await listen(server);
	update = 'styles';
	await writeFile(join(root, 'src/A.xph'), '<p>A</p><style>p {}</style>');
	await until(() => events.length > 0);
	expect(events.map((e) => e.event)).toEqual(['styles']);
	events.length = 0;
	update = 'reload';
	await writeFile(join(root, 'src/site.css'), 'p {}');
	await until(() => events.some((e) => e.event === 'reload'));
	expect(events.map((e) => e.event)).toEqual(['ok', 'reload']);
});

it('updates in place after a failure when the runtime says so, with every file changed since', async () => {
	const root = await project();
	let fail = false;
	const batches: string[][] = [];
	const server = await dev({
		root,
		logger: silent,
		async build({ changed }) {
			batches.push(changed);
			if (fail) throw new Error('Broken build');
			return 'islands';
		},
	});
	cleanup.unshift(() => server.close());
	const events = await listen(server);
	fail = true;
	await writeFile(join(root, 'src/a.ts'), 'a');
	await until(() => events.some((e) => e.event === 'failed'));
	fail = false;
	await writeFile(join(root, 'src/b.ts'), 'b');
	await until(() => events.some((e) => e.event === 'islands'));
	expect(events.map((e) => e.event)).toEqual(['failed', 'islands']);
	expect(batches.at(-1)).toEqual(
		expect.arrayContaining([join(root, 'src/a.ts'), join(root, 'src/b.ts')]),
	);
});

it('ignores editor backups, swap files and write probes', async () => {
	const root = await project();
	const { server, builds } = await start(root, async () => {});
	for (const name of ['site.css~', '.site.css.swp', '4913', '.#site.css'])
		await writeFile(join(root, 'src', name), '');
	await new Promise((resolve) => setTimeout(resolve, 300));
	await server.settled();
	expect(builds).toHaveLength(1);
});

it('watches only the given paths', async () => {
	const root = await project();
	const builds: BuildContext[] = [];
	const server = await dev({
		root,
		paths: ['src', 'xph.config.ts'],
		logger: silent,
		build: async (context) => void builds.push(context),
	});
	cleanup.unshift(() => server.close());
	await writeFile(join(root, 'labels.ts'), 'export {};');
	await writeFile(join(root, 'dist/out.php'), '<?php');
	await new Promise((resolve) => setTimeout(resolve, 300));
	await server.settled();
	expect(builds).toHaveLength(1);
	await writeFile(join(root, 'xph.config.ts'), 'export default {};');
	await until(() => builds.length > 1);
	await writeFile(join(root, 'src/A.xph'), '<p>A</p>');
	await until(() => builds.length > 2);
	expect(builds.slice(1).map((b) => b.changed)).toEqual([
		[join(root, 'xph.config.ts')],
		[join(root, 'src/A.xph')],
	]);
});

it('watches files a build reads outside its paths until a successful build stops reading them', async () => {
	const root = await project();
	const shared = join(root, 'shared.ts');
	const broken = join(root, 'broken.ts');
	await writeFile(shared, 'export {};');
	await writeFile(broken, 'export {};');
	let read = [shared, join(root, 'src/A.xph'), join(root, 'node_modules/x/index.js')];
	let fail = false;
	const builds: BuildContext[] = [];
	const server = await dev({
		root,
		paths: ['src'],
		logger: silent,
		async build(context) {
			builds.push(context);
			context.watch(read);
			if (fail) throw new Error('Broken build');
		},
	});
	cleanup.unshift(() => server.close());
	const edit = async (file: string) => {
		// Newly watched files take a moment to attach.
		await new Promise((resolve) => setTimeout(resolve, 200));
		const count = builds.length;
		await writeFile(file, `export const at = ${Date.now()};`);
		await until(() => builds.length > count);
		await server.settled();
		return builds.at(-1)!.changed;
	};
	expect(await edit(shared)).toEqual([shared]);
	// A failed build adds what it reported and keeps watching the rest.
	fail = true;
	read = [broken];
	await edit(shared);
	// Until one succeeds, builds receive every file changed since the last that did.
	expect(await edit(broken)).toEqual([shared, broken]);
	expect(await edit(shared)).toEqual([shared, broken]);
	// A successful build that no longer reads a file stops watching it.
	fail = false;
	read = [broken];
	await edit(broken);
	const count = builds.length;
	await writeFile(shared, 'export {};');
	await new Promise((resolve) => setTimeout(resolve, 300));
	await server.settled();
	expect(builds).toHaveLength(count);
});

it('watches the components of packages that a build names', async () => {
	const root = await project();
	const file = join(root, 'node_modules/ui/Button.xph');
	const other = join(root, 'node_modules/ui/index.js');
	await mkdir(join(root, 'node_modules/ui'), { recursive: true });
	await writeFile(file, '<b>1</b>');
	await writeFile(other, '');
	const { server, builds } = await start(root, async ({ watch }) => watch([file, other]));
	await new Promise((resolve) => setTimeout(resolve, 300));
	await writeFile(other, '1');
	await writeFile(file, '<b>2</b>');
	await until(() => builds.length > 1);
	await server.settled();
	expect(builds.slice(1).flatMap(({ changed }) => changed)).toEqual([file]);
});

it.each([
	['node_modules', 'node_modules/.package-lock.json'],
	['the state of pnpm', 'node_modules/.pnpm/lock.yaml'],
])('rebuilds when an install creates %s', async (_, name) => {
	const root = await project();
	const file = join(root, name);
	const { server, builds } = await start(root, async ({ watch }) => watch([file]));
	await new Promise((resolve) => setTimeout(resolve, 300));
	await mkdir(join(root, 'node_modules/other'), { recursive: true });
	await writeFile(join(root, 'node_modules/other/index.js'), '');
	await mkdir(join(file, '..'), { recursive: true });
	await writeFile(file, '{}');
	await until(() => builds.length > 1);
	await server.settled();
	expect(builds.slice(1).flatMap(({ changed }) => changed)).toEqual([file]);
});
