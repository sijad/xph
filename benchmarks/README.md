# xph vs Blade, Twig, MiniJinja, html/template, Inertia, React, Astro and Kita

Median microseconds per operation; lower is better. Percentages show the fastest engine’s reduction in time relative to each other engine.

## Compilation

### PHP

| Fixture          |     xph | Blade |   Twig | Inertia | Fastest | Less time than others                            |
| ---------------- | ------: | ----: | -----: | ------: | ------- | ------------------------------------------------ |
| static           |   13.89 |  1.63 |  34.56 |   18.36 | Blade   | 88.24% vs xph; 95.27% vs Twig; 91.10% vs Inertia |
| escaped          | 1012.58 |  2.69 |  84.61 |   10.39 | Blade   | 99.73% vs xph; 96.82% vs Twig; 74.06% vs Inertia |
| list-100         | 1213.36 |  8.32 | 186.09 |   11.37 | Blade   | 99.31% vs xph; 95.53% vs Twig; 26.84% vs Inertia |
| control-flow-100 | 1250.73 | 10.73 | 247.55 |   12.48 | Blade   | 99.14% vs xph; 95.67% vs Twig; 14.00% vs Inertia |
| dashboard-nested | 2267.21 | 25.96 | 544.87 |   17.54 | Inertia | 99.23% vs xph; 32.43% vs Blade; 96.78% vs Twig   |

### Rust

| Fixture          |     xph | MiniJinja | Fastest   | Less time than others |
| ---------------- | ------: | --------: | --------- | --------------------- |
| static           |   16.71 |      0.22 | MiniJinja | 98.68% vs xph         |
| escaped          | 1404.73 |      0.36 | MiniJinja | 99.97% vs xph         |
| list-100         | 1999.04 |      1.06 | MiniJinja | 99.95% vs xph         |
| control-flow-100 | 1806.99 |      1.68 | MiniJinja | 99.91% vs xph         |
| dashboard-nested | 2854.69 |      3.93 | MiniJinja | 99.86% vs xph         |

### Go

| Fixture          |     xph | html/template | Fastest       | Less time than others |
| ---------------- | ------: | ------------: | ------------- | --------------------- |
| static           |   16.30 |          0.75 | html/template | 95.40% vs xph         |
| escaped          | 1367.12 |          1.37 | html/template | 99.90% vs xph         |
| list-100         | 1742.29 |          3.12 | html/template | 99.82% vs xph         |
| control-flow-100 | 1688.15 |          4.50 | html/template | 99.73% vs xph         |
| dashboard-nested | 2492.20 |          8.56 | html/template | 99.66% vs xph         |

### JavaScript

| Fixture          |     xph | React | Astro |  Kita | Fastest | Less time than others                          |
| ---------------- | ------: | ----: | ----: | ----: | ------- | ---------------------------------------------- |
| static           |   12.59 | 18.36 | 10.31 | 11.25 | Astro   | 18.16% vs xph; 43.88% vs React; 8.38% vs Kita  |
| escaped          | 1159.14 | 10.39 | 11.39 | 11.63 | React   | 99.10% vs xph; 8.79% vs Astro; 10.73% vs Kita  |
| list-100         | 1213.79 | 11.37 | 13.00 | 11.85 | React   | 99.06% vs xph; 12.54% vs Astro; 4.04% vs Kita  |
| control-flow-100 | 1276.79 | 12.48 | 14.53 | 12.91 | React   | 99.02% vs xph; 14.14% vs Astro; 3.36% vs Kita  |
| dashboard-nested | 1667.83 | 17.54 | 22.42 | 16.14 | Kita    | 99.03% vs xph; 7.97% vs React; 27.98% vs Astro |

## Rendering

### PHP

| Fixture          |    xph |  Blade |   Twig | Inertia | Fastest | Less time than others                              |
| ---------------- | -----: | -----: | -----: | ------: | ------- | -------------------------------------------------- |
| static           |   0.15 |   1.37 |   0.76 |   90.17 | xph     | 88.70% vs Blade; 79.66% vs Twig; 99.83% vs Inertia |
| escaped          |   0.52 |   2.00 |   1.34 |   78.98 | xph     | 73.77% vs Blade; 60.89% vs Twig; 99.34% vs Inertia |
| list-100         |  17.24 |  48.80 |  48.80 |  177.08 | xph     | 64.67% vs Blade; 64.67% vs Twig; 90.26% vs Inertia |
| control-flow-100 |  23.99 |  49.33 |  54.53 |  160.15 | xph     | 51.36% vs Blade; 56.00% vs Twig; 85.02% vs Inertia |
| dashboard-nested | 179.36 | 384.35 | 369.75 |  782.40 | xph     | 53.33% vs Blade; 51.49% vs Twig; 77.08% vs Inertia |

