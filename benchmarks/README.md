# xph vs Blade, Twig, MiniJinja, html/template, Inertia, React, Astro and Kita

Median microseconds per operation; lower is better. Percentages show the fastest engine’s reduction in time relative to each other engine.

## Compilation

### PHP

| Fixture          |     xph | Blade |   Twig | Inertia | Fastest | Less time than others                            |
| ---------------- | ------: | ----: | -----: | ------: | ------- | ------------------------------------------------ |
| static           |   13.32 |  1.77 |  34.33 |   10.69 | Blade   | 86.70% vs xph; 94.84% vs Twig; 83.43% vs Inertia |
| escaped          |  966.36 |  2.62 |  84.23 |   10.28 | Blade   | 99.73% vs xph; 96.89% vs Twig; 74.54% vs Inertia |
| list-100         | 1161.37 |  8.02 | 186.72 |   10.94 | Blade   | 99.31% vs xph; 95.70% vs Twig; 26.70% vs Inertia |
| control-flow-100 | 1190.38 | 10.07 | 246.89 |   12.09 | Blade   | 99.15% vs xph; 95.92% vs Twig; 16.70% vs Inertia |
| dashboard-nested | 1545.05 | 25.42 | 544.68 |   15.86 | Inertia | 98.97% vs xph; 37.61% vs Blade; 97.09% vs Twig   |

### Rust

| Fixture          |     xph | MiniJinja | Fastest   | Less time than others |
| ---------------- | ------: | --------: | --------- | --------------------- |
| static           |   14.80 |      0.21 | MiniJinja | 98.56% vs xph         |
| escaped          | 1128.64 |      0.37 | MiniJinja | 99.97% vs xph         |
| list-100         | 1552.34 |      1.04 | MiniJinja | 99.93% vs xph         |
| control-flow-100 | 1542.17 |      1.67 | MiniJinja | 99.89% vs xph         |
| dashboard-nested | 2284.04 |      3.70 | MiniJinja | 99.84% vs xph         |

### Go

| Fixture          |     xph | html/template | Fastest       | Less time than others |
| ---------------- | ------: | ------------: | ------------- | --------------------- |
| static           |   16.69 |          0.68 | html/template | 95.90% vs xph         |
| escaped          | 1168.87 |          1.35 | html/template | 99.88% vs xph         |
| list-100         | 1469.34 |          2.60 | html/template | 99.82% vs xph         |
| control-flow-100 | 1517.96 |          4.26 | html/template | 99.72% vs xph         |
| dashboard-nested | 2294.21 |         10.03 | html/template | 99.56% vs xph         |

### JavaScript

| Fixture          |     xph | React | Astro |  Kita | Fastest | Less time than others                          |
| ---------------- | ------: | ----: | ----: | ----: | ------- | ---------------------------------------------- |
| static           |   11.93 | 10.69 | 10.29 | 15.25 | Astro   | 13.75% vs xph; 3.75% vs React; 32.52% vs Kita  |
| escaped          |  978.95 | 10.28 | 10.94 | 11.64 | React   | 98.95% vs xph; 5.99% vs Astro; 11.69% vs Kita  |
| list-100         | 1156.30 | 10.94 | 12.91 | 11.05 | React   | 99.05% vs xph; 15.20% vs Astro; 0.98% vs Kita  |
| control-flow-100 | 1141.57 | 12.09 | 14.71 | 12.07 | Kita    | 98.94% vs xph; 0.13% vs React; 17.95% vs Astro |
| dashboard-nested | 1499.26 | 15.86 | 21.32 | 16.46 | React   | 98.94% vs xph; 25.61% vs Astro; 3.66% vs Kita  |

## Rendering

### PHP

| Fixture          |    xph |  Blade |   Twig | Inertia | Fastest | Less time than others                              |
| ---------------- | -----: | -----: | -----: | ------: | ------- | -------------------------------------------------- |
| static           |   0.15 |   1.42 |   0.74 |   88.73 | xph     | 89.54% vs Blade; 79.96% vs Twig; 99.83% vs Inertia |
| escaped          |   0.53 |   1.96 |   1.37 |   76.51 | xph     | 73.20% vs Blade; 61.62% vs Twig; 99.31% vs Inertia |
| list-100         |  16.80 |  48.05 |  48.33 |  182.99 | xph     | 65.04% vs Blade; 65.25% vs Twig; 90.82% vs Inertia |
| control-flow-100 |  22.58 |  48.86 |  54.21 |  165.85 | xph     | 53.80% vs Blade; 58.35% vs Twig; 86.39% vs Inertia |
| dashboard-nested | 174.45 | 391.82 | 368.17 |  724.46 | xph     | 55.48% vs Blade; 52.62% vs Twig; 75.92% vs Inertia |

### Rust

| Fixture          |   xph | MiniJinja | Inertia | Fastest | Less time than others                  |
| ---------------- | ----: | --------: | ------: | ------- | -------------------------------------- |
| static           |  0.01 |      0.14 |   86.06 | xph     | 92.04% vs MiniJinja; 99.99% vs Inertia |
| escaped          |  0.17 |      0.38 |   82.97 | xph     | 54.10% vs MiniJinja; 99.79% vs Inertia |
| list-100         |  2.72 |     18.83 |  178.82 | xph     | 85.57% vs MiniJinja; 98.48% vs Inertia |
| control-flow-100 |  2.84 |     22.42 |  174.78 | xph     | 87.32% vs MiniJinja; 98.37% vs Inertia |
| dashboard-nested | 32.44 |    151.42 |  703.86 | xph     | 78.58% vs MiniJinja; 95.39% vs Inertia |

### Go

| Fixture          |   xph | html/template | Inertia | Fastest | Less time than others                      |
| ---------------- | ----: | ------------: | ------: | ------- | ------------------------------------------ |
| static           |  0.03 |          0.03 |  116.76 | xph     | 10.37% vs html/template; 99.97% vs Inertia |
| escaped          |  0.11 |          0.72 |  110.02 | xph     | 84.21% vs html/template; 99.90% vs Inertia |
| list-100         |  3.77 |         43.88 |  223.31 | xph     | 91.42% vs html/template; 98.31% vs Inertia |
| control-flow-100 |  3.98 |         97.62 |  219.53 | xph     | 95.92% vs html/template; 98.19% vs Inertia |
| dashboard-nested | 37.10 |        416.04 |  997.92 | xph     | 91.08% vs html/template; 96.28% vs Inertia |

### JavaScript

| Fixture          |    xph |  React |  Astro |   Kita | Fastest | Less time than others                            |
| ---------------- | -----: | -----: | -----: | -----: | ------- | ------------------------------------------------ |
| static           |   0.32 |   1.62 |   7.99 |   0.34 | xph     | 80.46% vs React; 96.05% vs Astro; 7.42% vs Kita  |
| escaped          |   0.62 |   1.73 |   8.49 |   0.60 | Kita    | 3.88% vs xph; 65.32% vs React; 92.94% vs Astro   |
| list-100         |  11.11 |  25.52 |  32.25 |  15.76 | xph     | 56.46% vs React; 65.53% vs Astro; 29.46% vs Kita |
| control-flow-100 |  11.47 |  26.24 |  32.81 |  15.68 | xph     | 56.27% vs React; 65.03% vs Astro; 26.84% vs Kita |
| dashboard-nested | 106.74 | 208.81 | 196.94 | 126.49 | xph     | 48.88% vs React; 45.80% vs Astro; 15.61% vs Kita |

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
