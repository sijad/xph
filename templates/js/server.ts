import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { basename, extname } from "node:path";
import Page from "./views/components/Page.js";
import { renderer } from "./views/xph.js";

const types: Record<string, string> = {
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
};

async function page(): Promise<string> {
  // Collects the styles and scripts of everything this response renders.
  const response = renderer();
  const body = await response.render(Page, {
    title: "Hello from xph",
    items: ["Typed props", "Scoped styles", "Server blocks in TypeScript"],
  });
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width">
<title>{{title}}</title>
${response.styles()}
</head>
<body>
${body}
${response.scripts()}
</body>
</html>`;
}

const server = createServer(async (request, response) => {
  const { pathname } = new URL(request.url ?? "/", "http://localhost");
  try {
    if (pathname === "/") {
      const html = await page();
      response.setHeader("Content-Type", "text/html; charset=utf-8");
      return response.end(html);
    }
    if (pathname.startsWith("/assets/")) {
      const name = basename(pathname);
      const file = await readFile(
        new URL(`./views/assets/${name}`, import.meta.url),
      ).catch(() => undefined);
      if (file) {
        response.setHeader(
          "Content-Type",
          types[extname(name)] ?? "application/octet-stream",
        );
        return response.end(file);
      }
    }
    response.statusCode = 404;
    response.end("Not found");
  } catch (error) {
    console.error(error);
    response.statusCode = 500;
    response.end("Internal server error");
  }
});

const port = Number(process.env.PORT ?? 8080);
server.listen(port, () => console.log(`http://localhost:${port}`));
