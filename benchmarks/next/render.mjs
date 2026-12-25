// Renders the built app's pages with Next.js's production request handler, without a network.
import { IncomingMessage, ServerResponse } from 'node:http';
import { Socket } from 'node:net';

process.env.NODE_ENV = 'production';
process.env.NEXT_TELEMETRY_DISABLED = '1';
// js.mjs prints its results to stdout, so Next.js's startup messages go to stderr.
const { log } = console;
console.log = console.error;
const { default: next } = await import('next');
const app = next({ dev: false, dir: import.meta.dirname });
await app.prepare();
console.log = log;
const handle = app.getRequestHandler();

/** The response of a page, as encoded HTML. */
export const render = (name) =>
	new Promise((done, fail) => {
		const request = new IncomingMessage(new Socket());
		request.method = 'GET';
		request.url = `/${name}`;
		request.headers = { host: 'localhost' };
		request.push(null);
		const response = new ServerResponse(request);
		const chunks = [];
		const collect = (chunk, encoding) => {
			if (chunk && typeof chunk !== 'function')
				chunks.push(Buffer.from(chunk, typeof encoding === 'string' ? encoding : undefined));
		};
		// Collects the body instead of writing it to a socket.
		response.write = (chunk, encoding, callback) => {
			if (!response.headersSent) response.writeHead(response.statusCode);
			collect(chunk, encoding);
			const written = typeof encoding === 'function' ? encoding : callback;
			if (written) process.nextTick(written);
			return true;
		};
		response.end = (chunk, encoding) => {
			collect(chunk, encoding);
			response.emit('finish');
			response.emit('close');
			if (response.statusCode === 200) done(Buffer.concat(chunks));
			else fail(new Error(`Next.js answered /${name} with ${response.statusCode}`));
			return response;
		};
		handle(request, response).catch(fail);
	});
