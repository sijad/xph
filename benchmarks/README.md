# xph vs Blade, Twig, MiniJinja, html/template, Inertia and React

Median microseconds per operation; lower is better. Percentages show the fastest engine’s reduction in time relative to each other engine.

## Compilation

### PHP

| Fixture          |     xph | Blade |   Twig | Inertia | Fastest | Less time than others                            |
| ---------------- | ------: | ----: | -----: | ------: | ------- | ------------------------------------------------ |
| static           |  118.69 |  1.90 |  36.46 |    9.95 | Blade   | 98.40% vs xph; 94.80% vs Twig; 80.93% vs Inertia |
| escaped          |  818.36 |  2.96 |  88.37 |    9.95 | Blade   | 99.64% vs xph; 96.65% vs Twig; 70.25% vs Inertia |
| list-100         | 1217.78 |  8.49 | 197.29 |   11.06 | Blade   | 99.30% vs xph; 95.70% vs Twig; 23.28% vs Inertia |
| control-flow-100 | 1093.29 | 11.07 | 261.68 |   11.39 | Blade   | 98.99% vs xph; 95.77% vs Twig; 2.83% vs Inertia  |
| dashboard-nested | 1885.76 | 26.28 | 557.05 |   14.92 | Inertia | 99.21% vs xph; 43.21% vs Blade; 97.32% vs Twig   |

### Rust

| Fixture          |     xph | MiniJinja | Fastest   | Less time than others |
| ---------------- | ------: | --------: | --------- | --------------------- |
| static           |  592.58 |      0.28 | MiniJinja | 99.95% vs xph         |
| escaped          |  750.54 |      0.42 | MiniJinja | 99.94% vs xph         |
| list-100         | 1064.31 |      1.20 | MiniJinja | 99.89% vs xph         |
| control-flow-100 | 1111.94 |      1.82 | MiniJinja | 99.84% vs xph         |
| dashboard-nested | 2057.09 |      4.17 | MiniJinja | 99.80% vs xph         |

### Go

| Fixture          |     xph | html/template | Fastest       | Less time than others |
| ---------------- | ------: | ------------: | ------------- | --------------------- |
| static           |  560.31 |          1.00 | html/template | 99.82% vs xph         |
| escaped          |  733.90 |          1.81 | html/template | 99.75% vs xph         |
| list-100         |  987.98 |          4.30 | html/template | 99.56% vs xph         |
| control-flow-100 | 1155.39 |          8.14 | html/template | 99.30% vs xph         |
| dashboard-nested | 2044.43 |         12.21 | html/template | 99.40% vs xph         |

### JavaScript

| Fixture          |     xph | React | Fastest | Less time than others |
| ---------------- | ------: | ----: | ------- | --------------------- |
| static           |   59.37 |  9.95 | React   | 83.25% vs xph         |
| escaped          |  715.48 |  9.95 | React   | 98.61% vs xph         |
| list-100         |  899.40 | 11.06 | React   | 98.77% vs xph         |
| control-flow-100 |  968.31 | 11.39 | React   | 98.82% vs xph         |
| dashboard-nested | 1626.59 | 14.92 | React   | 99.08% vs xph         |

## Rendering

### PHP

| Fixture          |    xph |  Blade |   Twig | Inertia | Fastest | Less time than others                              |
| ---------------- | -----: | -----: | -----: | ------: | ------- | -------------------------------------------------- |
| static           |   0.16 |   1.54 |   0.78 |   88.72 | xph     | 89.31% vs Blade; 78.98% vs Twig; 99.81% vs Inertia |
| escaped          |   0.56 |   2.13 |   1.43 |   83.01 | xph     | 73.84% vs Blade; 61.05% vs Twig; 99.33% vs Inertia |
| list-100         |  17.53 |  50.12 |  50.68 |  182.65 | xph     | 65.01% vs Blade; 65.40% vs Twig; 90.40% vs Inertia |
| control-flow-100 |  23.44 |  51.25 |  56.34 |  181.73 | xph     | 54.27% vs Blade; 58.40% vs Twig; 87.10% vs Inertia |
| dashboard-nested | 172.06 | 390.24 | 371.45 |  781.84 | xph     | 55.91% vs Blade; 53.68% vs Twig; 77.99% vs Inertia |

### Rust

| Fixture          |   xph | MiniJinja | Inertia | Fastest | Less time than others                  |
| ---------------- | ----: | --------: | ------: | ------- | -------------------------------------- |
| static           |  0.02 |      0.19 |   92.96 | xph     | 89.41% vs MiniJinja; 99.98% vs Inertia |
| escaped          |  0.21 |      0.42 |   82.28 | xph     | 51.46% vs MiniJinja; 99.75% vs Inertia |
| list-100         |  2.84 |     18.74 |  181.87 | xph     | 84.85% vs MiniJinja; 98.44% vs Inertia |
| control-flow-100 |  3.05 |     23.40 |  188.40 | xph     | 86.97% vs MiniJinja; 98.38% vs Inertia |
| dashboard-nested | 33.54 |    152.12 |  739.31 | xph     | 77.96% vs MiniJinja; 95.46% vs Inertia |

