# xph vs Blade, Twig, MiniJinja and Inertia

Median microseconds per operation; lower is better. Percentages show the fastest engine’s reduction in time relative to each other engine.

## Compilation

### PHP

| Fixture          |     xph | Blade |   Twig | Inertia | Fastest | Less time than others                            |
| ---------------- | ------: | ----: | -----: | ------: | ------- | ------------------------------------------------ |
| static           |  114.51 |  1.79 |  35.05 |   13.63 | Blade   | 98.44% vs xph; 94.90% vs Twig; 86.89% vs Inertia |
| escaped          |  804.08 |  2.74 |  83.08 |   12.47 | Blade   | 99.66% vs xph; 96.70% vs Twig; 78.04% vs Inertia |
| list-100         | 1130.94 |  8.00 | 186.10 |   13.24 | Blade   | 99.29% vs xph; 95.70% vs Twig; 39.59% vs Inertia |
| control-flow-100 | 1146.14 | 10.96 | 250.82 |   14.09 | Blade   | 99.04% vs xph; 95.63% vs Twig; 22.18% vs Inertia |
| dashboard-nested | 1758.09 | 25.63 | 541.74 |   18.58 | Inertia | 98.94% vs xph; 27.49% vs Blade; 96.57% vs Twig   |

### Rust

| Fixture          |     xph | MiniJinja | Fastest   | Less time than others |
| ---------------- | ------: | --------: | --------- | --------------------- |
| static           |  630.45 |      0.30 | MiniJinja | 99.95% vs xph         |
| escaped          |  697.64 |      0.52 | MiniJinja | 99.93% vs xph         |
| list-100         | 1023.64 |      1.28 | MiniJinja | 99.87% vs xph         |
| control-flow-100 | 1045.83 |      1.76 | MiniJinja | 99.83% vs xph         |
| dashboard-nested | 2013.75 |      3.91 | MiniJinja | 99.81% vs xph         |

## Rendering

### PHP

| Fixture          |    xph |  Blade |   Twig | Inertia | Fastest | Less time than others                              |
| ---------------- | -----: | -----: | -----: | ------: | ------- | -------------------------------------------------- |
| static           |   0.16 |   1.45 |   0.76 |    4.41 | xph     | 89.16% vs Blade; 79.39% vs Twig; 96.43% vs Inertia |
| escaped          |   0.63 |   1.99 |   1.37 |    2.54 | xph     | 68.65% vs Blade; 54.43% vs Twig; 75.42% vs Inertia |
| list-100         |  24.57 |  48.59 |  48.29 |   34.23 | xph     | 49.44% vs Blade; 49.12% vs Twig; 28.22% vs Inertia |
| control-flow-100 |  33.90 |  49.89 |  54.94 |   33.90 | xph     | 32.06% vs Blade; 38.30% vs Twig; 0.01% vs Inertia  |
| dashboard-nested | 251.15 | 384.22 | 369.32 |  252.68 | xph     | 34.63% vs Blade; 32.00% vs Twig; 0.61% vs Inertia  |

### Rust

| Fixture          |   xph | MiniJinja | Inertia | Fastest | Less time than others                  |
| ---------------- | ----: | --------: | ------: | ------- | -------------------------------------- |
| static           |  0.02 |      0.18 |   85.25 | xph     | 89.60% vs MiniJinja; 99.98% vs Inertia |
| escaped          |  0.21 |      0.45 |   77.19 | xph     | 54.31% vs MiniJinja; 99.73% vs Inertia |
| list-100         |  3.12 |     18.58 |  176.05 | xph     | 83.23% vs MiniJinja; 98.23% vs Inertia |
| control-flow-100 |  3.16 |     22.64 |  172.95 | xph     | 86.03% vs MiniJinja; 98.17% vs Inertia |
| dashboard-nested | 57.20 |    152.04 |  707.68 | xph     | 62.38% vs MiniJinja; 91.92% vs Inertia |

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
