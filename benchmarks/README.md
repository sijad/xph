# xph vs Blade, Twig, MiniJinja, html/template and Inertia

Median microseconds per operation; lower is better. Percentages show the fastest engine’s reduction in time relative to each other engine.

## Compilation

### PHP

| Fixture          |     xph | Blade |   Twig | Inertia | Fastest | Less time than others                            |
| ---------------- | ------: | ----: | -----: | ------: | ------- | ------------------------------------------------ |
| static           |  100.54 |  1.91 |  36.79 |   10.09 | Blade   | 98.10% vs xph; 94.81% vs Twig; 81.10% vs Inertia |
| escaped          |  798.10 |  2.83 |  83.13 |   10.39 | Blade   | 99.65% vs xph; 96.60% vs Twig; 72.76% vs Inertia |
| list-100         | 1211.98 |  8.21 | 183.86 |   11.23 | Blade   | 99.32% vs xph; 95.53% vs Twig; 26.83% vs Inertia |
| control-flow-100 | 1045.52 | 10.54 | 247.74 |   11.45 | Blade   | 98.99% vs xph; 95.75% vs Twig; 7.94% vs Inertia  |
| dashboard-nested | 1567.83 | 25.29 | 539.23 |   15.86 | Inertia | 98.99% vs xph; 37.29% vs Blade; 97.06% vs Twig   |

### Rust

| Fixture          |     xph | MiniJinja | Fastest   | Less time than others |
| ---------------- | ------: | --------: | --------- | --------------------- |
| static           |  527.25 |      0.24 | MiniJinja | 99.95% vs xph         |
| escaped          |  721.28 |      0.43 | MiniJinja | 99.94% vs xph         |
| list-100         | 1126.87 |      1.14 | MiniJinja | 99.90% vs xph         |
| control-flow-100 | 1028.47 |      1.95 | MiniJinja | 99.81% vs xph         |
| dashboard-nested | 1799.41 |      4.00 | MiniJinja | 99.78% vs xph         |

### Go

| Fixture          |     xph | html/template | Fastest       | Less time than others |
| ---------------- | ------: | ------------: | ------------- | --------------------- |
| static           |  477.16 |          0.98 | html/template | 99.80% vs xph         |
| escaped          |  737.52 |          1.56 | html/template | 99.79% vs xph         |
| list-100         | 1109.04 |          4.93 | html/template | 99.56% vs xph         |
| control-flow-100 | 1006.70 |          7.53 | html/template | 99.25% vs xph         |
| dashboard-nested | 1827.59 |         12.17 | html/template | 99.33% vs xph         |

## Rendering

### PHP

| Fixture          |    xph |  Blade |   Twig | Inertia | Fastest | Less time than others                              |
| ---------------- | -----: | -----: | -----: | ------: | ------- | -------------------------------------------------- |
| static           |   0.15 |   1.43 |   0.76 |   83.87 | xph     | 89.46% vs Blade; 80.12% vs Twig; 99.82% vs Inertia |
| escaped          |   0.49 |   2.00 |   1.36 |   77.27 | xph     | 75.61% vs Blade; 64.10% vs Twig; 99.37% vs Inertia |
| list-100         |  16.45 |  48.24 |  48.38 |  164.01 | xph     | 65.90% vs Blade; 66.00% vs Twig; 89.97% vs Inertia |
| control-flow-100 |  22.95 |  49.02 |  53.47 |  170.23 | xph     | 53.19% vs Blade; 57.08% vs Twig; 86.52% vs Inertia |
| dashboard-nested | 168.27 | 378.37 | 362.60 |  709.73 | xph     | 55.53% vs Blade; 53.59% vs Twig; 76.29% vs Inertia |

### Rust

| Fixture          |   xph | MiniJinja | Inertia | Fastest | Less time than others                  |
| ---------------- | ----: | --------: | ------: | ------- | -------------------------------------- |
| static           |  0.02 |      0.19 |   91.42 | xph     | 90.74% vs MiniJinja; 99.98% vs Inertia |
| escaped          |  0.20 |      0.41 |   79.03 | xph     | 49.85% vs MiniJinja; 99.74% vs Inertia |
| list-100         |  3.15 |     18.08 |  176.30 | xph     | 82.57% vs MiniJinja; 98.21% vs Inertia |
| control-flow-100 |  3.10 |     22.21 |  177.77 | xph     | 86.05% vs MiniJinja; 98.26% vs Inertia |
| dashboard-nested | 32.21 |    147.75 |  735.48 | xph     | 78.20% vs MiniJinja; 95.62% vs Inertia |

### Go

| Fixture          |   xph | html/template | Inertia | Fastest | Less time than others                      |
| ---------------- | ----: | ------------: | ------: | ------- | ------------------------------------------ |
| static           |  0.03 |          0.09 |   97.94 | xph     | 64.20% vs html/template; 99.97% vs Inertia |
| escaped          |  0.29 |          0.75 |   97.20 | xph     | 61.06% vs html/template; 99.70% vs Inertia |
| list-100         |  4.34 |         46.32 |  233.20 | xph     | 90.64% vs html/template; 98.14% vs Inertia |
| control-flow-100 |  4.37 |        102.71 |  237.17 | xph     | 95.75% vs html/template; 98.16% vs Inertia |
| dashboard-nested | 40.23 |        431.77 |  956.93 | xph     | 90.68% vs html/template; 95.80% vs Inertia |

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

Every engine's output is checked against Blade's before timing.

[Cold startup, project builds, component/slot rendering, and runtime lookup comparisons](PROJECT.md) (run with `pnpm bench:project`).
