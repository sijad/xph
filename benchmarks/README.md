# xph vs Blade, Twig, MiniJinja, html/template, Inertia, React, Next.js, Astro and Kita

Median microseconds per operation; lower is better. Percentages show the fastest engine’s reduction in time relative to each other engine.

## Compilation

### PHP

| Fixture          |     xph | Blade |   Twig | Inertia | Fastest | Less time than others                            |
| ---------------- | ------: | ----: | -----: | ------: | ------- | ------------------------------------------------ |
| static           |   13.59 |  1.55 |  31.89 |    9.93 | Blade   | 88.61% vs xph; 95.15% vs Twig; 84.42% vs Inertia |
| escaped          |  915.13 |  2.47 |  82.30 |    9.87 | Blade   | 99.73% vs xph; 97.00% vs Twig; 74.97% vs Inertia |
| list-100         | 1148.16 |  7.24 | 191.59 |   11.18 | Blade   | 99.37% vs xph; 96.22% vs Twig; 35.30% vs Inertia |
| control-flow-100 | 1215.18 |  9.51 | 245.79 |   11.82 | Blade   | 99.22% vs xph; 96.13% vs Twig; 19.55% vs Inertia |
| dashboard-nested | 1680.80 | 23.45 | 550.68 |   17.07 | Inertia | 98.98% vs xph; 27.23% vs Blade; 96.90% vs Twig   |

### Rust

| Fixture          |     xph | MiniJinja | Fastest   | Less time than others |
| ---------------- | ------: | --------: | --------- | --------------------- |
| static           |   17.31 |      0.20 | MiniJinja | 98.85% vs xph         |
| escaped          | 1079.08 |      0.35 | MiniJinja | 99.97% vs xph         |
| list-100         | 1471.89 |      1.03 | MiniJinja | 99.93% vs xph         |
| control-flow-100 | 1489.56 |      1.61 | MiniJinja | 99.89% vs xph         |
| dashboard-nested | 2217.41 |      3.69 | MiniJinja | 99.83% vs xph         |

### Go

| Fixture          |     xph | html/template | Fastest       | Less time than others |
| ---------------- | ------: | ------------: | ------------- | --------------------- |
| static           |   15.62 |          0.72 | html/template | 95.38% vs xph         |
| escaped          | 1073.41 |          1.31 | html/template | 99.88% vs xph         |
| list-100         | 1408.34 |          2.76 | html/template | 99.80% vs xph         |
| control-flow-100 | 1476.68 |          4.34 | html/template | 99.71% vs xph         |
| dashboard-nested | 2570.86 |         10.44 | html/template | 99.59% vs xph         |

### JavaScript

| Fixture          |     xph | React | Astro |  Kita | Fastest | Less time than others                          |
| ---------------- | ------: | ----: | ----: | ----: | ------- | ---------------------------------------------- |
| static           |   12.61 |  9.93 | 10.40 | 10.12 | React   | 21.27% vs xph; 4.56% vs Astro; 1.91% vs Kita   |
| escaped          |  944.64 |  9.87 | 10.72 | 10.44 | React   | 98.96% vs xph; 7.90% vs Astro; 5.46% vs Kita   |
| list-100         | 1091.52 | 11.18 | 12.10 | 11.20 | React   | 98.98% vs xph; 7.60% vs Astro; 0.11% vs Kita   |
| control-flow-100 | 1224.04 | 11.82 | 15.01 | 12.28 | React   | 99.03% vs xph; 21.24% vs Astro; 3.73% vs Kita  |
| dashboard-nested | 1665.71 | 17.07 | 21.46 | 16.11 | Kita    | 99.03% vs xph; 5.62% vs React; 24.93% vs Astro |

## Rendering

### PHP

| Fixture          |    xph |  Blade |   Twig | Inertia | Fastest | Less time than others                              |
| ---------------- | -----: | -----: | -----: | ------: | ------- | -------------------------------------------------- |
| static           |   0.15 |   1.39 |   0.94 |   79.54 | xph     | 89.53% vs Blade; 84.47% vs Twig; 99.82% vs Inertia |
| escaped          |   0.50 |   2.13 |   1.55 |   79.22 | xph     | 76.34% vs Blade; 67.51% vs Twig; 99.36% vs Inertia |
| list-100         |  16.29 |  40.08 |  50.74 |  153.34 | xph     | 59.35% vs Blade; 67.88% vs Twig; 89.37% vs Inertia |
| control-flow-100 |  19.11 |  41.83 |  54.57 |  159.20 | xph     | 54.32% vs Blade; 64.98% vs Twig; 88.00% vs Inertia |
| dashboard-nested | 160.08 | 339.88 | 371.48 |  647.00 | xph     | 52.90% vs Blade; 56.91% vs Twig; 75.26% vs Inertia |

