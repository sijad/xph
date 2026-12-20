import { execFile } from 'node:child_process';
import { readdir, readFile, realpath, stat } from 'node:fs/promises';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
	extractServerScript,
	outDirOf,
	rustModuleName,
	SERVER_BLOCK_END,
	SERVER_BLOCK_START,
	targetOf,
	type CompileResult,
	type Config,
	offsetAt as offset,
	type LanguageServerOptions,
	type Mapping,
} from 'xph';
import { indentationUnit, ProxyClient, type Range, type VirtualDocument } from './proxy.js';

/** How long to wait for rust-analyzer to load the crate before the first request. */
const LOAD_TIMEOUT = 120_000;

/**
 * rust-analyzer for Rust server blocks. A component's server block runs inside its generated
 * module, so the client overlays that module, as the crate last built it, with the current
 * block spliced between the `// <xph:server>` markers. rust-analyzer then analyzes the block
 * in place: with the crate's types, imports and dependencies.
 *
 * The module is either in the configured outDir, a module of the crate, or in cargo's OUT_DIR
 * when xph::build compiles the components. Only the file rust-analyzer loaded answers requests,
 * so each candidate is asked for its parent module, which only a file in the crate has.
 */
export class RustClient extends ProxyClient {
	protected readonly label = 'Rust';
	protected readonly languageId = 'rust';
	// rust-analyzer speaks LSP over stdio without flags.
	protected override readonly defaultArgs: string[] = [];
	private loaded?: () => void;
	private readonly loading = new Promise<void>((resolve) => (this.loaded = resolve));
	/** Module file name → the generated file rust-analyzer loaded. */
	private modules = new Map<string, string>();
	private warned = new Set<string>();
	private crateLoaded = false;
	/** One level of rustfmt's indentation, as last seen. */
	private indentation = '    ';

	constructor(
		private project: Config,
		options: LanguageServerOptions,
		rootUri: string | undefined,
		diagnostics: (uri: string, version: number, items: any[]) => void,
		log: (message: string) => void,
	) {
		super(options, rootUri, diagnostics, log);
	}

	protected override capabilities() {
		return {
			experimental: { serverStatusNotification: true },
			// rust-analyzer only publishes syntax errors; type errors are pulled.
			textDocument: { diagnostic: { dynamicRegistration: false } },
			workspace: { diagnostics: { refreshSupport: true } },
		};
	}
	protected override async initialized() {
		await Promise.race([this.loading, new Promise((resolve) => setTimeout(resolve, LOAD_TIMEOUT))]);
		this.crateLoaded = true;
	}
	protected override notification(method: string, params: any) {
		if (method === 'experimental/serverStatus' && params?.quiescent) this.loaded?.();
	}
	protected watches(uri: string) {
		return uri.endsWith('.rs');
	}

	protected async virtualDocument(
		uri: string,
		source: string,
		_result: CompileResult,
	): Promise<VirtualDocument | undefined> {
		const block = extractServerScript(source, targetOf('rust').serverBlock).blocks[0];
		if (!block || !uri.startsWith('file:')) return;
		const root = this.root();
		const id = relative(resolve(root, this.project.srcDir ?? 'src'), fileURLToPath(uri))
			.split(sep)
			.join('/')
			.replace(/\.xph$/, '');
		const module = rustModuleName(id) + '.rs';
		const file = await this.locate(module);
		if (!file)
			return this.warn(
				module,
				`no generated ${module} that rust-analyzer loaded; build the crate once.`,
			);
		const generated = await readFile(file, 'utf8');
		const start = generated.indexOf(SERVER_BLOCK_START);
		const end = generated.lastIndexOf(SERVER_BLOCK_END);
		if (start < 0 || end < start)
			return this.warn(module, `${file} has no server block markers; rebuild it with this xph.`);
		const from = generated.indexOf('\n', start) + 1,
			to = generated.lastIndexOf('\n', end);
		const code = generated.slice(0, from) + block.code + generated.slice(to);
		return {
			uri: pathToFileURL(file).href,
			code,
			mappings: [
				{
					sourceStart: block.contentStart,
					sourceEnd: block.contentStart + block.code.length,
					generatedStart: from,
					generatedEnd: from + block.code.length,
				},
			],
		};
	}

