// Renders the Page component with typed props and serves it, with its assets, on
// http://localhost:8080, using only Node.js. `pnpm start` compiles the components into dist/
// and starts the server; `pnpm print` prints the page.
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { basename, extname } from 'node:path';
import Page from './dist/components/Page.js';
import { renderer } from './dist/xph.js';

const types: Record<string, string> = {
	'.css': 'text/css; charset=utf-8',
	'.js': 'text/javascript; charset=utf-8',
	'.svg': 'image/svg+xml',
};

async function page(): Promise<string> {
	const title = 'Hello from xph';
	// The renderer collects the styles and scripts of the components it renders, so render
	// the body before asking it for them.
	const response = renderer();
	const body = await response.render(Page, {
		title,
		items: ['Typed props', 'Native JavaScript', 'Scoped CSS'],
	});
	return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>${title}</title>
    ${response.styles()}
  </head>
  <body>
    ${body}
    ${response.scripts()}
  </body>
</html>
`;
}

if (process.argv.includes('--print')) {
	process.stdout.write(await page());
} else {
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
	server.listen(8080, '127.0.0.1', () => console.log('Listening on http://localhost:8080'));
}
