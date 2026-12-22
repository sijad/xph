# xph vs Blade, Twig, MiniJinja, html/template, Inertia, React, Astro and Kita

Median microseconds per operation; lower is better. Percentages show the fastest engine’s reduction in time relative to each other engine.

## Compilation

### PHP

| Fixture          |     xph | Blade |   Twig | Inertia | Fastest | Less time than others                            |
| ---------------- | ------: | ----: | -----: | ------: | ------- | ------------------------------------------------ |
| static           |   14.22 |  1.71 |  34.43 |   11.02 | Blade   | 87.96% vs xph; 95.03% vs Twig; 84.46% vs Inertia |
| escaped          | 1129.35 |  2.68 |  82.34 |   11.33 | Blade   | 99.76% vs xph; 96.74% vs Twig; 76.34% vs Inertia |
| list-100         | 1271.46 |  8.46 | 186.36 |   12.22 | Blade   | 99.33% vs xph; 95.46% vs Twig; 30.74% vs Inertia |
| control-flow-100 | 1354.02 | 10.80 | 249.05 |   13.67 | Blade   | 99.20% vs xph; 95.66% vs Twig; 20.99% vs Inertia |
| dashboard-nested | 1966.61 | 25.66 | 557.89 |   17.59 | Inertia | 99.11% vs xph; 31.45% vs Blade; 96.85% vs Twig   |

### Rust

| Fixture          |     xph | MiniJinja | Fastest   | Less time than others |
| ---------------- | ------: | --------: | --------- | --------------------- |
| static           |   15.27 |      0.20 | MiniJinja | 98.71% vs xph         |
| escaped          | 1200.89 |      0.36 | MiniJinja | 99.97% vs xph         |
| list-100         | 1661.52 |      1.05 | MiniJinja | 99.94% vs xph         |
| control-flow-100 | 1880.24 |      1.63 | MiniJinja | 99.91% vs xph         |
| dashboard-nested | 2439.74 |      3.85 | MiniJinja | 99.84% vs xph         |

### Go

| Fixture          |     xph | html/template | Fastest       | Less time than others |
| ---------------- | ------: | ------------: | ------------- | --------------------- |
| static           |   15.59 |          0.73 | html/template | 95.29% vs xph         |
| escaped          | 1185.29 |          1.37 | html/template | 99.88% vs xph         |
| list-100         | 1517.38 |          2.79 | html/template | 99.82% vs xph         |
| control-flow-100 | 1928.19 |          5.58 | html/template | 99.71% vs xph         |
| dashboard-nested | 2511.93 |         10.18 | html/template | 99.59% vs xph         |

### JavaScript

| Fixture          |     xph | React | Astro |  Kita | Fastest | Less time than others                          |
| ---------------- | ------: | ----: | ----: | ----: | ------- | ---------------------------------------------- |
| static           |   12.88 | 11.02 | 10.34 | 11.91 | Astro   | 19.72% vs xph; 6.15% vs React; 13.19% vs Kita  |
| escaped          |  990.50 | 11.33 | 11.33 | 11.57 | React   | 98.86% vs xph; 0.01% vs Astro; 2.09% vs Kita   |
| list-100         | 1173.54 | 12.22 | 13.05 | 12.56 | React   | 98.96% vs xph; 6.38% vs Astro; 2.73% vs Kita   |
| control-flow-100 | 1279.72 | 13.67 | 15.40 | 13.29 | Kita    | 98.96% vs xph; 2.80% vs React; 13.70% vs Astro |
| dashboard-nested | 1596.40 | 17.59 | 21.19 | 17.26 | Kita    | 98.92% vs xph; 1.88% vs React; 18.55% vs Astro |

## Rendering

### PHP

| Fixture          |    xph |  Blade |   Twig | Inertia | Fastest | Less time than others                              |
| ---------------- | -----: | -----: | -----: | ------: | ------- | -------------------------------------------------- |
| static           |   0.15 |   1.37 |   0.74 |   87.11 | xph     | 89.06% vs Blade; 79.86% vs Twig; 99.83% vs Inertia |
| escaped          |   0.59 |   1.97 |   1.34 |   84.83 | xph     | 69.81% vs Blade; 55.74% vs Twig; 99.30% vs Inertia |
| list-100         |  17.98 |  49.88 |  48.97 |  169.57 | xph     | 63.96% vs Blade; 63.29% vs Twig; 89.40% vs Inertia |
| control-flow-100 |  24.08 |  49.90 |  54.29 |  167.14 | xph     | 51.75% vs Blade; 55.65% vs Twig; 85.60% vs Inertia |
| dashboard-nested | 175.20 | 392.99 | 382.94 |  789.00 | xph     | 55.42% vs Blade; 54.25% vs Twig; 77.79% vs Inertia |

### Rust

| Fixture          |   xph | MiniJinja | Inertia | Fastest | Less time than others                  |
| ---------------- | ----: | --------: | ------: | ------- | -------------------------------------- |
| static           |  0.01 |      0.14 |   87.25 | xph     | 91.66% vs MiniJinja; 99.99% vs Inertia |
| escaped          |  0.19 |      0.36 |   84.45 | xph     | 47.66% vs MiniJinja; 99.78% vs Inertia |
| list-100         |  2.75 |     18.21 |  185.75 | xph     | 84.88% vs MiniJinja; 98.52% vs Inertia |
| control-flow-100 |  2.72 |     23.23 |  180.00 | xph     | 88.28% vs MiniJinja; 98.49% vs Inertia |
| dashboard-nested | 33.14 |    151.43 |  736.37 | xph     | 78.12% vs MiniJinja; 95.50% vs Inertia |

### Go

| Fixture          |   xph | html/template | Inertia | Fastest       | Less time than others                      |
| ---------------- | ----: | ------------: | ------: | ------------- | ------------------------------------------ |
| static           |  0.07 |          0.04 |   92.16 | html/template | 46.90% vs xph; 99.96% vs Inertia           |
| escaped          |  0.12 |          0.88 |   88.83 | xph           | 86.45% vs html/template; 99.87% vs Inertia |
| list-100         |  4.07 |         44.51 |  216.46 | xph           | 90.86% vs html/template; 98.12% vs Inertia |
| control-flow-100 |  4.18 |         99.04 |  221.96 | xph           | 95.78% vs html/template; 98.12% vs Inertia |
| dashboard-nested | 39.40 |        421.86 |  942.63 | xph           | 90.66% vs html/template; 95.82% vs Inertia |

### JavaScript

| Fixture          |    xph |  React |  Astro |   Kita | Fastest | Less time than others                            |
| ---------------- | -----: | -----: | -----: | -----: | ------- | ------------------------------------------------ |
| static           |   0.32 |   1.61 |   8.11 |   0.35 | xph     | 79.89% vs React; 96.00% vs Astro; 8.44% vs Kita  |
| escaped          |   0.66 |   1.71 |   8.28 |   0.61 | Kita    | 8.46% vs xph; 64.58% vs React; 92.68% vs Astro   |
| list-100         |  10.39 |  25.63 |  32.22 |  15.60 | xph     | 59.44% vs React; 67.74% vs Astro; 33.36% vs Kita |
| control-flow-100 |  10.67 |  25.23 |  31.86 |  15.47 | xph     | 57.71% vs React; 66.51% vs Astro; 31.04% vs Kita |
| dashboard-nested | 105.17 | 222.43 | 194.35 | 124.90 | xph     | 52.72% vs React; 45.89% vs Astro; 15.80% vs Kita |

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
