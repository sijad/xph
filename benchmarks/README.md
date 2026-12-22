# xph vs Blade, Twig, MiniJinja, html/template, Inertia, React and Astro

Median microseconds per operation; lower is better. Percentages show the fastest engine’s reduction in time relative to each other engine.

## Compilation

### PHP

| Fixture          |     xph | Blade |   Twig | Inertia | Fastest | Less time than others                            |
| ---------------- | ------: | ----: | -----: | ------: | ------- | ------------------------------------------------ |
| static           |   14.27 |  1.65 |  34.33 |   10.55 | Blade   | 88.41% vs xph; 95.18% vs Twig; 84.31% vs Inertia |
| escaped          | 1001.81 |  2.57 |  84.20 |   10.99 | Blade   | 99.74% vs xph; 96.95% vs Twig; 76.60% vs Inertia |
| list-100         | 1208.41 |  7.93 | 188.64 |   11.78 | Blade   | 99.34% vs xph; 95.79% vs Twig; 32.64% vs Inertia |
| control-flow-100 | 1245.18 | 10.43 | 249.79 |   12.90 | Blade   | 99.16% vs xph; 95.82% vs Twig; 19.18% vs Inertia |
| dashboard-nested | 1634.78 | 26.43 | 548.70 |   17.13 | Inertia | 98.95% vs xph; 35.18% vs Blade; 96.88% vs Twig   |

### Rust

| Fixture          |     xph | MiniJinja | Fastest   | Less time than others |
| ---------------- | ------: | --------: | --------- | --------------------- |
| static           |   14.65 |      0.19 | MiniJinja | 98.68% vs xph         |
| escaped          | 1168.31 |      0.36 | MiniJinja | 99.97% vs xph         |
| list-100         | 1764.22 |      1.00 | MiniJinja | 99.94% vs xph         |
| control-flow-100 | 1569.09 |      1.63 | MiniJinja | 99.90% vs xph         |
| dashboard-nested | 2342.97 |      4.10 | MiniJinja | 99.83% vs xph         |

### Go

| Fixture          |     xph | html/template | Fastest       | Less time than others |
| ---------------- | ------: | ------------: | ------------- | --------------------- |
| static           |   16.84 |          0.77 | html/template | 95.44% vs xph         |
| escaped          | 1258.42 |          1.38 | html/template | 99.89% vs xph         |
| list-100         | 1562.49 |          2.86 | html/template | 99.82% vs xph         |
| control-flow-100 | 1626.34 |          4.11 | html/template | 99.75% vs xph         |
| dashboard-nested | 2392.06 |          8.58 | html/template | 99.64% vs xph         |

### JavaScript

| Fixture          |     xph | React | Astro | Fastest | Less time than others          |
| ---------------- | ------: | ----: | ----: | ------- | ------------------------------ |
| static           |   12.46 | 10.55 | 10.59 | React   | 15.32% vs xph; 0.42% vs Astro  |
| escaped          | 1151.19 | 10.99 | 11.05 | React   | 99.05% vs xph; 0.61% vs Astro  |
| list-100         | 1163.99 | 11.78 | 13.38 | React   | 98.99% vs xph; 11.98% vs Astro |
| control-flow-100 | 1192.37 | 12.90 | 14.52 | React   | 98.92% vs xph; 11.16% vs Astro |
| dashboard-nested | 1557.52 | 17.13 | 22.51 | React   | 98.90% vs xph; 23.88% vs Astro |

## Rendering

### PHP

| Fixture          |    xph |  Blade |   Twig | Inertia | Fastest | Less time than others                              |
| ---------------- | -----: | -----: | -----: | ------: | ------- | -------------------------------------------------- |
| static           |   0.15 |   1.39 |   0.74 |   88.66 | xph     | 89.27% vs Blade; 79.99% vs Twig; 99.83% vs Inertia |
| escaped          |   0.52 |   1.94 |   1.37 |   77.96 | xph     | 73.16% vs Blade; 61.95% vs Twig; 99.33% vs Inertia |
| list-100         |  17.52 |  48.50 |  49.10 |  172.84 | xph     | 63.88% vs Blade; 64.32% vs Twig; 89.86% vs Inertia |
| control-flow-100 |  22.97 |  48.90 |  54.85 |  167.14 | xph     | 53.03% vs Blade; 58.12% vs Twig; 86.26% vs Inertia |
| dashboard-nested | 169.17 | 395.48 | 373.06 |  762.35 | xph     | 57.22% vs Blade; 54.65% vs Twig; 77.81% vs Inertia |

