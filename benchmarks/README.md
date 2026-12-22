# xph vs Blade, Twig, MiniJinja, html/template, Inertia, React and Astro

Median microseconds per operation; lower is better. Percentages show the fastest engine’s reduction in time relative to each other engine.

## Compilation

### PHP

| Fixture          |     xph | Blade |   Twig | Inertia | Fastest | Less time than others                            |
| ---------------- | ------: | ----: | -----: | ------: | ------- | ------------------------------------------------ |
| static           |   13.35 |  1.73 |  33.73 |   10.19 | Blade   | 87.08% vs xph; 94.89% vs Twig; 83.06% vs Inertia |
| escaped          |  963.01 |  2.65 |  84.81 |   10.72 | Blade   | 99.72% vs xph; 96.87% vs Twig; 75.25% vs Inertia |
| list-100         | 1220.11 |  8.06 | 189.37 |   11.22 | Blade   | 99.34% vs xph; 95.74% vs Twig; 28.20% vs Inertia |
| control-flow-100 | 1235.57 | 10.11 | 250.63 |   15.91 | Blade   | 99.18% vs xph; 95.97% vs Twig; 36.49% vs Inertia |
| dashboard-nested | 1548.51 | 25.18 | 552.29 |   16.35 | Inertia | 98.94% vs xph; 35.07% vs Blade; 97.04% vs Twig   |

### Rust

| Fixture          |     xph | MiniJinja | Fastest   | Less time than others |
| ---------------- | ------: | --------: | --------- | --------------------- |
| static           |   17.47 |      0.20 | MiniJinja | 98.85% vs xph         |
| escaped          | 1144.24 |      0.36 | MiniJinja | 99.97% vs xph         |
| list-100         | 1491.12 |      1.08 | MiniJinja | 99.93% vs xph         |
| control-flow-100 | 1532.24 |      1.62 | MiniJinja | 99.89% vs xph         |
| dashboard-nested | 2274.13 |      3.89 | MiniJinja | 99.83% vs xph         |

### Go

| Fixture          |     xph | html/template | Fastest       | Less time than others |
| ---------------- | ------: | ------------: | ------------- | --------------------- |
| static           |   15.10 |          0.79 | html/template | 94.80% vs xph         |
| escaped          | 1237.13 |          1.37 | html/template | 99.89% vs xph         |
| list-100         | 1456.45 |          3.06 | html/template | 99.79% vs xph         |
| control-flow-100 | 1525.25 |          4.31 | html/template | 99.72% vs xph         |
| dashboard-nested | 2362.70 |          8.59 | html/template | 99.64% vs xph         |

### JavaScript

| Fixture          |     xph | React | Astro | Fastest | Less time than others          |
| ---------------- | ------: | ----: | ----: | ------- | ------------------------------ |
| static           |   12.36 | 10.19 | 10.74 | React   | 17.56% vs xph; 5.16% vs Astro  |
| escaped          |  962.98 | 10.72 | 11.50 | React   | 98.89% vs xph; 6.83% vs Astro  |
| list-100         | 1093.04 | 11.22 | 13.15 | React   | 98.97% vs xph; 14.64% vs Astro |
| control-flow-100 | 1165.47 | 15.91 | 14.47 | Astro   | 98.76% vs xph; 9.05% vs React  |
| dashboard-nested | 1509.14 | 16.35 | 21.80 | React   | 98.92% vs xph; 25.02% vs Astro |

## Rendering

### PHP

| Fixture          |    xph |  Blade |   Twig | Inertia | Fastest | Less time than others                              |
| ---------------- | -----: | -----: | -----: | ------: | ------- | -------------------------------------------------- |
| static           |   0.15 |   1.44 |   0.72 |   83.85 | xph     | 89.88% vs Blade; 79.86% vs Twig; 99.83% vs Inertia |
| escaped          |   0.52 |   1.99 |   1.36 |   81.74 | xph     | 73.77% vs Blade; 61.50% vs Twig; 99.36% vs Inertia |
| list-100         |  16.98 |  48.25 |  49.24 |  180.58 | xph     | 64.81% vs Blade; 65.52% vs Twig; 90.60% vs Inertia |
| control-flow-100 |  22.64 |  48.71 |  54.49 |  170.60 | xph     | 53.53% vs Blade; 58.46% vs Twig; 86.73% vs Inertia |
| dashboard-nested | 169.62 | 385.25 | 369.48 |  766.69 | xph     | 55.97% vs Blade; 54.09% vs Twig; 77.88% vs Inertia |

### Rust

| Fixture          |   xph | MiniJinja | Inertia | Fastest | Less time than others                  |
| ---------------- | ----: | --------: | ------: | ------- | -------------------------------------- |
| static           |  0.01 |      0.15 |   87.75 | xph     | 92.85% vs MiniJinja; 99.99% vs Inertia |
| escaped          |  0.18 |      0.40 |   85.71 | xph     | 54.23% vs MiniJinja; 99.79% vs Inertia |
| list-100         |  3.29 |     18.83 |  180.66 | xph     | 82.52% vs MiniJinja; 98.18% vs Inertia |
| control-flow-100 |  3.02 |     23.35 |  176.82 | xph     | 87.05% vs MiniJinja; 98.29% vs Inertia |
| dashboard-nested | 32.77 |    157.80 |  739.88 | xph     | 79.24% vs MiniJinja; 95.57% vs Inertia |

### Go

| Fixture          |   xph | html/template | Inertia | Fastest | Less time than others                      |
| ---------------- | ----: | ------------: | ------: | ------- | ------------------------------------------ |
| static           |  0.04 |          0.04 |  102.08 | xph     | 16.71% vs html/template; 99.96% vs Inertia |
| escaped          |  0.14 |          0.76 |   98.24 | xph     | 81.85% vs html/template; 99.86% vs Inertia |
| list-100         |  4.06 |         46.17 |  252.52 | xph     | 91.21% vs html/template; 98.39% vs Inertia |
| control-flow-100 |  4.15 |        100.51 |  223.92 | xph     | 95.87% vs html/template; 98.15% vs Inertia |
| dashboard-nested | 40.92 |        431.47 |  964.65 | xph     | 90.52% vs html/template; 95.76% vs Inertia |

### JavaScript

| Fixture          |    xph |  React |  Astro | Fastest | Less time than others            |
| ---------------- | -----: | -----: | -----: | ------- | -------------------------------- |
| static           |   0.19 |   1.31 |   8.83 | xph     | 85.59% vs React; 97.86% vs Astro |
| escaped          |   0.46 |   1.53 |   8.41 | xph     | 70.10% vs React; 94.55% vs Astro |
| list-100         |   9.92 |  22.03 |  32.21 | xph     | 54.96% vs React; 69.19% vs Astro |
| control-flow-100 |  10.35 |  22.50 |  34.76 | xph     | 54.00% vs React; 70.23% vs Astro |
| dashboard-nested | 109.47 | 201.54 | 195.67 | xph     | 45.68% vs React; 44.06% vs Astro |

Apple M4 Pro · PHP 8.6.0 · Node v22.23.1 · Rust 1.100.1 · Blade v13.38.0 · Twig v3.30.0 · MiniJinja 2.24.0 · Inertia 3.12.0 (React 19.3.1) · Astro 7.5.3 · inertia-laravel-rust 0.1.1 · Go 1.27.5 · Laravel Go 0.4.0.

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