	/** The generated module is a real file; before the block, the overlay matches it on disk. */
	protected override generatedLocation(doc: { code: string; mappings: Mapping[] }, range: Range) {
		const block = doc.mappings[0];
		return !!block && offset(doc.code, range.end) <= block.generatedStart;
	}

	/**
	 * Before the crate is loaded, rust-analyzer does not know its edition and would format as Rust
	 * 2015. Loading can take minutes, so a save does not wait for it.
	 */
	override async format(...args: Parameters<ProxyClient['format']>) {
		if (!this.crateLoaded) {
			void this.start().catch(() => {});
			this.log('Rust language server: still loading the crate; server blocks are not formatted.');
			return [];
		}
		return super.format(...args);
	}

	/**
	 * rustfmt keeps statements it cannot format, such as ones with long strings, as they are. So
	 * the block is given the indentation that rustfmt uses inside a function, which the project's
	 * rustfmt.toml decides; then converting it back restores those statements exactly.
	 */
	protected async formatBlock(code: string, file: string, options: any) {
		for (let attempt = 0; ; attempt++) {
			const body = this.reindent(code, this.indentation, {
				width: options.tabSize,
				unit: this.indentation,
			});
			const formatted = await this.formatFile(
				`${file}-${attempt}.rs`,
				`fn  __xph_block() {\n${body}\n}\n`,
				options,
			);
			const block = /^fn __xph_block\(\)\s*\{([\s\S]*)\}\s*$/.exec(formatted ?? '')?.[1];
			const indentation = /^\s*\n([ \t]+)\S/.exec(block ?? '')?.[1];
			if (!block || !indentation || indentation === this.indentation || attempt)
				return (
					block &&
					this.reindent(block, '', {
						width: (indentation ?? this.indentation).length,
						unit: indentationUnit(options),
					})
				);
			this.indentation = indentation;
		}
	}
	protected literalLines(lines: string[]) {
		return rustLiteralLines(lines.join('\n'));
	}

	private root() {
		return this.project.root
			? resolve(this.project.root)
			: this.rootUri?.startsWith('file:')
				? fileURLToPath(this.rootUri)
				: process.cwd();
	}

	private warn(module: string, message: string) {
		if (!this.warned.has(module)) this.log(`Rust language server: ${message}`);
		this.warned.add(module);
		return undefined;
	}

	/** The generated module file rust-analyzer loaded, newest candidate first. */
	private async locate(module: string): Promise<string | undefined> {
		await this.start();
		const known = this.modules.get(module);
		if (known && (await this.inCrate(known))) return known;
		this.modules.delete(module);
		const candidates = await generatedFiles(this.root(), outDirOf(this.project), module);
		for (const file of candidates)
			if (await this.inCrate(file)) {
				this.modules.set(module, file);
				this.warned.delete(module);
				return file;
			}
	}

	private async inCrate(file: string) {
		const parents = await this.request('experimental/parentModule', {
			textDocument: { uri: pathToFileURL(file).href },
			position: { line: 0, character: 0 },
		});
		return Array.isArray(parents) ? parents.length > 0 : !!parents;
	}
}