### Rust

| Fixture          |   xph | MiniJinja | Inertia | Fastest | Less time than others                  |
| ---------------- | ----: | --------: | ------: | ------- | -------------------------------------- |
| static           |  0.01 |      0.14 |   78.10 | xph     | 91.61% vs MiniJinja; 99.98% vs Inertia |
| escaped          |  0.18 |      0.38 |   81.21 | xph     | 51.88% vs MiniJinja; 99.78% vs Inertia |
| list-100         |  2.60 |     17.33 |  170.05 | xph     | 84.98% vs MiniJinja; 98.47% vs Inertia |
| control-flow-100 |  2.96 |     21.25 |  160.21 | xph     | 86.05% vs MiniJinja; 98.15% vs Inertia |
| dashboard-nested | 31.49 |    145.61 |  638.92 | xph     | 78.37% vs MiniJinja; 95.07% vs Inertia |

### Go

| Fixture          |   xph | html/template | Inertia | Fastest | Less time than others                      |
| ---------------- | ----: | ------------: | ------: | ------- | ------------------------------------------ |
| static           |  0.03 |          0.04 |   92.13 | xph     | 16.41% vs html/template; 99.96% vs Inertia |
| escaped          |  0.13 |          0.73 |   95.35 | xph     | 82.30% vs html/template; 99.87% vs Inertia |
| list-100         |  3.94 |         44.48 |  207.71 | xph     | 91.15% vs html/template; 98.10% vs Inertia |
| control-flow-100 |  4.08 |         98.05 |  208.86 | xph     | 95.84% vs html/template; 98.05% vs Inertia |
| dashboard-nested | 39.22 |        421.87 |  827.48 | xph     | 90.70% vs html/template; 95.26% vs Inertia |

### JavaScript

| Fixture          |    xph |  React | Next.js |  Astro |   Kita | Fastest | Less time than others                                               |
| ---------------- | -----: | -----: | ------: | -----: | -----: | ------- | ------------------------------------------------------------------- |
| static           |   0.18 |   1.33 |  512.39 |   5.19 |   0.31 | xph     | 86.15% vs React; 99.96% vs Next.js; 96.45% vs Astro; 41.13% vs Kita |
| escaped          |   0.52 |   1.58 |  450.49 |   6.54 |   0.57 | xph     | 67.34% vs React; 99.89% vs Next.js; 92.12% vs Astro; 9.93% vs Kita  |
| list-100         |  10.11 |  25.45 |  726.93 |  30.65 |  14.14 | xph     | 60.27% vs React; 98.61% vs Next.js; 67.01% vs Astro; 28.45% vs Kita |
| control-flow-100 |  11.05 |  25.48 |  733.87 |  30.75 |  13.49 | xph     | 56.61% vs React; 98.49% vs Next.js; 64.05% vs Astro; 18.04% vs Kita |
| dashboard-nested | 116.00 | 228.07 | 2418.22 | 215.09 | 125.70 | xph     | 49.14% vs React; 95.20% vs Next.js; 46.07% vs Astro; 7.72% vs Kita  |

Apple M4 Pro · PHP 8.6.1 · Node v26.15.1 · Rust 1.101.0 · Blade v13.49.0 · Twig v3.32.1 · MiniJinja 2.24.0 · Inertia 3.12.0 (React 19.3.1) · Next.js 16.5.3 · Astro 7.5.3 · Kita 5.0.3 · inertia-laravel-rust 0.1.2 · Go 1.27.5 · Laravel Go 0.5.0.

[Raw results](results.json)

## Memory

The most memory (resident set size) that a process held while rendering `dashboard-nested` repeatedly for 8 s; lower is better. Run with `pnpm bench:memory`.

### PHP

| Engine  | Peak MB | Compared with xph |
| ------- | ------: | ----------------: |
| xph     |    29.5 |                   |
| Blade   |    32.5 |             1.10× |
| Twig    |    31.3 |             1.06× |
| Inertia |   152.1 |             5.15× |

### Rust

| Engine    | Peak MB | Compared with xph |
| --------- | ------: | ----------------: |
| xph       |     3.8 |                   |
| MiniJinja |     4.3 |             1.13× |
| Inertia   |   126.1 |            33.32× |

### Go

| Engine        | Peak MB | Compared with xph |
| ------------- | ------: | ----------------: |
| xph           |    26.3 |                   |
| html/template |    28.3 |             1.08× |
| Inertia       |   143.5 |             5.46× |