### Rust

| Fixture          |   xph | MiniJinja | Inertia | Fastest | Less time than others                  |
| ---------------- | ----: | --------: | ------: | ------- | -------------------------------------- |
| static           |  0.01 |      0.14 |   86.19 | xph     | 91.93% vs MiniJinja; 99.99% vs Inertia |
| escaped          |  0.18 |      0.37 |   81.42 | xph     | 50.85% vs MiniJinja; 99.78% vs Inertia |
| list-100         |  2.84 |     18.35 |  181.86 | xph     | 84.55% vs MiniJinja; 98.44% vs Inertia |
| control-flow-100 |  2.77 |     23.13 |  177.99 | xph     | 88.04% vs MiniJinja; 98.45% vs Inertia |
| dashboard-nested | 33.66 |    156.92 |  729.20 | xph     | 78.55% vs MiniJinja; 95.38% vs Inertia |

### Go

| Fixture          |   xph | html/template | Inertia | Fastest | Less time than others                      |
| ---------------- | ----: | ------------: | ------: | ------- | ------------------------------------------ |
| static           |  0.03 |          0.04 |  102.91 | xph     | 19.68% vs html/template; 99.97% vs Inertia |
| escaped          |  0.12 |          0.73 |   96.54 | xph     | 83.34% vs html/template; 99.87% vs Inertia |
| list-100         |  4.05 |         45.05 |  227.53 | xph     | 91.02% vs html/template; 98.22% vs Inertia |
| control-flow-100 |  4.18 |         98.68 |  222.84 | xph     | 95.76% vs html/template; 98.12% vs Inertia |
| dashboard-nested | 39.26 |        425.05 |  935.95 | xph     | 90.76% vs html/template; 95.80% vs Inertia |

### JavaScript

| Fixture          |    xph |  React |  Astro | Fastest | Less time than others            |
| ---------------- | -----: | -----: | -----: | ------- | -------------------------------- |
| static           |   0.21 |   1.41 |   7.83 | xph     | 85.11% vs React; 97.31% vs Astro |
| escaped          |   0.47 |   1.52 |   8.81 | xph     | 69.23% vs React; 94.69% vs Astro |
| list-100         |  10.87 |  23.01 |  31.91 | xph     | 52.74% vs React; 65.93% vs Astro |
| control-flow-100 |  10.67 |  22.71 |  32.78 | xph     | 53.02% vs React; 67.46% vs Astro |
| dashboard-nested | 120.24 | 198.27 | 192.21 | xph     | 39.36% vs React; 37.44% vs Astro |

Apple M4 Pro · PHP 8.6.0 · Node v22.23.1 · Rust 1.100.1 · Blade v13.38.0 · Twig v3.30.0 · MiniJinja 2.24.0 · Inertia 3.11.0 (React 19.3.1) · Astro 7.5.3 · inertia-laravel-rust 0.1.1 · Go 1.27.5 · Laravel Go 0.4.0.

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

The JavaScript tables compare rendering inside Node.js, without HTTP:

- xph uses the JavaScript target. Rendering is asynchronous, so each render includes awaiting its promise. Its compilation is xph's code generation with TypeScript checks.
- React is `renderToString` with React's production build, rendering the same pages as Inertia. Its compilation is oxc's JSX transform, without type checks.
- Astro is `renderToString` of Astro's own render API, `@astrojs/runtime/render`, which passes the HTML through a `Response`; that matters mostly for the small pages. Its compilation is Astro's compiler, without type checks. [Whole Astro sites are compared on Cloudflare Workers](CLOUDFLARE.md).

Every engine's output is checked against Blade's before timing.

[xph and Astro on Cloudflare Workers](CLOUDFLARE.md) (run with `pnpm bench:cloudflare`).

[Cold startup, project builds, component/slot rendering, and runtime lookup comparisons](PROJECT.md) (run with `pnpm bench:project`).
