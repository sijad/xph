# xph vs Blade, Twig, MiniJinja and Inertia

Median microseconds per operation; lower is better. Percentages show the fastest engine’s reduction in time relative to each other engine.

## Compilation

### PHP

| Fixture          |     xph | Blade |   Twig | Inertia | Fastest | Less time than others                            |
| ---------------- | ------: | ----: | -----: | ------: | ------- | ------------------------------------------------ |
| static           |  810.45 |  1.73 |  34.99 |   13.76 | Blade   | 99.79% vs xph; 95.07% vs Twig; 87.46% vs Inertia |
| escaped          |  850.73 |  2.70 |  83.10 |   12.72 | Blade   | 99.68% vs xph; 96.75% vs Twig; 78.77% vs Inertia |
| list-100         | 1236.68 |  7.89 | 183.50 |   15.08 | Blade   | 99.36% vs xph; 95.70% vs Twig; 47.64% vs Inertia |
| control-flow-100 | 1207.27 | 10.49 | 246.70 |   13.64 | Blade   | 99.13% vs xph; 95.75% vs Twig; 23.08% vs Inertia |
| dashboard-nested | 1801.01 | 25.58 | 540.76 |   20.90 | Inertia | 98.84% vs xph; 18.29% vs Blade; 96.14% vs Twig   |

### Rust

| Fixture          |     xph | MiniJinja | Fastest   | Less time than others |
| ---------------- | ------: | --------: | --------- | --------------------- |
| static           |  721.96 |      0.23 | MiniJinja | 99.97% vs xph         |
| escaped          |  726.56 |      0.39 | MiniJinja | 99.95% vs xph         |
| list-100         | 1049.07 |      1.14 | MiniJinja | 99.89% vs xph         |
| control-flow-100 | 1056.46 |      1.76 | MiniJinja | 99.83% vs xph         |
| dashboard-nested | 2028.11 |      4.06 | MiniJinja | 99.80% vs xph         |

## Rendering

### PHP

| Fixture          |    xph |  Blade |   Twig | Inertia | Fastest | Less time than others                              |
| ---------------- | -----: | -----: | -----: | ------: | ------- | -------------------------------------------------- |
| static           |   0.17 |   1.48 |   0.81 |    4.47 | xph     | 88.57% vs Blade; 79.06% vs Twig; 96.22% vs Inertia |
| escaped          |   0.63 |   2.05 |   1.41 |    2.53 | xph     | 69.17% vs Blade; 55.19% vs Twig; 75.02% vs Inertia |
| list-100         |  24.33 |  47.88 |  49.31 |   35.09 | xph     | 49.18% vs Blade; 50.65% vs Twig; 30.65% vs Inertia |
| control-flow-100 |  33.29 |  49.66 |  55.25 |   34.85 | xph     | 32.97% vs Blade; 39.76% vs Twig; 4.48% vs Inertia  |
| dashboard-nested | 248.20 | 382.14 | 364.87 |  258.95 | xph     | 35.05% vs Blade; 31.98% vs Twig; 4.15% vs Inertia  |

### Rust

| Fixture          |   xph | MiniJinja | Inertia | Fastest | Less time than others                  |
| ---------------- | ----: | --------: | ------: | ------- | -------------------------------------- |
| static           |  0.01 |      0.16 |   82.77 | xph     | 91.18% vs MiniJinja; 99.98% vs Inertia |
| escaped          |  0.19 |      0.38 |   75.27 | xph     | 49.59% vs MiniJinja; 99.74% vs Inertia |
| list-100         |  3.14 |     18.39 |  172.63 | xph     | 82.92% vs MiniJinja; 98.18% vs Inertia |
| control-flow-100 |  3.30 |     22.61 |  164.74 | xph     | 85.40% vs MiniJinja; 98.00% vs Inertia |
| dashboard-nested | 57.18 |    152.32 |  701.85 | xph     | 62.46% vs MiniJinja; 91.85% vs Inertia |

Apple M4 Pro · PHP 8.6.0 · Node v22.23.1 · Rust 1.100.1 · Blade v13.38.0 · Twig v3.30.0 · MiniJinja 2.24.0 · Inertia 3.11.0 (React 19.3.1) · inertia-laravel-rust 0.1.1.

[Raw results](results.json)

Compilation includes xph's TypeScript checks; rendering uses warm caches and OPcache with debug instrumentation disabled.

Inertia uses the React adapter with server-side rendering. Its compilation is oxc's JSX transform, without type checks. Its rendering is in-process: Inertia's SSR render function and React's `renderToString` in Node, using React's production build, the way an Inertia SSR server renders each request. It includes Inertia's page JSON in the output but excludes the HTTP request Laravel makes to the SSR server.

The Rust tables are for [Laravel for Rust](https://github.com/laravel/laravel-rust):

- xph uses the Rust target, rendering typed props in a release build. Its compilation is xph's code generation with TypeScript checks; `rustc` compiles the generated modules once per build and is not included.
- MiniJinja is Laravel for Rust's default HTML view engine, configured as Laravel configures it: HTML auto-escaping with Laravel's escaper and formatter, and semi-strict undefined values. Templates are compiled once and rendered with a prepared context.
- Inertia is `inertia-laravel-rust`, the adapter Laravel for Rust uses, with server-side rendering: each render builds the page, posts it to Inertia's Node SSR server for the same React pages over localhost HTTP, and renders the default root view around the result. It has no compilation step of its own.

Every engine's output is checked against Blade's before timing.

[Cold startup, project builds, component/slot rendering, and runtime lookup comparisons](PROJECT.md) (run with `pnpm bench:project`).