### JavaScript

| Engine  | Peak MB | Compared with xph |
| ------- | ------: | ----------------: |
| xph     |   140.9 |                   |
| React   |   143.3 |             1.02× |
| Next.js |   348.3 |             2.47× |
| Astro   |   245.6 |             1.74× |
| Kita    |   142.2 |             1.01× |

[Raw results](memory-results.json)

Memory is that of the whole process, so it includes the language's runtime (PHP, Node.js or Go's), the engine and the benchmark itself, but not compiling templates. Each number is the median of 3 processes. Inertia's adds its Node SSR server to the process that calls it. Node.js lets garbage pile up while there is memory to spare, so small differences between JavaScript engines say little. The Rust and Go programs contain every engine, and run one.

## Methodology

Every engine and compiler is timed in its own process, after 300 ms of warming up, so that none affects another. Compilation includes xph's TypeScript checks; rendering uses warm caches and OPcache with debug instrumentation disabled.

Inertia uses the React adapter with server-side rendering, through Inertia's Node SSR server with React's production build. Its compilation is oxc's JSX transform, without type checks. Its PHP rendering is what `inertia-laravel`'s HTTP gateway does for each request: it posts the page JSON to the SSR server over localhost and renders a Blade root view around the result. It uses PHP's curl with a kept-alive connection, which costs less than Laravel's HTTP client, so the timing favors Inertia slightly.

The Rust tables are for [Laravel for Rust](https://github.com/laravel/laravel-rust):

- xph uses the Rust target, rendering typed props in a release build. Its compilation is xph's code generation with TypeScript checks; `rustc` compiles the generated modules once per build and is not included.
- MiniJinja is Laravel for Rust's default HTML view engine, configured as Laravel configures it: HTML auto-escaping with Laravel's escaper and formatter, and semi-strict undefined values. Templates are compiled once and rendered with a prepared context.
- Inertia is `inertia-laravel-rust`, the adapter Laravel for Rust uses, with server-side rendering: each render builds the page, posts it to Inertia's Node SSR server for the same React pages over localhost HTTP, and renders the default root view around the result. It has no compilation step of its own.

The Go tables are for Laravel Go:

- xph uses the Go target, rendering typed props. Its compilation is xph's code generation with TypeScript checks; the Go compiler builds the generated package once per build and is not included.
- html/template is the engine behind Laravel Go's views, rendering the same typed props; Laravel Go's template helpers are not used. Its compilation is parsing the template; escaping is analyzed once, on the first render.
- Inertia is Laravel Go's `go.laravel.com/inertia`, the default for its starter's pages, with server-side rendering turned on (`INERTIA_SSR=true`). Each render is a request through a Laravel Go application whose only middleware is Inertia's: it builds the page, posts it to Inertia's Node SSR server for the same React pages over localhost HTTP, and renders an `html/template` root view around the result. It has no compilation step of its own.

The JavaScript tables compare rendering inside Node.js, without HTTP. Each render includes encoding the HTML as UTF-8, as sending it would:

- xph uses the JavaScript target. Rendering is asynchronous, so each render includes awaiting its promise. Its compilation is xph's code generation with TypeScript checks.
- React is `renderToString` with React's production build, rendering the same pages as Inertia. Its compilation is oxc's JSX transform, without type checks.
- Next.js is a production build of an App Router app whose pages are server components that render the same React pages on every request (`force-dynamic`). Its production request handler is called inside the process, without a network. Unlike the others, it does a framework's whole work for a request: routing, and a document with a root layout, scripts and the React Server Components payload that hydration needs, which repeats the page's content. It uses the React that Next.js bundles. It has no separate compilation step to time: `next build` builds the app once and is not included.
- Astro is `renderToString` of Astro's own render API, `@astrojs/runtime/render`, which passes the HTML through a `Response`; that matters mostly for the small pages. Its compilation is Astro's compiler, without type checks. [Whole Astro sites are compared on Cloudflare Workers](CLOUDFLARE.md).
- Kita is [Kita Html](https://github.com/kitajs/html), whose JSX returns strings. It escapes text only in elements marked `safe`, so the templates mark every element with dynamic text. Its compilation is oxc's JSX transform, without type checks or Kita's check for missing `safe` attributes.

Every engine's output is checked against Blade's; for Next.js, that is the page inside its document.

[xph and Astro on Cloudflare Workers](CLOUDFLARE.md) (run with `pnpm bench:cloudflare`).

[Cold startup, project builds, component/slot rendering, and runtime lookup comparisons](PROJECT.md) (run with `pnpm bench:project`).
