# xph vs Blade, Twig, MiniJinja, html/template, Inertia, React, Astro and Kita

Median microseconds per operation; lower is better. Percentages show the fastest engine’s reduction in time relative to each other engine.

## Compilation

### PHP

| Fixture          |     xph | Blade |   Twig | Inertia | Fastest | Less time than others                            |
| ---------------- | ------: | ----: | -----: | ------: | ------- | ------------------------------------------------ |
| static           |   13.61 |  1.72 |  36.07 |   13.35 | Blade   | 87.38% vs xph; 95.24% vs Twig; 87.14% vs Inertia |
| escaped          |  986.49 |  2.63 |  84.25 |   12.95 | Blade   | 99.73% vs xph; 96.88% vs Twig; 79.72% vs Inertia |
| list-100         | 1203.06 |  8.38 | 187.59 |   18.66 | Blade   | 99.30% vs xph; 95.53% vs Twig; 55.11% vs Inertia |
| control-flow-100 | 1199.27 | 10.48 | 249.51 |   12.87 | Blade   | 99.13% vs xph; 95.80% vs Twig; 18.59% vs Inertia |
| dashboard-nested | 1665.12 | 25.60 | 545.36 |   17.00 | Inertia | 98.98% vs xph; 33.59% vs Blade; 96.88% vs Twig   |

### Rust

| Fixture          |     xph | MiniJinja | Fastest   | Less time than others |
| ---------------- | ------: | --------: | --------- | --------------------- |
| static           |   15.20 |      0.20 | MiniJinja | 98.66% vs xph         |
| escaped          | 1204.77 |      0.36 | MiniJinja | 99.97% vs xph         |
| list-100         | 1500.23 |      1.05 | MiniJinja | 99.93% vs xph         |
| control-flow-100 | 1544.90 |      1.62 | MiniJinja | 99.90% vs xph         |
| dashboard-nested | 2334.32 |      3.82 | MiniJinja | 99.84% vs xph         |

### Go

| Fixture          |     xph | html/template | Fastest       | Less time than others |
| ---------------- | ------: | ------------: | ------------- | --------------------- |
| static           |   15.45 |          0.79 | html/template | 94.88% vs xph         |
| escaped          | 1412.02 |          1.48 | html/template | 99.90% vs xph         |
| list-100         | 1667.98 |          3.07 | html/template | 99.82% vs xph         |
| control-flow-100 | 1664.99 |          4.71 | html/template | 99.72% vs xph         |
| dashboard-nested | 2642.30 |          9.60 | html/template | 99.64% vs xph         |

### JavaScript

| Fixture          |     xph | React | Astro |  Kita | Fastest | Less time than others                           |
| ---------------- | ------: | ----: | ----: | ----: | ------- | ----------------------------------------------- |
| static           |   13.88 | 13.35 | 10.77 | 10.93 | Astro   | 22.40% vs xph; 19.34% vs React; 1.47% vs Kita   |
| escaped          | 1175.90 | 12.95 | 11.23 | 11.10 | Kita    | 99.06% vs xph; 14.31% vs React; 1.17% vs Astro  |
| list-100         | 1431.85 | 18.66 | 13.84 | 11.82 | Kita    | 99.17% vs xph; 36.66% vs React; 14.56% vs Astro |
| control-flow-100 | 1293.66 | 12.87 | 14.84 | 12.75 | Kita    | 99.01% vs xph; 0.95% vs React; 14.10% vs Astro  |
| dashboard-nested | 1993.24 | 17.00 | 21.49 | 16.79 | Kita    | 99.16% vs xph; 1.23% vs React; 21.84% vs Astro  |

## Rendering

### PHP

| Fixture          |    xph |  Blade |   Twig | Inertia | Fastest | Less time than others                              |
| ---------------- | -----: | -----: | -----: | ------: | ------- | -------------------------------------------------- |
| static           |   0.15 |   1.44 |   0.76 |   87.84 | xph     | 89.54% vs Blade; 80.06% vs Twig; 99.83% vs Inertia |
| escaped          |   0.51 |   2.00 |   1.38 |   81.96 | xph     | 74.45% vs Blade; 63.02% vs Twig; 99.38% vs Inertia |
| list-100         |  16.73 |  48.78 |  48.91 |  169.60 | xph     | 65.71% vs Blade; 65.80% vs Twig; 90.14% vs Inertia |
| control-flow-100 |  22.62 |  49.51 |  55.14 |  164.60 | xph     | 54.31% vs Blade; 58.98% vs Twig; 86.26% vs Inertia |
| dashboard-nested | 173.05 | 388.49 | 373.43 |  744.41 | xph     | 55.46% vs Blade; 53.66% vs Twig; 76.75% vs Inertia |

### Rust

| Fixture          |   xph | MiniJinja | Inertia | Fastest | Less time than others                  |
| ---------------- | ----: | --------: | ------: | ------- | -------------------------------------- |
| static           |  0.01 |      0.14 |   87.65 | xph     | 91.81% vs MiniJinja; 99.99% vs Inertia |
| escaped          |  0.18 |      0.41 |   80.90 | xph     | 54.59% vs MiniJinja; 99.77% vs Inertia |
| list-100         |  2.87 |     18.67 |  177.17 | xph     | 84.65% vs MiniJinja; 98.38% vs Inertia |
| control-flow-100 |  2.92 |     23.00 |  175.69 | xph     | 87.32% vs MiniJinja; 98.34% vs Inertia |
| dashboard-nested | 32.79 |    151.84 |  729.39 | xph     | 78.41% vs MiniJinja; 95.50% vs Inertia |

### Go

| Fixture          |   xph | html/template | Inertia | Fastest | Less time than others                      |
| ---------------- | ----: | ------------: | ------: | ------- | ------------------------------------------ |
| static           |  0.03 |          0.04 |   95.40 | xph     | 27.99% vs html/template; 99.97% vs Inertia |
| escaped          |  0.13 |          0.86 |   92.93 | xph     | 84.72% vs html/template; 99.86% vs Inertia |
| list-100         |  4.18 |         48.38 |  219.16 | xph     | 91.35% vs html/template; 98.09% vs Inertia |
| control-flow-100 |  4.14 |        102.59 |  215.96 | xph     | 95.96% vs html/template; 98.08% vs Inertia |
| dashboard-nested | 40.44 |        433.88 |  910.56 | xph     | 90.68% vs html/template; 95.56% vs Inertia |

### JavaScript

| Fixture          |    xph |  React |  Astro |   Kita | Fastest | Less time than others                            |
| ---------------- | -----: | -----: | -----: | -----: | ------- | ------------------------------------------------ |
| static           |   0.20 |   1.62 |   8.00 |   0.34 | xph     | 87.89% vs React; 97.55% vs Astro; 43.05% vs Kita |
| escaped          |   0.50 |   1.97 |   8.53 |   0.59 | xph     | 74.52% vs React; 94.11% vs Astro; 14.23% vs Kita |
| list-100         |  10.33 |  25.84 |  34.24 |  16.46 | xph     | 60.04% vs React; 69.84% vs Astro; 37.24% vs Kita |
| control-flow-100 |  10.91 |  26.76 |  32.52 |  15.73 | xph     | 59.24% vs React; 66.46% vs Astro; 30.65% vs Kita |
| dashboard-nested | 106.35 | 215.61 | 200.09 | 124.22 | xph     | 50.67% vs React; 46.85% vs Astro; 14.39% vs Kita |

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