/** Lines that start inside a string. Comments and character literals can contain quotes. */
export function rustLiteralLines(code: string) {
	const literal = new Set<number>();
	const token =
		/\/\/[^\n]*|\/\*|\b(?:b|c)?r(#*)"[\s\S]*?"\1|"(?:\\[\s\S]|[^"\\])*"|'(?:\\(?:u\{[^}]*\}|x[0-9a-fA-F]{2}|.)|[^\\'\n])'/gu;
	let line = 0;
	let counted = 0;
	const lineAt = (index: number) => {
		for (; counted < index; counted++) if (code[counted] === '\n') line++;
		return line;
	};
	for (let match; (match = token.exec(code));) {
		if (match[0] === '/*') {
			// Block comments nest.
			const delimiter = /\/\*|\*\//g;
			delimiter.lastIndex = token.lastIndex;
			for (let depth = 1; depth;) {
				const next = delimiter.exec(code);
				if (!next) return literal;
				depth += next[0] === '/*' ? 1 : -1;
			}
			token.lastIndex = delimiter.lastIndex;
		} else if (!match[0].startsWith('//')) {
			const first = lineAt(match.index);
			const last = lineAt(token.lastIndex);
			for (let i = first + 1; i <= last; i++) literal.add(i);
		}
	}
	return literal;
}

/**
 * Cargo's target and build directories for the crate at `root`. Build scripts write OUT_DIR
 * into the build directory, which `build.build-dir` in .cargo/config.toml can move out of
 * `target`, as Laravel Rust apps do. Empty when cargo is unavailable.
 */
function cargoDirectories(root: string): Promise<string[]> {
	return new Promise((done) =>
		execFile(
			'cargo',
			['metadata', '--format-version', '1', '--no-deps', '--offline'],
			{ cwd: root, timeout: 10_000, maxBuffer: 64 * 1024 * 1024 },
			(error, stdout) => {
				if (error) return done([]);
				try {
					const metadata = JSON.parse(stdout);
					done(
						[metadata.build_directory, metadata.target_directory].filter(
							(dir): dir is string => typeof dir === 'string',
						),
					);
				} catch {
					done([]);
				}
			},
		),
	);
}

/** Generated copies of a module: in outDir, and in each OUT_DIR of every cargo target directory. */
export async function generatedFiles(root: string, outDir: string, module: string) {
	const files = [resolve(root, outDir, module)];
	const targets = new Set<string>(await cargoDirectories(root));
	if (process.env.CARGO_TARGET_DIR) targets.add(resolve(root, process.env.CARGO_TARGET_DIR));
	// A workspace member builds into the workspace root's target directory.
	for (let dir = root; ; dir = dirname(dir)) {
		targets.add(join(dir, 'target'));
		if (dirname(dir) === dir) break;
	}
	const list = (dir: string) => readdir(dir).catch(() => [] as string[]);
	for (const target of targets)
		for (const profile of await list(target)) {
			// target/<profile>/build, or target/<triple>/<profile>/build when cross-compiling.
			const nested = await list(join(target, profile));
			const builds = [
				join(target, profile, 'build'),
				...nested.map((name) => join(target, profile, name, 'build')),
			];
			for (const build of builds)
				for (const unit of await list(build)) {
					// build/<package>-<hash>/out, or build/<package>/<hash>/out in newer cargo.
					const outs = [
						join(build, unit, 'out'),
						...(await list(join(build, unit))).map((hash) => join(build, unit, hash, 'out')),
					];
					for (const out of outs)
						for (const name of await list(join(out, 'xph')))
							files.push(join(out, 'xph', name, module));
				}
		}
	const existing = await Promise.all(
		files.map(async (file) => {
			try {
				const stats = await stat(file);
				return stats.isFile()
					? { file, real: await realpath(file), time: stats.mtimeMs }
					: undefined;
			} catch {
				return undefined;
			}
		}),
	);
	// rust-analyzer knows a file by the path cargo metadata reported, which may or may not go
	// through a symlink such as macOS's /var; the membership check picks the one it loaded.
	return [
		...new Set(
			existing
				.filter((entry) => entry !== undefined)
				.sort((a, b) => b.time - a.time)
				.flatMap((entry) => [entry.file, entry.real]),
		),
	];
}