### Rust

| Fixture          |   xph | MiniJinja | Inertia | Fastest | Less time than others                  |
| ---------------- | ----: | --------: | ------: | ------- | -------------------------------------- |
| static           |  0.01 |      0.14 |   85.79 | xph     | 91.85% vs MiniJinja; 99.99% vs Inertia |
| escaped          |  0.18 |      0.39 |   84.29 | xph     | 53.19% vs MiniJinja; 99.78% vs Inertia |
| list-100         |  2.94 |     19.16 |  180.43 | xph     | 84.65% vs MiniJinja; 98.37% vs Inertia |
| control-flow-100 |  2.82 |     22.92 |  176.65 | xph     | 87.71% vs MiniJinja; 98.41% vs Inertia |
| dashboard-nested | 33.25 |    153.48 |  801.42 | xph     | 78.34% vs MiniJinja; 95.85% vs Inertia |

### Go

| Fixture          |   xph | html/template | Inertia | Fastest | Less time than others                      |
| ---------------- | ----: | ------------: | ------: | ------- | ------------------------------------------ |
| static           |  0.03 |          0.04 |   95.37 | xph     | 15.61% vs html/template; 99.97% vs Inertia |
| escaped          |  0.13 |          0.77 |   92.65 | xph     | 82.98% vs html/template; 99.86% vs Inertia |
| list-100         |  4.31 |         46.71 |  224.02 | xph     | 90.76% vs html/template; 98.07% vs Inertia |
| control-flow-100 |  4.14 |        104.67 |  220.97 | xph     | 96.04% vs html/template; 98.13% vs Inertia |
| dashboard-nested | 40.12 |        433.11 |  974.20 | xph     | 90.74% vs html/template; 95.88% vs Inertia |

### JavaScript

| Fixture          |    xph |  React |  Astro |   Kita | Fastest | Less time than others                            |
| ---------------- | -----: | -----: | -----: | -----: | ------- | ------------------------------------------------ |
| static           |   0.32 |   1.57 |   8.39 |   0.35 | xph     | 79.39% vs React; 96.14% vs Astro; 8.05% vs Kita  |
| escaped          |   0.62 |   1.74 |   8.65 |   0.61 | Kita    | 1.25% vs xph; 64.85% vs React; 92.95% vs Astro   |
| list-100         |  11.22 |  26.30 |  33.47 |  15.83 | xph     | 57.33% vs React; 66.47% vs Astro; 29.12% vs Kita |
| control-flow-100 |  11.30 |  25.68 |  34.46 |  16.02 | xph     | 55.99% vs React; 67.19% vs Astro; 29.43% vs Kita |
| dashboard-nested | 111.35 | 220.08 | 200.64 | 131.36 | xph     | 49.41% vs React; 44.51% vs Astro; 15.23% vs Kita |

Apple M4 Pro · PHP 8.6.0 · Node v22.23.1 · Rust 1.100.1 · Blade v13.38.0 · Twig v3.30.0 · MiniJinja 2.24.0 · Inertia 3.12.0 (React 19.3.1) · Astro 7.5.3 · Kita 5.0.1 · inertia-laravel-rust 0.1.1 · Go 1.27.5 · Laravel Go 0.4.0.

[Raw results](results.json)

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
- Astro is `renderToString` of Astro's own render API, `@astrojs/runtime/render`, which passes the HTML through a `Response`; that matters mostly for the small pages. Its compilation is Astro's compiler, without type checks. [Whole Astro sites are compared on Cloudflare Workers](CLOUDFLARE.md).
- Kita is [Kita Html](https://github.com/kitajs/html), whose JSX returns strings. It escapes text only in elements marked `safe`, so the templates mark every element with dynamic text. Its compilation is oxc's JSX transform, without type checks or Kita's check for missing `safe` attributes.

Every engine's output is checked against Blade's before timing.

[xph and Astro on Cloudflare Workers](CLOUDFLARE.md) (run with `pnpm bench:cloudflare`).

[Cold startup, project builds, component/slot rendering, and runtime lookup comparisons](PROJECT.md) (run with `pnpm bench:project`).
