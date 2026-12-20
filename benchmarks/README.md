# xph vs Blade, Twig, MiniJinja, html/template, Inertia and React

Median microseconds per operation; lower is better. Percentages show the fastest engine’s reduction in time relative to each other engine.

## Compilation

### PHP

| Fixture          |     xph | Blade |   Twig | Inertia | Fastest | Less time than others                            |
| ---------------- | ------: | ----: | -----: | ------: | ------- | ------------------------------------------------ |
| static           |  101.08 |  1.61 |  32.66 |    9.73 | Blade   | 98.40% vs xph; 95.06% vs Twig; 83.42% vs Inertia |
| escaped          |  697.18 |  2.67 |  78.78 |    9.88 | Blade   | 99.62% vs xph; 96.61% vs Twig; 72.94% vs Inertia |
| list-100         |  990.26 |  7.81 | 178.24 |   10.41 | Blade   | 99.21% vs xph; 95.62% vs Twig; 25.00% vs Inertia |
| control-flow-100 |  932.70 | 10.21 | 240.95 |   10.98 | Blade   | 98.90% vs xph; 95.76% vs Twig; 6.95% vs Inertia  |
| dashboard-nested | 1574.59 | 24.93 | 530.61 |   14.56 | Inertia | 99.08% vs xph; 41.59% vs Blade; 97.26% vs Twig   |

### Rust

| Fixture          |     xph | MiniJinja | Fastest   | Less time than others |
| ---------------- | ------: | --------: | --------- | --------------------- |
| static           |  602.34 |      0.23 | MiniJinja | 99.96% vs xph         |
| escaped          |  638.62 |      0.41 | MiniJinja | 99.94% vs xph         |
| list-100         |  889.09 |      1.10 | MiniJinja | 99.88% vs xph         |
| control-flow-100 |  913.69 |      1.68 | MiniJinja | 99.82% vs xph         |
| dashboard-nested | 1700.18 |      3.70 | MiniJinja | 99.78% vs xph         |

### Go

| Fixture          |     xph | html/template | Fastest       | Less time than others |
| ---------------- | ------: | ------------: | ------------- | --------------------- |
| static           |  467.53 |          0.87 | html/template | 99.81% vs xph         |
| escaped          |  637.33 |          1.54 | html/template | 99.76% vs xph         |
| list-100         |  855.80 |          3.06 | html/template | 99.64% vs xph         |
| control-flow-100 |  923.42 |          6.88 | html/template | 99.26% vs xph         |
| dashboard-nested | 1735.69 |         11.07 | html/template | 99.36% vs xph         |

### JavaScript

| Fixture          |     xph | React | Fastest | Less time than others |
| ---------------- | ------: | ----: | ------- | --------------------- |
| static           |   54.42 |  9.73 | React   | 82.11% vs xph         |
| escaped          |  554.92 |  9.88 | React   | 98.22% vs xph         |
| list-100         |  758.42 | 10.41 | React   | 98.63% vs xph         |
| control-flow-100 |  816.32 | 10.98 | React   | 98.66% vs xph         |
| dashboard-nested | 1393.14 | 14.56 | React   | 98.95% vs xph         |

## Rendering

### PHP

| Fixture          |    xph |  Blade |   Twig | Inertia | Fastest | Less time than others                              |
| ---------------- | -----: | -----: | -----: | ------: | ------- | -------------------------------------------------- |
| static           |   0.15 |   1.38 |   0.73 |   71.08 | xph     | 89.37% vs Blade; 79.85% vs Twig; 99.79% vs Inertia |
| escaped          |   0.48 |   1.96 |   1.33 |   70.62 | xph     | 75.78% vs Blade; 64.19% vs Twig; 99.33% vs Inertia |
| list-100         |  15.93 |  47.46 |  47.66 |  160.97 | xph     | 66.44% vs Blade; 66.59% vs Twig; 90.11% vs Inertia |
| control-flow-100 |  22.21 |  48.87 |  53.08 |  158.34 | xph     | 54.56% vs Blade; 58.16% vs Twig; 85.97% vs Inertia |
| dashboard-nested | 163.50 | 373.17 | 355.24 |  694.59 | xph     | 56.19% vs Blade; 53.97% vs Twig; 76.46% vs Inertia |

### Rust

| Fixture          |   xph | MiniJinja | Inertia | Fastest | Less time than others                  |
| ---------------- | ----: | --------: | ------: | ------- | -------------------------------------- |
| static           |  0.02 |      0.17 |   82.60 | xph     | 91.17% vs MiniJinja; 99.98% vs Inertia |
| escaped          |  0.19 |      0.38 |   74.62 | xph     | 49.57% vs MiniJinja; 99.74% vs Inertia |
| list-100         |  2.85 |     17.99 |  163.97 | xph     | 84.13% vs MiniJinja; 98.26% vs Inertia |
| control-flow-100 |  2.93 |     22.28 |  162.19 | xph     | 86.85% vs MiniJinja; 98.19% vs Inertia |
| dashboard-nested | 31.82 |    145.38 |  675.38 | xph     | 78.11% vs MiniJinja; 95.29% vs Inertia |

### Go

| Fixture          |   xph | html/template | Inertia | Fastest | Less time than others                      |
| ---------------- | ----: | ------------: | ------: | ------- | ------------------------------------------ |
| static           |  0.03 |          0.04 |   89.93 | xph     | 14.56% vs html/template; 99.96% vs Inertia |
| escaped          |  0.13 |          0.91 |   91.61 | xph     | 85.46% vs html/template; 99.86% vs Inertia |
| list-100         |  4.15 |         43.23 |  211.90 | xph     | 90.39% vs html/template; 98.04% vs Inertia |
| control-flow-100 |  3.99 |         95.99 |  209.39 | xph     | 95.84% vs html/template; 98.09% vs Inertia |
| dashboard-nested | 39.00 |        413.58 |  878.65 | xph     | 90.57% vs html/template; 95.56% vs Inertia |

### JavaScript

| Fixture          |    xph |  React | Fastest | Less time than others |
| ---------------- | -----: | -----: | ------- | --------------------- |
| static           |   0.30 |   2.14 | xph     | 85.87% vs React       |
| escaped          |   0.53 |   1.63 | xph     | 67.31% vs React       |
| list-100         |  10.31 |  21.31 | xph     | 51.61% vs React       |
| control-flow-100 |   9.77 |  21.54 | xph     | 54.64% vs React       |
| dashboard-nested | 119.79 | 177.19 | xph     | 32.40% vs React       |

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

[Cold startup, project builds, component/slot rendering, and runtime lookup comparisons](PROJECT.md) (run with `pnpm bench:project`).
