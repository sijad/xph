# xph vs Blade, Twig, MiniJinja, html/template, Inertia, React and Astro

Median microseconds per operation; lower is better. Percentages show the fastest engine’s reduction in time relative to each other engine.

## Compilation

### PHP

| Fixture          |     xph | Blade |   Twig | Inertia | Fastest | Less time than others                            |
| ---------------- | ------: | ----: | -----: | ------: | ------- | ------------------------------------------------ |
| static           |   55.42 |  1.86 |  35.99 |   12.12 | Blade   | 96.65% vs xph; 94.85% vs Twig; 84.69% vs Inertia |
| escaped          |  938.71 |  2.71 |  89.88 |   11.91 | Blade   | 99.71% vs xph; 96.99% vs Twig; 77.29% vs Inertia |
| list-100         | 1337.88 |  8.33 | 196.09 |   11.85 | Blade   | 99.38% vs xph; 95.75% vs Twig; 29.76% vs Inertia |
| control-flow-100 | 1404.01 | 11.05 | 258.68 |   12.60 | Blade   | 99.21% vs xph; 95.73% vs Twig; 12.30% vs Inertia |
| dashboard-nested | 2233.87 | 29.93 | 567.50 |   17.37 | Inertia | 99.22% vs xph; 41.98% vs Blade; 96.94% vs Twig   |

### Rust

| Fixture          |     xph | MiniJinja | Fastest   | Less time than others |
| ---------------- | ------: | --------: | --------- | --------------------- |
| static           |  624.21 |      0.22 | MiniJinja | 99.96% vs xph         |
| escaped          |  922.16 |      0.36 | MiniJinja | 99.96% vs xph         |
| list-100         | 1376.14 |      1.07 | MiniJinja | 99.92% vs xph         |
| control-flow-100 | 1460.62 |      1.78 | MiniJinja | 99.88% vs xph         |
| dashboard-nested | 2473.20 |      3.83 | MiniJinja | 99.85% vs xph         |

### Go

| Fixture          |     xph | html/template | Fastest       | Less time than others |
| ---------------- | ------: | ------------: | ------------- | --------------------- |
| static           |  613.11 |          0.85 | html/template | 99.86% vs xph         |
| escaped          |  952.11 |          1.40 | html/template | 99.85% vs xph         |
| list-100         | 1343.93 |          2.90 | html/template | 99.78% vs xph         |
| control-flow-100 | 1372.80 |          4.44 | html/template | 99.68% vs xph         |
| dashboard-nested | 2479.08 |          9.54 | html/template | 99.62% vs xph         |

### JavaScript

| Fixture          |     xph | React | Astro | Fastest | Less time than others          |
| ---------------- | ------: | ----: | ----: | ------- | ------------------------------ |
| static           |   61.51 | 12.12 | 12.07 | Astro   | 80.38% vs xph; 0.44% vs React  |
| escaped          |  938.60 | 11.91 | 11.70 | Astro   | 98.75% vs xph; 1.79% vs React  |
| list-100         | 1311.93 | 11.85 | 13.54 | React   | 99.10% vs xph; 12.47% vs Astro |
| control-flow-100 | 1300.34 | 12.60 | 15.50 | React   | 99.03% vs xph; 18.68% vs Astro |
| dashboard-nested | 2099.15 | 17.37 | 22.44 | React   | 99.17% vs xph; 22.59% vs Astro |

## Rendering

### PHP

| Fixture          |    xph |  Blade |   Twig | Inertia | Fastest | Less time than others                              |
| ---------------- | -----: | -----: | -----: | ------: | ------- | -------------------------------------------------- |
| static           |   0.17 |   1.43 |   0.76 |   89.87 | xph     | 88.37% vs Blade; 77.99% vs Twig; 99.81% vs Inertia |
| escaped          |   0.55 |   1.97 |   1.45 |   87.21 | xph     | 71.98% vs Blade; 61.76% vs Twig; 99.37% vs Inertia |
| list-100         |  17.19 |  49.60 |  50.01 |  181.74 | xph     | 65.35% vs Blade; 65.63% vs Twig; 90.54% vs Inertia |
| control-flow-100 |  22.56 |  51.48 |  56.04 |  180.03 | xph     | 56.18% vs Blade; 59.74% vs Twig; 87.47% vs Inertia |
| dashboard-nested | 179.84 | 399.20 | 374.58 |  819.67 | xph     | 54.95% vs Blade; 51.99% vs Twig; 78.06% vs Inertia |

### Rust

| Fixture          |   xph | MiniJinja | Inertia | Fastest | Less time than others                  |
| ---------------- | ----: | --------: | ------: | ------- | -------------------------------------- |
| static           |  0.01 |      0.16 |   89.33 | xph     | 92.35% vs MiniJinja; 99.99% vs Inertia |
| escaped          |  0.18 |      0.40 |   87.17 | xph     | 53.68% vs MiniJinja; 99.79% vs Inertia |
| list-100         |  2.83 |     19.42 |  199.25 | xph     | 85.40% vs MiniJinja; 98.58% vs Inertia |
| control-flow-100 |  2.89 |     23.71 |  190.28 | xph     | 87.80% vs MiniJinja; 98.48% vs Inertia |
| dashboard-nested | 33.97 |    156.63 |  786.85 | xph     | 78.31% vs MiniJinja; 95.68% vs Inertia |

### Go

| Fixture          |   xph | html/template | Inertia | Fastest | Less time than others                      |
| ---------------- | ----: | ------------: | ------: | ------- | ------------------------------------------ |
| static           |  0.03 |          0.04 |   99.87 | xph     | 25.32% vs html/template; 99.97% vs Inertia |
| escaped          |  0.13 |          0.84 |   99.52 | xph     | 84.75% vs html/template; 99.87% vs Inertia |
| list-100         |  4.16 |         46.91 |  237.72 | xph     | 91.13% vs html/template; 98.25% vs Inertia |
| control-flow-100 |  4.33 |        103.46 |  239.46 | xph     | 95.81% vs html/template; 98.19% vs Inertia |
| dashboard-nested | 40.10 |        443.32 | 1020.13 | xph     | 90.96% vs html/template; 96.07% vs Inertia |

### JavaScript

| Fixture          |    xph |  React |  Astro | Fastest | Less time than others            |
| ---------------- | -----: | -----: | -----: | ------- | -------------------------------- |
| static           |   0.20 |   1.31 |   7.86 | xph     | 84.96% vs React; 97.48% vs Astro |
| escaped          |   0.45 |   1.52 |   8.54 | xph     | 70.44% vs React; 94.74% vs Astro |
| list-100         |  10.09 |  23.21 |  33.16 | xph     | 56.55% vs React; 69.58% vs Astro |
| control-flow-100 |  10.64 |  22.53 |  32.73 | xph     | 52.78% vs React; 67.49% vs Astro |
| dashboard-nested | 123.46 | 198.28 | 202.09 | xph     | 37.73% vs React; 38.91% vs Astro |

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
