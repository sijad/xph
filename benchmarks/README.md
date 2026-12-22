# xph vs Blade, Twig, MiniJinja, html/template, Inertia, React, Astro and Kita

Median microseconds per operation; lower is better. Percentages show the fastest engine’s reduction in time relative to each other engine.

## Compilation

### PHP

| Fixture          |     xph | Blade |   Twig | Inertia | Fastest | Less time than others                            |
| ---------------- | ------: | ----: | -----: | ------: | ------- | ------------------------------------------------ |
| static           |   14.40 |  1.68 |  34.24 |   10.34 | Blade   | 88.30% vs xph; 95.08% vs Twig; 83.71% vs Inertia |
| escaped          | 1175.67 |  2.60 |  81.96 |   10.77 | Blade   | 99.78% vs xph; 96.82% vs Twig; 75.81% vs Inertia |
| list-100         | 1185.97 |  8.36 | 186.35 |   11.23 | Blade   | 99.30% vs xph; 95.51% vs Twig; 25.59% vs Inertia |
| control-flow-100 | 1173.56 | 10.43 | 249.53 |   12.34 | Blade   | 99.11% vs xph; 95.82% vs Twig; 15.48% vs Inertia |
| dashboard-nested | 1512.53 | 25.22 | 545.54 |   16.20 | Inertia | 98.93% vs xph; 35.76% vs Blade; 97.03% vs Twig   |

### Rust

| Fixture          |     xph | MiniJinja | Fastest   | Less time than others |
| ---------------- | ------: | --------: | --------- | --------------------- |
| static           |   14.64 |      0.19 | MiniJinja | 98.73% vs xph         |
| escaped          | 1140.18 |      0.36 | MiniJinja | 99.97% vs xph         |
| list-100         | 1498.54 |      1.05 | MiniJinja | 99.93% vs xph         |
| control-flow-100 | 1545.69 |      1.63 | MiniJinja | 99.89% vs xph         |
| dashboard-nested | 2280.74 |      3.79 | MiniJinja | 99.83% vs xph         |

### Go

| Fixture          |     xph | html/template | Fastest       | Less time than others |
| ---------------- | ------: | ------------: | ------------- | --------------------- |
| static           |   15.70 |          0.70 | html/template | 95.54% vs xph         |
| escaped          | 1198.73 |          1.40 | html/template | 99.88% vs xph         |
| list-100         | 1587.04 |          2.98 | html/template | 99.81% vs xph         |
| control-flow-100 | 1507.17 |          4.24 | html/template | 99.72% vs xph         |
| dashboard-nested | 2303.15 |          8.65 | html/template | 99.62% vs xph         |

### JavaScript

| Fixture          |     xph | React | Astro |  Kita | Fastest | Less time than others                          |
| ---------------- | ------: | ----: | ----: | ----: | ------- | ---------------------------------------------- |
| static           |   12.99 | 10.34 | 10.31 | 10.55 | Astro   | 20.66% vs xph; 0.31% vs React; 2.34% vs Kita   |
| escaped          | 1027.97 | 10.77 | 11.03 | 11.27 | React   | 98.95% vs xph; 2.35% vs Astro; 4.49% vs Kita   |
| list-100         | 1105.21 | 11.23 | 13.03 | 11.50 | React   | 98.98% vs xph; 13.79% vs Astro; 2.36% vs Kita  |
| control-flow-100 | 1176.03 | 12.34 | 14.06 | 12.06 | Kita    | 98.97% vs xph; 2.33% vs React; 14.24% vs Astro |
| dashboard-nested | 1649.00 | 16.20 | 21.19 | 16.60 | React   | 99.02% vs xph; 23.56% vs Astro; 2.42% vs Kita  |

## Rendering

### PHP

| Fixture          |    xph |  Blade |   Twig | Inertia | Fastest | Less time than others                              |
| ---------------- | -----: | -----: | -----: | ------: | ------- | -------------------------------------------------- |
| static           |   0.15 |   1.36 |   0.75 |   92.61 | xph     | 88.94% vs Blade; 79.97% vs Twig; 99.84% vs Inertia |
| escaped          |   0.50 |   1.96 |   1.36 |   86.00 | xph     | 74.52% vs Blade; 63.20% vs Twig; 99.42% vs Inertia |
| list-100         |  17.35 |  49.49 |  48.43 |  203.58 | xph     | 64.95% vs Blade; 64.18% vs Twig; 91.48% vs Inertia |
| control-flow-100 |  20.25 |  49.06 |  54.21 |  189.04 | xph     | 58.73% vs Blade; 62.65% vs Twig; 89.29% vs Inertia |
| dashboard-nested | 172.39 | 383.67 | 363.85 |  804.74 | xph     | 55.07% vs Blade; 52.62% vs Twig; 78.58% vs Inertia |

### Rust

| Fixture          |   xph | MiniJinja | Inertia | Fastest | Less time than others                  |
| ---------------- | ----: | --------: | ------: | ------- | -------------------------------------- |
| static           |  0.01 |      0.15 |   82.95 | xph     | 92.39% vs MiniJinja; 99.99% vs Inertia |
| escaped          |  0.19 |      0.37 |   79.73 | xph     | 50.12% vs MiniJinja; 99.77% vs Inertia |
| list-100         |  2.86 |     17.91 |  174.56 | xph     | 84.01% vs MiniJinja; 98.36% vs Inertia |
| control-flow-100 |  2.82 |     23.23 |  172.48 | xph     | 87.86% vs MiniJinja; 98.36% vs Inertia |
| dashboard-nested | 31.06 |    151.71 |  713.89 | xph     | 79.53% vs MiniJinja; 95.65% vs Inertia |

### Go

| Fixture          |   xph | html/template | Inertia | Fastest | Less time than others                      |
| ---------------- | ----: | ------------: | ------: | ------- | ------------------------------------------ |
| static           |  0.03 |          0.04 |  101.72 | xph     | 26.03% vs html/template; 99.97% vs Inertia |
| escaped          |  0.12 |          0.74 |   92.95 | xph     | 83.25% vs html/template; 99.87% vs Inertia |
| list-100         |  3.96 |         44.66 |  218.71 | xph     | 91.13% vs html/template; 98.19% vs Inertia |
| control-flow-100 |  4.30 |         98.03 |  220.82 | xph     | 95.62% vs html/template; 98.05% vs Inertia |
| dashboard-nested | 38.66 |        425.12 |  913.51 | xph     | 90.91% vs html/template; 95.77% vs Inertia |

### JavaScript

| Fixture          |    xph |  React |  Astro |   Kita | Fastest | Less time than others                            |
| ---------------- | -----: | -----: | -----: | -----: | ------- | ------------------------------------------------ |
| static           |   0.22 |   1.59 |   7.66 |   0.35 | xph     | 86.18% vs React; 97.13% vs Astro; 36.87% vs Kita |
| escaped          |   0.53 |   1.77 |   8.59 |   0.58 | xph     | 69.96% vs React; 93.80% vs Astro; 8.63% vs Kita  |
| list-100         |  10.44 |  25.88 |  31.58 |  16.75 | xph     | 59.64% vs React; 66.92% vs Astro; 37.66% vs Kita |
| control-flow-100 |  10.32 |  25.77 |  31.39 |  15.37 | xph     | 59.96% vs React; 67.12% vs Astro; 32.86% vs Kita |
| dashboard-nested | 105.18 | 210.04 | 197.23 | 126.01 | xph     | 49.92% vs React; 46.67% vs Astro; 16.53% vs Kita |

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