### Go

| Fixture          |   xph | html/template | Inertia | Fastest | Less time than others                      |
| ---------------- | ----: | ------------: | ------: | ------- | ------------------------------------------ |
| static           |  0.04 |          0.05 |   95.77 | xph     | 21.37% vs html/template; 99.96% vs Inertia |
| escaped          |  0.26 |          0.79 |   89.49 | xph     | 66.85% vs html/template; 99.71% vs Inertia |
| list-100         |  4.44 |         48.25 |  222.35 | xph     | 90.79% vs html/template; 98.00% vs Inertia |
| control-flow-100 |  4.61 |        109.18 |  234.11 | xph     | 95.78% vs html/template; 98.03% vs Inertia |
| dashboard-nested | 42.62 |        452.56 | 1005.10 | xph     | 90.58% vs html/template; 95.76% vs Inertia |

### JavaScript

| Fixture          |    xph |  React | Fastest | Less time than others |
| ---------------- | -----: | -----: | ------- | --------------------- |
| static           |   0.33 |   2.16 | xph     | 84.89% vs React       |
| escaped          |   0.55 |   1.71 | xph     | 67.92% vs React       |
| list-100         |  10.78 |  22.50 | xph     | 52.08% vs React       |
| control-flow-100 |  10.88 |  22.13 | xph     | 50.85% vs React       |
| dashboard-nested | 122.12 | 197.45 | xph     | 38.15% vs React       |

Apple M4 Pro · PHP 8.6.0 · Node v22.23.1 · Rust 1.100.1 · Blade v13.38.0 · Twig v3.30.0 · MiniJinja 2.24.0 · Inertia 3.11.0 (React 19.3.1) · inertia-laravel-rust 0.1.1 · Go 1.27.5 · Laravel Go 0.4.0.

[Raw results](results.json)

Compilation includes xph's TypeScript checks; rendering uses warm caches and OPcache with debug instrumentation disabled.

Inertia uses the React adapter with server-side rendering, through Inertia's Node SSR server with React's production build. Its compilation is oxc's JSX transform, without type checks. Its PHP rendering is what `inertia-laravel`'s HTTP gateway does for each request: it posts the page JSON to the SSR server over localhost and renders a Blade root view around the result. It uses PHP's curl with a kept-alive connection, which costs less than Laravel's HTTP client, so the timing favors Inertia slightly.

The Rust tables are for [Laravel for Rust](https://github.com/laravel/laravel-rust):

- xph uses the Rust target, rendering typed props in a release build. Its compilation is xph's code generation with TypeScript checks; `rustc` compiles the generated modules once per build and is not included.
- MiniJinja is Laravel for Rust's default HTML view engine, configured as Laravel configures it: HTML auto-escaping with Laravel's escaper and formatter, and semi-strict undefined values. Templates are compiled once and rendered with a prepared context.
- Inertia is `inertia-laravel-rust`, the adapter Laravel for Rust uses, with server-side rendering: each render builds the page, posts it to Inertia's Node SSR server for the same React pages over localhost HTTP, and renders the default root view around the result. It has no compilation step of its own.

The Go tables are for Laravel Go:

- xph uses the Go target, rendering typed props. Its compilation is xph's code generation with TypeScript checks; the Go compiler builds the generated package once per build and is not included.
- html/template is the engine behind Laravel Go's views, rendering the same typed props; Laravel Go's template helpers are not used. Its compilation is parsing the template; escaping is analyzed once, on the first render.
- Inertia is Laravel Go's `go.laravel.com/inertia`, the default for its starter's pages, with server-side rendering turned on (`INERTIA_SSR=true`). Each render is a request through a Laravel Go application whose only middleware is Inertia's: it builds the page, posts it to Inertia's Node SSR server for the same React pages over localhost HTTP, and renders an `html/template` root view around the result. It has no compilation step of its own.

The JavaScript tables compare code that runs in one Node.js process, without HTTP:

- xph uses the JavaScript target. Rendering is asynchronous, so each render includes awaiting its promise. Its compilation is xph's code generation with TypeScript checks.
- React is `renderToString` with React's production build, rendering the same pages as Inertia. Its compilation is oxc's JSX transform, without type checks.

Every engine's output is checked against Blade's before timing.

[xph and Astro on Cloudflare Workers](CLOUDFLARE.md) (run with `pnpm bench:cloudflare`).

[Cold startup, project builds, component/slot rendering, and runtime lookup comparisons](PROJECT.md) (run with `pnpm bench:project`).
