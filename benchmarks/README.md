# xph vs Blade, Twig, MiniJinja, html/template and Inertia

Median microseconds per operation; lower is better. Percentages show the fastest engine’s reduction in time relative to each other engine.

## Compilation

### PHP

| Fixture          |     xph | Blade |   Twig | Inertia | Fastest | Less time than others                            |
| ---------------- | ------: | ----: | -----: | ------: | ------- | ------------------------------------------------ |
| static           |  107.14 |  1.74 |  34.27 |   10.04 | Blade   | 98.37% vs xph; 94.92% vs Twig; 82.65% vs Inertia |
| escaped          |  835.77 |  2.74 |  82.59 |   11.34 | Blade   | 99.67% vs xph; 96.68% vs Twig; 75.81% vs Inertia |
| list-100         | 1190.28 |  8.22 | 184.03 |   17.08 | Blade   | 99.31% vs xph; 95.53% vs Twig; 51.84% vs Inertia |
| control-flow-100 | 1046.40 | 10.65 | 246.12 |   15.86 | Blade   | 98.98% vs xph; 95.67% vs Twig; 32.90% vs Inertia |
| dashboard-nested | 1739.87 | 25.70 | 540.43 |   18.20 | Inertia | 98.95% vs xph; 29.17% vs Blade; 96.63% vs Twig   |

### Rust

| Fixture          |     xph | MiniJinja | Fastest   | Less time than others |
| ---------------- | ------: | --------: | --------- | --------------------- |
| static           |  615.24 |      0.28 | MiniJinja | 99.96% vs xph         |
| escaped          |  701.43 |      0.42 | MiniJinja | 99.94% vs xph         |
| list-100         |  975.44 |      1.16 | MiniJinja | 99.88% vs xph         |
| control-flow-100 | 1073.87 |      1.85 | MiniJinja | 99.83% vs xph         |
| dashboard-nested | 1948.66 |      4.19 | MiniJinja | 99.78% vs xph         |

### Go

| Fixture          |     xph | html/template | Fastest       | Less time than others |
| ---------------- | ------: | ------------: | ------------- | --------------------- |
| static           |  521.53 |          1.87 | html/template | 99.64% vs xph         |
| escaped          |  695.10 |          2.26 | html/template | 99.68% vs xph         |
| list-100         | 1054.65 |          2.60 | html/template | 99.75% vs xph         |
| control-flow-100 | 1032.81 |          3.98 | html/template | 99.62% vs xph         |
| dashboard-nested | 1907.36 |          9.26 | html/template | 99.51% vs xph         |

## Rendering

### PHP

| Fixture          |    xph |  Blade |   Twig | Inertia | Fastest | Less time than others                              |
| ---------------- | -----: | -----: | -----: | ------: | ------- | -------------------------------------------------- |
| static           |   0.16 |   1.43 |   0.76 |   79.94 | xph     | 89.01% vs Blade; 79.35% vs Twig; 99.80% vs Inertia |
| escaped          |   0.50 |   2.05 |   1.37 |   73.03 | xph     | 75.44% vs Blade; 63.30% vs Twig; 99.31% vs Inertia |
| list-100         |  16.64 |  47.85 |  48.37 |  163.76 | xph     | 65.22% vs Blade; 65.59% vs Twig; 89.84% vs Inertia |
| control-flow-100 |  23.04 |  49.53 |  54.63 |  160.85 | xph     | 53.48% vs Blade; 57.82% vs Twig; 85.68% vs Inertia |
| dashboard-nested | 171.61 | 385.53 | 369.18 |  732.67 | xph     | 55.49% vs Blade; 53.52% vs Twig; 76.58% vs Inertia |

### Rust

| Fixture          |   xph | MiniJinja | Inertia | Fastest | Less time than others                  |
| ---------------- | ----: | --------: | ------: | ------- | -------------------------------------- |
| static           |  0.02 |      0.18 |   84.69 | xph     | 89.98% vs MiniJinja; 99.98% vs Inertia |
| escaped          |  0.22 |      0.44 |   76.71 | xph     | 51.04% vs MiniJinja; 99.72% vs Inertia |
| list-100         |  3.20 |     18.24 |  171.77 | xph     | 82.45% vs MiniJinja; 98.14% vs Inertia |
| control-flow-100 |  3.40 |     22.18 |  174.38 | xph     | 84.66% vs MiniJinja; 98.05% vs Inertia |
| dashboard-nested | 33.57 |    152.33 |  725.78 | xph     | 77.96% vs MiniJinja; 95.38% vs Inertia |

### Go

| Fixture          |   xph | html/template | Fastest | Less time than others   |
| ---------------- | ----: | ------------: | ------- | ----------------------- |
| static           |  0.07 |          0.09 | xph     | 21.88% vs html/template |
| escaped          |  0.21 |          1.23 | xph     | 83.07% vs html/template |
| list-100         |  3.88 |         42.77 | xph     | 90.94% vs html/template |
| control-flow-100 |  3.85 |         94.38 | xph     | 95.92% vs html/template |
| dashboard-nested | 36.95 |        410.21 | xph     | 90.99% vs html/template |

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
