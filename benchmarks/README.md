# xph vs Blade, Twig, MiniJinja and Inertia

Median microseconds per operation; lower is better. Percentages show the fastest engine’s reduction in time relative to each other engine.

## Compilation

### PHP

| Fixture          |     xph | Blade |   Twig | Inertia | Fastest | Less time than others                            |
| ---------------- | ------: | ----: | -----: | ------: | ------- | ------------------------------------------------ |
| static           |  120.90 |  1.69 |  34.85 |   14.42 | Blade   | 98.60% vs xph; 95.15% vs Twig; 88.28% vs Inertia |
| escaped          |  868.80 |  2.70 |  83.14 |   15.20 | Blade   | 99.69% vs xph; 96.76% vs Twig; 82.25% vs Inertia |
| list-100         | 1217.81 |  8.07 | 185.47 |   15.44 | Blade   | 99.34% vs xph; 95.65% vs Twig; 47.73% vs Inertia |
| control-flow-100 | 1110.40 | 10.44 | 248.64 |   16.26 | Blade   | 99.06% vs xph; 95.80% vs Twig; 35.79% vs Inertia |
| dashboard-nested | 1722.26 | 25.86 | 548.34 |   19.56 | Inertia | 98.86% vs xph; 24.34% vs Blade; 96.43% vs Twig   |

### Rust

| Fixture          |     xph | MiniJinja | Fastest   | Less time than others |
| ---------------- | ------: | --------: | --------- | --------------------- |
| static           |  708.12 |      0.24 | MiniJinja | 99.97% vs xph         |
| escaped          |  816.74 |      0.43 | MiniJinja | 99.95% vs xph         |
| list-100         | 1101.95 |      1.11 | MiniJinja | 99.90% vs xph         |
| control-flow-100 | 1094.45 |      1.81 | MiniJinja | 99.83% vs xph         |
| dashboard-nested | 1962.13 |      4.12 | MiniJinja | 99.79% vs xph         |

## Rendering

### PHP

| Fixture          |    xph |  Blade |   Twig | Inertia | Fastest | Less time than others                              |
| ---------------- | -----: | -----: | -----: | ------: | ------- | -------------------------------------------------- |
| static           |   0.16 |   1.44 |   0.78 |    4.90 | xph     | 88.56% vs Blade; 79.00% vs Twig; 96.64% vs Inertia |
| escaped          |   0.64 |   2.06 |   1.40 |    2.65 | xph     | 68.73% vs Blade; 53.99% vs Twig; 75.71% vs Inertia |
| list-100         |  24.70 |  47.94 |  48.83 |   35.54 | xph     | 48.47% vs Blade; 49.41% vs Twig; 30.49% vs Inertia |
| control-flow-100 |  33.27 |  49.89 |  54.66 |   34.23 | xph     | 33.31% vs Blade; 39.14% vs Twig; 2.79% vs Inertia  |
| dashboard-nested | 250.06 | 382.43 | 364.43 |  251.30 | xph     | 34.61% vs Blade; 31.38% vs Twig; 0.49% vs Inertia  |

### Rust

| Fixture          |   xph | MiniJinja | Inertia | Fastest | Less time than others                  |
| ---------------- | ----: | --------: | ------: | ------- | -------------------------------------- |
| static           |  0.02 |      0.17 |   83.93 | xph     | 89.17% vs MiniJinja; 99.98% vs Inertia |
| escaped          |  0.19 |      0.43 |   77.40 | xph     | 56.51% vs MiniJinja; 99.76% vs Inertia |
| list-100         |  3.22 |     18.60 |  174.52 | xph     | 82.69% vs MiniJinja; 98.16% vs Inertia |
| control-flow-100 |  3.37 |     22.83 |  170.38 | xph     | 85.23% vs MiniJinja; 98.02% vs Inertia |
| dashboard-nested | 57.96 |    153.52 |  718.48 | xph     | 62.24% vs MiniJinja; 91.93% vs Inertia |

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
