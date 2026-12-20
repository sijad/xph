# xph vs Blade, Twig, MiniJinja, html/template, Inertia and React

Median microseconds per operation; lower is better. Percentages show the fastest engine’s reduction in time relative to each other engine.

## Compilation

### PHP

| Fixture          |     xph | Blade |   Twig | Inertia | Fastest | Less time than others                            |
| ---------------- | ------: | ----: | -----: | ------: | ------- | ------------------------------------------------ |
| static           |   98.58 |  1.59 |  31.36 |    8.91 | Blade   | 98.39% vs xph; 94.94% vs Twig; 82.20% vs Inertia |
| escaped          |  703.90 |  2.57 |  74.67 |    8.77 | Blade   | 99.63% vs xph; 96.55% vs Twig; 70.65% vs Inertia |
| list-100         |  966.74 |  7.42 | 168.55 |   10.61 | Blade   | 99.23% vs xph; 95.60% vs Twig; 30.11% vs Inertia |
| control-flow-100 |  977.20 |  9.64 | 224.16 |   10.83 | Blade   | 99.01% vs xph; 95.70% vs Twig; 11.01% vs Inertia |
| dashboard-nested | 1505.35 | 23.36 | 500.05 |   15.34 | Inertia | 98.98% vs xph; 34.35% vs Blade; 96.93% vs Twig   |

### Rust

| Fixture          |     xph | MiniJinja | Fastest   | Less time than others |
| ---------------- | ------: | --------: | --------- | --------------------- |
| static           |  510.14 |      0.24 | MiniJinja | 99.95% vs xph         |
| escaped          |  632.53 |      0.40 | MiniJinja | 99.94% vs xph         |
| list-100         |  891.77 |      1.08 | MiniJinja | 99.88% vs xph         |
| control-flow-100 |  880.29 |      1.69 | MiniJinja | 99.81% vs xph         |
| dashboard-nested | 1656.86 |      3.72 | MiniJinja | 99.78% vs xph         |

### Go

| Fixture          |     xph | html/template | Fastest       | Less time than others |
| ---------------- | ------: | ------------: | ------------- | --------------------- |
| static           |  464.69 |          0.90 | html/template | 99.81% vs xph         |
| escaped          |  629.47 |          1.45 | html/template | 99.77% vs xph         |
| list-100         |  841.98 |          3.56 | html/template | 99.58% vs xph         |
| control-flow-100 |  914.43 |          6.18 | html/template | 99.32% vs xph         |
| dashboard-nested | 1750.34 |         11.06 | html/template | 99.37% vs xph         |

### JavaScript

| Fixture          |     xph | React | Fastest | Less time than others |
| ---------------- | ------: | ----: | ------- | --------------------- |
| static           |   52.35 |  8.91 | React   | 82.98% vs xph         |
| escaped          |  541.55 |  8.77 | React   | 98.38% vs xph         |
| list-100         |  735.88 | 10.61 | React   | 98.56% vs xph         |
| control-flow-100 |  820.47 | 10.83 | React   | 98.68% vs xph         |
| dashboard-nested | 1387.32 | 15.34 | React   | 98.89% vs xph         |

## Rendering

### PHP

| Fixture          |    xph |  Blade |   Twig | Inertia | Fastest | Less time than others                              |
| ---------------- | -----: | -----: | -----: | ------: | ------- | -------------------------------------------------- |
| static           |   0.14 |   1.28 |   0.69 |   74.48 | xph     | 88.95% vs Blade; 79.44% vs Twig; 99.81% vs Inertia |
| escaped          |   0.48 |   1.85 |   1.26 |   76.86 | xph     | 74.25% vs Blade; 62.28% vs Twig; 99.38% vs Inertia |
| list-100         |  15.47 |  45.22 |  45.36 |  164.93 | xph     | 65.79% vs Blade; 65.89% vs Twig; 90.62% vs Inertia |
| control-flow-100 |  20.85 |  45.59 |  50.39 |  158.69 | xph     | 54.26% vs Blade; 58.62% vs Twig; 86.86% vs Inertia |
| dashboard-nested | 154.75 | 352.70 | 336.50 |  695.51 | xph     | 56.12% vs Blade; 54.01% vs Twig; 77.75% vs Inertia |

### Rust

| Fixture          |   xph | MiniJinja | Inertia | Fastest | Less time than others                  |
| ---------------- | ----: | --------: | ------: | ------- | -------------------------------------- |
| static           |  0.01 |      0.17 |   82.30 | xph     | 92.87% vs MiniJinja; 99.99% vs Inertia |
| escaped          |  0.19 |      0.39 |   74.34 | xph     | 50.21% vs MiniJinja; 99.74% vs Inertia |
| list-100         |  2.95 |     16.68 |  165.35 | xph     | 82.33% vs MiniJinja; 98.22% vs Inertia |
| control-flow-100 |  3.03 |     20.17 |  162.81 | xph     | 84.99% vs MiniJinja; 98.14% vs Inertia |
| dashboard-nested | 29.80 |    137.99 |  681.98 | xph     | 78.41% vs MiniJinja; 95.63% vs Inertia |

### Go

| Fixture          |   xph | html/template | Inertia | Fastest       | Less time than others                      |
| ---------------- | ----: | ------------: | ------: | ------------- | ------------------------------------------ |
| static           |  0.12 |          0.09 |   88.43 | html/template | 23.90% vs xph; 99.90% vs Inertia           |
| escaped          |  0.12 |          0.92 |   91.58 | xph           | 87.19% vs html/template; 99.87% vs Inertia |
| list-100         |  4.03 |         42.02 |  211.97 | xph           | 90.42% vs html/template; 98.10% vs Inertia |
| control-flow-100 |  4.12 |         93.30 |  210.49 | xph           | 95.58% vs html/template; 98.04% vs Inertia |
| dashboard-nested | 38.55 |        397.77 |  880.44 | xph           | 90.31% vs html/template; 95.62% vs Inertia |

### JavaScript

| Fixture          |    xph |  React | Fastest | Less time than others |
| ---------------- | -----: | -----: | ------- | --------------------- |
| static           |   0.32 |   2.48 | xph     | 87.05% vs React       |
| escaped          |   0.53 |   1.53 | xph     | 65.22% vs React       |
| list-100         |   9.26 |  21.33 | xph     | 56.58% vs React       |
| control-flow-100 |   9.80 |  20.82 | xph     | 52.92% vs React       |
| dashboard-nested | 115.31 | 169.10 | xph     | 31.81% vs React       |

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
