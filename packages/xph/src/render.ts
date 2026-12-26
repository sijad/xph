import { mkdtemp, rm } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { build, outDirOf } from './build.js';
import { idFromPath, projectPaths } from './paths.js';
import { contractErrors, restorations, typeScriptType } from './contracts.js';
import { RenderError } from './js/runtime.js';
import { MissingServerData, run } from './preview/runtime.js';
import { previewBackend } from './preview/target.js';
import { targetOf } from './targets.js';
import type { CompileResult, Config, Contract, Diagnostic } from './types.js';

type Data = Record<string, unknown>;

export interface RenderOptions {
	/** The component's props, as JSON data. */
	props?: Data;
	/** Slot content as HTML, by slot name; `default` is the unnamed slot. */
	slots?: Record<string, string>;
	/**
	 * What server blocks would return, by component name, to render without running them. A
	 * `Server` method's value is what every call returns.
	 */
	server?: Record<string, unknown>;
	/** Stops the render, which then rejects with the signal's reason. */
	signal?: AbortSignal;
}

export interface RenderResult {
	/** The component's HTML; undefined when the build or the render failed. */
	html?: string;
	diagnostics: Diagnostic[];
}

/**
 * Render with the target's own tools, running server blocks. The project is built into a
 * temporary directory; its own output is untouched.
 */
async function runNative(
	config: Config,
	id: string,
	given: Data,
	type: Contract,
	slots: Record<string, string>,
	signal: AbortSignal | undefined,
): Promise<RenderResult | { error: string }> {
	const { runner } = targetOf(config.target);
	const root = resolve(config.root ?? '.');
	const projectOutDir = resolve(root, outDirOf(config));
	const props = structuredClone(given);
	const restored = restorations(props, type);
	// `Date.parse` reads more than the languages do, such as a date without a time.
	for (const { path, ...found } of restored)
		if (found.kind === 'date') {
			const parent = path.slice(0, -1).reduce<any>((data, key) => data[key], props);
			parent[path.at(-1)!] = new Date(found.millis).toISOString();
		}
	const directory = await mkdtemp(join(runner.directory(projectOutDir), '.xph-render-'));
	try {
		const outDir = join(directory, basename(projectOutDir));
		// Debug output locates runtime errors in the component.
		const built = await build({ ...config, outDir, debug: true });
		signal?.throwIfAborted();
		const { diagnostics } = built;
		if (diagnostics.some((d) => d.severity === 'error')) return { diagnostics };
		const output = await runner.run({
			config,
			root,
			id,
			props,
			restored,
			slots,
			directory,
			outDir,
			projectOutDir,
			signal,
		});
		signal?.throwIfAborted();
		return 'error' in output ? output : { html: output.html, diagnostics };
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
}

/**
 * Render one component with JSON data, to see its HTML without an application. Templates run as
 * JavaScript, whatever the target. Only when the component needs server data and `server` is not
 * given does the target's toolchain run it, server blocks included.
 */
export async function renderComponent(
	config: Config,
	component: string,
	{ props = {}, slots = {}, server: given, signal }: RenderOptions = {},
): Promise<RenderResult> {
	const server = given ?? {};
	const { srcDir } = projectPaths(config);
	const idOf = (file: string) => idFromPath(srcDir, file);
	const { components: results, diagnostics } = await build(config, {
		write: false,
		backend: previewBackend(targetOf(config.target)),
	});
	signal?.throwIfAborted();
	if (diagnostics.some((d) => d.severity === 'error')) return { diagnostics };
	const failed = (message: string, at: Partial<Diagnostic> = {}): RenderResult => ({
		diagnostics: [
			...diagnostics,
			{ message, severity: 'error', source: 'xph', code: 'render', start: 0, end: 0, ...at },
		],
	});
	const files = new Map([...results.keys()].map((file) => [idOf(file), file]));
	const components = new Map<string, CompileResult>(
		[...results].map(([file, result]) => [idOf(file), result]),
	);

	// A name such as `ui/Card`, or a path to the file.
	const path = idOf(resolve(component));
	const id =
		component.endsWith('.xph') && components.has(path) ? path : component.replace(/\.xph$/, '');
	const names =
		[...components]
			.filter(([, { shared }]) => !shared)
			.map(([name]) => name)
			.sort()
			.join(', ') || 'none';
	if (!components.has(id)) return failed(`Unknown component "${id}". Components: ${names}.`);
	if (components.get(id)!.shared)
		return failed(`${id} is shared server code, which renders nothing. Components: ${names}.`);

	const errors = contractErrors(props, components.get(id)!.props, 'props');
	for (const [name, data] of Object.entries(server))
		errors.push(
			...(components.has(name)
				? contractErrors(data, components.get(name)!.server, `server data of ${name}`)
				: [`Unknown component "${name}" in the server data. Components: ${names}.`]),
		);
	if (errors.length) return failed(errors.join('\n'));

	const hasServer = ({ server }: CompileResult) =>
		server.kind === 'object' && (Object.keys(server.fields).length > 0 || !!server.index);
	/** Components that `id` can render and whose server data was not given. */
	const missing = () => {
		const seen = new Set<string>();
		const visit = (name: string) => {
			if (seen.has(name)) return;
			seen.add(name);
			const file = files.get(name)!;
			for (const path of Object.values(components.get(name)!.imports))
				visit(idOf(resolve(file, '..', path)));
		};
		visit(id);
		return [...seen].filter(
			(name) => hasServer(components.get(name)!) && !Object.hasOwn(server, name),
		);
	};

	/** The shape of the `--server` data that is missing. */
	const wanted = () =>
		missing()
			.map((name) => `${JSON.stringify(name)}: ${typeScriptType(components.get(name)!.server)}`)
			.join(', ');

	if (!given && missing().length) {
		const result = await runNative(config, id, props, components.get(id)!.props, slots, signal);
		return 'error' in result
			? failed(result.error, {
					hint: `To render without running server blocks, pass the data they would return as JSON with --server, by component: ${wanted()}.`,
				})
			: result;
	}

	try {
		const html = await run(
			new Map(
				[...components].map(([name, result]) => [
					name,
					{
						code: result.preview!,
						server() {
							if (Object.hasOwn(server, name)) return server[name] as Data;
							if (!hasServer(result)) return {};
							throw new MissingServerData(
								`With --server, server blocks do not run. Also pass the data of: ${wanted()}.`,
							);
						},
					},
				]),
			),
			id,
			props,
			slots,
		);
		return { html, diagnostics };
	} catch (e) {
		if (!(e instanceof RenderError)) throw e;
		const { cause, location } = e;
		const message = cause instanceof Error ? cause.message : String(cause);
		if (!location || cause instanceof MissingServerData) return failed(message);
		// The preview compiles positions as source offsets.
		const [start, end] = [location.start, location.end] as unknown as [number, number];
		return failed(message, { filename: files.get(location.component), start, end });
	}
}
