// Serves the kitchen sink on http://localhost:8080, or on the port in PORT. `pnpm start`
// compiles the components into dist/ first.
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { basename, extname } from 'node:path';
import Page from './dist/components/Page.js';
import { renderer } from './dist/xph.js';

const types: Record<string, string> = {
	'.css': 'text/css; charset=utf-8',
	'.js': 'text/javascript; charset=utf-8',
	'.svg': 'image/svg+xml',
};

async function page(): Promise<string> {
	const response = renderer();
	// The type of `user` declares no password, so it must not reach the browser.
	const user = { name: 'Ann </script> "é" 😀', email: null, password: 'SECRET' };
	const body = await response.render(Page, { count: 7, user, tags: ['a', 'b'] });
	return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <link rel="icon" href="data:,">
    <title>Islands kitchen sink</title>
    ${response.styles()}
  </head>
  <body>
    ${body}
    ${response.scripts()}
  </body>
</html>
`;
}

const server = createServer(async (request, response) => {
	const { pathname } = new URL(request.url ?? '/', 'http://localhost');
	try {
		if (pathname === '/') {
			const html = await page();
			response.setHeader('Content-Type', 'text/html; charset=utf-8');
			response.end(html);
			return;
		}
		if (pathname.startsWith('/assets/')) {
			const name = basename(pathname);
			const file = await readFile(new URL(`./dist/assets/${name}`, import.meta.url)).catch(
				() => undefined,
			);
			if (file) {
				response.setHeader('Content-Type', types[extname(name)] ?? 'application/octet-stream');
				response.end(file);
				return;
			}
		}
		response.statusCode = 404;
		response.end('Not found');
	} catch (error) {
		console.error(error);
		response.statusCode = 500;
		response.end('Internal server error');
	}
});
server.listen(Number(process.env.PORT ?? 8080), '127.0.0.1', () =>
	console.log(`Listening on http://localhost:${(server.address() as AddressInfo).port}`),
);
