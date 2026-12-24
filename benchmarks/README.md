# xph vs Blade, Twig, MiniJinja, html/template, Inertia, React, Astro and Kita

Median microseconds per operation; lower is better. Percentages show the fastest engine’s reduction in time relative to each other engine.

## Compilation

### PHP

| Fixture          |     xph | Blade |   Twig | Inertia | Fastest | Less time than others                            |
| ---------------- | ------: | ----: | -----: | ------: | ------- | ------------------------------------------------ |
| static           |   14.93 |  1.66 |  34.59 |   10.15 | Blade   | 88.85% vs xph; 95.19% vs Twig; 83.59% vs Inertia |
| escaped          | 1023.26 |  2.67 |  82.66 |   10.53 | Blade   | 99.74% vs xph; 96.77% vs Twig; 74.63% vs Inertia |
| list-100         | 1221.57 |  7.99 | 185.98 |   11.22 | Blade   | 99.35% vs xph; 95.71% vs Twig; 28.84% vs Inertia |
| control-flow-100 | 1264.32 | 10.17 | 244.27 |   11.99 | Blade   | 99.20% vs xph; 95.84% vs Twig; 15.23% vs Inertia |
| dashboard-nested | 1702.80 | 25.11 | 541.78 |   15.90 | Inertia | 99.07% vs xph; 36.69% vs Blade; 97.07% vs Twig   |

### Rust

| Fixture          |     xph | MiniJinja | Fastest   | Less time than others |
| ---------------- | ------: | --------: | --------- | --------------------- |
| static           |   16.18 |      0.21 | MiniJinja | 98.72% vs xph         |
| escaped          | 1178.83 |      0.36 | MiniJinja | 99.97% vs xph         |
| list-100         | 1530.27 |      1.03 | MiniJinja | 99.93% vs xph         |
| control-flow-100 | 1544.59 |      1.64 | MiniJinja | 99.89% vs xph         |
| dashboard-nested | 2627.77 |      3.72 | MiniJinja | 99.86% vs xph         |

### Go

| Fixture          |     xph | html/template | Fastest       | Less time than others |
| ---------------- | ------: | ------------: | ------------- | --------------------- |
| static           |   15.81 |          0.73 | html/template | 95.40% vs xph         |
| escaped          | 1618.42 |          1.31 | html/template | 99.92% vs xph         |
| list-100         | 2088.44 |          2.61 | html/template | 99.88% vs xph         |
| control-flow-100 | 1635.49 |          4.02 | html/template | 99.75% vs xph         |
| dashboard-nested | 2483.16 |          8.39 | html/template | 99.66% vs xph         |

### JavaScript

| Fixture          |     xph | React | Astro |  Kita | Fastest | Less time than others                          |
| ---------------- | ------: | ----: | ----: | ----: | ------- | ---------------------------------------------- |
| static           |   13.83 | 10.15 | 10.74 | 10.35 | React   | 26.63% vs xph; 5.50% vs Astro; 1.97% vs Kita   |
| escaped          | 1059.06 | 10.53 | 11.05 | 10.64 | React   | 99.01% vs xph; 4.73% vs Astro; 1.06% vs Kita   |
| list-100         | 1258.84 | 11.22 | 12.86 | 11.49 | React   | 99.11% vs xph; 12.77% vs Astro; 2.33% vs Kita  |
| control-flow-100 | 1374.73 | 11.99 | 14.47 | 14.31 | React   | 99.13% vs xph; 17.09% vs Astro; 16.21% vs Kita |
| dashboard-nested | 1702.00 | 15.90 | 21.45 | 16.29 | React   | 99.07% vs xph; 25.87% vs Astro; 2.40% vs Kita  |

## Rendering

### PHP

| Fixture          |    xph |  Blade |   Twig | Inertia | Fastest | Less time than others                              |
| ---------------- | -----: | -----: | -----: | ------: | ------- | -------------------------------------------------- |
| static           |   0.15 |   1.38 |   0.76 |   85.08 | xph     | 89.39% vs Blade; 80.87% vs Twig; 99.83% vs Inertia |
| escaped          |   0.50 |   1.97 |   1.34 |   79.59 | xph     | 74.45% vs Blade; 62.61% vs Twig; 99.37% vs Inertia |
| list-100         |  16.26 |  47.62 |  48.56 |  166.00 | xph     | 65.85% vs Blade; 66.52% vs Twig; 90.20% vs Inertia |
| control-flow-100 |  20.43 |  48.91 |  54.30 |  162.33 | xph     | 58.22% vs Blade; 62.37% vs Twig; 87.41% vs Inertia |
| dashboard-nested | 168.78 | 380.22 | 367.15 |  730.38 | xph     | 55.61% vs Blade; 54.03% vs Twig; 76.89% vs Inertia |

### Rust

| Fixture          |   xph | MiniJinja | Inertia | Fastest | Less time than others                  |
| ---------------- | ----: | --------: | ------: | ------- | -------------------------------------- |
| static           |  0.01 |      0.14 |   85.21 | xph     | 91.86% vs MiniJinja; 99.99% vs Inertia |
| escaped          |  0.18 |      0.36 |   79.90 | xph     | 49.40% vs MiniJinja; 99.77% vs Inertia |
| list-100         |  2.81 |     18.83 |  173.13 | xph     | 85.05% vs MiniJinja; 98.37% vs Inertia |
| control-flow-100 |  2.79 |     23.20 |  172.88 | xph     | 87.98% vs MiniJinja; 98.39% vs Inertia |
| dashboard-nested | 31.06 |    151.98 |  707.38 | xph     | 79.56% vs MiniJinja; 95.61% vs Inertia |

### Go

| Fixture          |   xph | html/template | Inertia | Fastest | Less time than others                      |
| ---------------- | ----: | ------------: | ------: | ------- | ------------------------------------------ |
| static           |  0.03 |          0.04 |   99.39 | xph     | 23.83% vs html/template; 99.97% vs Inertia |
| escaped          |  0.12 |          0.77 |   94.21 | xph     | 84.30% vs html/template; 99.87% vs Inertia |
| list-100         |  4.04 |         44.47 |  222.89 | xph     | 90.92% vs html/template; 98.19% vs Inertia |
| control-flow-100 |  4.02 |         97.13 |  217.43 | xph     | 95.86% vs html/template; 98.15% vs Inertia |
| dashboard-nested | 37.91 |        419.36 |  904.60 | xph     | 90.96% vs html/template; 95.81% vs Inertia |

### JavaScript

| Fixture          |    xph |  React |  Astro |   Kita | Fastest | Less time than others                            |
| ---------------- | -----: | -----: | -----: | -----: | ------- | ------------------------------------------------ |
| static           |   0.20 |   1.60 |   7.82 |   0.36 | xph     | 87.20% vs React; 97.38% vs Astro; 42.47% vs Kita |
| escaped          |   0.49 |   1.74 |   8.53 |   0.63 | xph     | 72.05% vs React; 94.30% vs Astro; 22.73% vs Kita |
| list-100         |  10.43 |  25.60 |  32.43 |  15.53 | xph     | 59.25% vs React; 67.83% vs Astro; 32.80% vs Kita |
| control-flow-100 |  10.44 |  25.55 |  32.00 |  15.98 | xph     | 59.15% vs React; 67.38% vs Astro; 34.68% vs Kita |
| dashboard-nested | 102.60 | 209.11 | 194.78 | 127.05 | xph     | 50.94% vs React; 47.33% vs Astro; 19.24% vs Kita |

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
