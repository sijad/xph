import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';

/** The server's own state changed while it worked on a request, such as when it loads the project. */
const CONTENT_MODIFIED = -32801;
/** How often to ask again after that, and how long to wait before. */
const RETRIES = 10;
const RETRY_DELAY = 100;

interface Pending {
	method: string;
	params: any;
	attempt: number;
	resolve: (value: any) => void;
	timer: ReturnType<typeof setTimeout>;
}

export interface ConnectionOptions {
	/** Display name, such as PHP. */
	label: string;
	command: string;
	args: string[];
	cwd?: string;
	log: (message: string) => void;
	/** The value of a setting the server asks for, such as `php.version`. */
	setting: (section: string | undefined) => unknown;
	/** A notification from the server, or a request other than for settings. */
	received?: (method: string, params: any) => void;
	closed?: () => void;
}

/** A language server that xph runs and talks to over stdio. */
export class Connection {
	private child?: ChildProcessWithoutNullStreams;
	private buffer = Buffer.alloc(0);
	private sequence = 0;
	private pending = new Map<number, Pending>();
	stopped = false;

	constructor(private options: ConnectionOptions) {
		const child = spawn(options.command, options.args, { shell: false, cwd: options.cwd });
		this.child = child;
		child.stdin.on('error', () => {});
		child.stderr.on('data', (chunk) => options.log(chunk.toString()));
		child.on('error', (error) => {
			options.log(`${options.label} language server: ${error.message}`);
			this.dispose();
		});
		child.on('exit', () => this.dispose());
		child.stdout.on('data', (chunk: Buffer) => this.read(chunk));
	}

	private read(chunk: Buffer) {
		this.buffer = Buffer.concat([this.buffer, chunk]);
		while (true) {
			const end = this.buffer.indexOf('\r\n\r\n');
			if (end < 0) return;
			const length = Number(
				/Content-Length:\s*(\d+)/i.exec(this.buffer.subarray(0, end).toString())?.[1],
			);
			if (!Number.isFinite(length)) {
				this.dispose();
				return;
			}
			if (this.buffer.length < end + 4 + length) return;
			const body = this.buffer.subarray(end + 4, end + 4 + length).toString();
			this.buffer = this.buffer.subarray(end + 4 + length);
			try {
				this.receive(JSON.parse(body));
			} catch (error) {
				this.options.log(String(error));
			}
		}
	}

	private receive(message: any) {
		if (message.method && message.id !== undefined) {
			this.options.received?.(message.method, message.params);
			const result =
				message.method === 'workspace/configuration'
					? message.params.items.map((item: any) => this.options.setting(item.section) ?? null)
					: null;
			this.write({ id: message.id, result });
		} else if (message.id !== undefined) {
			const pending = this.pending.get(message.id);
			if (!pending) return;
			if (message.error?.code === CONTENT_MODIFIED && pending.attempt < RETRIES) {
				pending.attempt++;
				setTimeout(() => {
					// It may have timed out, or the server stopped.
					if (!this.pending.delete(message.id)) return;
					this.ask(pending);
				}, RETRY_DELAY);
				return;
			}
			clearTimeout(pending.timer);
			this.pending.delete(message.id);
			pending.resolve(message.result ?? null);
		} else if (message.method) this.options.received?.(message.method, message.params);
	}

	private write(message: object) {
		const body = JSON.stringify({ jsonrpc: '2.0', ...message });
		this.child?.stdin.write(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
	}

	notify(method: string, params: any) {
		this.write({ method, params });
	}

	/** The server's answer; null when it has none, fails or takes too long. */
	request(method: string, params: any, timeout = 10_000): Promise<any> {
		if (this.stopped) return Promise.resolve(null);
		return new Promise((resolve) => {
			const pending: Pending = {
				method,
				params,
				attempt: 0,
				resolve,
				timer: setTimeout(() => {
					for (const [id, each] of this.pending) if (each === pending) this.pending.delete(id);
					resolve(null);
				}, timeout),
			};
			this.ask(pending);
		});
	}

	private ask(pending: Pending) {
		const id = ++this.sequence;
		this.pending.set(id, pending);
		this.write({ id, method: pending.method, params: pending.params });
	}

	/** Let this process exit while the server runs; it stops when its input closes. */
	unref() {
		this.child?.unref();
		for (const stream of [this.child?.stdin, this.child?.stdout, this.child?.stderr])
			(stream as unknown as { unref?(): void } | undefined)?.unref?.();
	}

	dispose() {
		if (this.stopped) return;
		this.stopped = true;
		const child = this.child;
		this.child = undefined;
		child?.stdin.end();
		child?.kill();
		for (const pending of this.pending.values()) {
			clearTimeout(pending.timer);
			pending.resolve(null);
		}
		this.pending.clear();
		this.options.closed?.();
	}
}
