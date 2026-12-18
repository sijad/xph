# xph vs Blade, Twig, MiniJinja, html/template and Inertia

Median microseconds per operation; lower is better. Percentages show the fastest engine’s reduction in time relative to each other engine.

## Compilation

### PHP

| Fixture          |     xph | Blade |   Twig | Inertia | Fastest | Less time than others                            |
| ---------------- | ------: | ----: | -----: | ------: | ------- | ------------------------------------------------ |
| static           |  101.83 |  1.76 |  35.03 |    9.97 | Blade   | 98.27% vs xph; 94.98% vs Twig; 82.34% vs Inertia |
| escaped          |  734.91 |  2.62 |  78.11 |   10.69 | Blade   | 99.64% vs xph; 96.64% vs Twig; 75.48% vs Inertia |
| list-100         | 1150.74 |  7.88 | 179.01 |   10.54 | Blade   | 99.32% vs xph; 95.60% vs Twig; 25.24% vs Inertia |
| control-flow-100 | 1028.50 | 10.21 | 239.00 |   11.29 | Blade   | 99.01% vs xph; 95.73% vs Twig; 9.56% vs Inertia  |
| dashboard-nested | 1644.67 | 25.18 | 529.49 |   14.64 | Inertia | 99.11% vs xph; 41.86% vs Blade; 97.24% vs Twig   |

### Rust

| Fixture          |     xph | MiniJinja | Fastest   | Less time than others |
| ---------------- | ------: | --------: | --------- | --------------------- |
| static           |  579.57 |      0.24 | MiniJinja | 99.96% vs xph         |
| escaped          |  750.10 |      0.44 | MiniJinja | 99.94% vs xph         |
| list-100         | 1107.69 |      1.18 | MiniJinja | 99.89% vs xph         |
| control-flow-100 | 1017.31 |      1.78 | MiniJinja | 99.83% vs xph         |
| dashboard-nested | 1871.61 |      4.00 | MiniJinja | 99.79% vs xph         |

### Go

| Fixture          |     xph | html/template | Fastest       | Less time than others |
| ---------------- | ------: | ------------: | ------------- | --------------------- |
| static           |  528.04 |          3.19 | html/template | 99.40% vs xph         |
| escaped          |  668.26 |          3.03 | html/template | 99.55% vs xph         |
| list-100         |  905.80 |          2.70 | html/template | 99.70% vs xph         |
| control-flow-100 | 1087.56 |          4.01 | html/template | 99.63% vs xph         |
| dashboard-nested | 1834.58 |          8.20 | html/template | 99.55% vs xph         |

## Rendering

### PHP

| Fixture          |    xph |  Blade |   Twig | Inertia | Fastest | Less time than others                              |
| ---------------- | -----: | -----: | -----: | ------: | ------- | -------------------------------------------------- |
| static           |   0.14 |   1.44 |   0.76 |   85.36 | xph     | 90.25% vs Blade; 81.44% vs Twig; 99.84% vs Inertia |
| escaped          |   0.49 |   1.98 |   1.35 |   81.65 | xph     | 75.14% vs Blade; 63.50% vs Twig; 99.40% vs Inertia |
| list-100         |  16.15 |  47.34 |  47.32 |  172.15 | xph     | 65.88% vs Blade; 65.87% vs Twig; 90.62% vs Inertia |
| control-flow-100 |  22.59 |  48.55 |  53.31 |  169.98 | xph     | 53.47% vs Blade; 57.62% vs Twig; 86.71% vs Inertia |
| dashboard-nested | 166.55 | 377.45 | 357.56 |  705.25 | xph     | 55.87% vs Blade; 53.42% vs Twig; 76.38% vs Inertia |

### Rust

| Fixture          |   xph | MiniJinja | Inertia | Fastest | Less time than others                  |
| ---------------- | ----: | --------: | ------: | ------- | -------------------------------------- |
| static           |  0.02 |      0.18 |   94.27 | xph     | 88.97% vs MiniJinja; 99.98% vs Inertia |
| escaped          |  0.19 |      0.38 |   85.66 | xph     | 49.81% vs MiniJinja; 99.78% vs Inertia |
| list-100         |  2.88 |     17.54 |  178.04 | xph     | 83.56% vs MiniJinja; 98.38% vs Inertia |
| control-flow-100 |  3.08 |     22.08 |  178.89 | xph     | 86.06% vs MiniJinja; 98.28% vs Inertia |
| dashboard-nested | 32.52 |    147.15 |  697.60 | xph     | 77.90% vs MiniJinja; 95.34% vs Inertia |

### Go

| Fixture          |   xph | html/template | Fastest | Less time than others   |
| ---------------- | ----: | ------------: | ------- | ----------------------- |
| static           |  0.13 |          0.18 | xph     | 24.78% vs html/template |
| escaped          |  0.28 |          1.63 | xph     | 83.05% vs html/template |
| list-100         |  3.78 |         43.21 | xph     | 91.26% vs html/template |
| control-flow-100 |  3.70 |         92.62 | xph     | 96.01% vs html/template |
| dashboard-nested | 35.00 |        399.16 | xph     | 91.23% vs html/template |

Apple M4 Pro · PHP 8.6.0 · Node v22.23.1 · Rust 1.100.1 · Blade v13.38.0 · Twig v3.30.0 · MiniJinja 2.24.0 · Inertia 3.11.0 (React 19.3.1) · inertia-laravel-rust 0.1.1 · Go 1.27.5.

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

Every engine's output is checked against Blade's before timing.

[Cold startup, project builds, component/slot rendering, and runtime lookup comparisons](PROJECT.md) (run with `pnpm bench:project`).
