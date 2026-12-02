# xph vs Blade, Twig, MiniJinja and Inertia

Median microseconds per operation; lower is better. Percentages show the fastest engine’s reduction in time relative to each other engine.

## Compilation

### PHP

| Fixture          |     xph | Blade |   Twig | Inertia | Fastest | Less time than others                            |
| ---------------- | ------: | ----: | -----: | ------: | ------- | ------------------------------------------------ |
| static           |  716.50 |  1.70 |  35.74 |  192.52 | Blade   | 99.76% vs xph; 95.23% vs Twig; 99.11% vs Inertia |
| escaped          |  990.81 |  2.91 |  85.35 |  268.28 | Blade   | 99.71% vs xph; 96.59% vs Twig; 98.92% vs Inertia |
| list-100         | 1358.38 |  8.38 | 189.22 |  300.37 | Blade   | 99.38% vs xph; 95.57% vs Twig; 97.21% vs Inertia |
| control-flow-100 | 1400.46 | 10.84 | 248.85 |  297.38 | Blade   | 99.23% vs xph; 95.64% vs Twig; 96.36% vs Inertia |
| dashboard-nested | 2078.23 | 26.37 | 565.25 |  372.30 | Blade   | 98.73% vs xph; 95.33% vs Twig; 92.92% vs Inertia |

### Rust

| Fixture          |     xph | MiniJinja | Fastest   | Less time than others |
| ---------------- | ------: | --------: | --------- | --------------------- |
| static           |  673.94 |      0.29 | MiniJinja | 99.96% vs xph         |
| escaped          |  859.24 |      0.50 | MiniJinja | 99.94% vs xph         |
| list-100         | 1234.14 |      1.28 | MiniJinja | 99.90% vs xph         |
| control-flow-100 | 1147.44 |      2.02 | MiniJinja | 99.82% vs xph         |
| dashboard-nested | 2023.75 |      4.33 | MiniJinja | 99.79% vs xph         |

## Rendering

### PHP

| Fixture          |    xph |  Blade |   Twig | Inertia | Fastest | Less time than others                              |
| ---------------- | -----: | -----: | -----: | ------: | ------- | -------------------------------------------------- |
| static           |   0.16 |   1.48 |   0.79 |    5.11 | xph     | 89.15% vs Blade; 79.69% vs Twig; 96.85% vs Inertia |
| escaped          |   0.65 |   2.10 |   1.44 |    3.16 | xph     | 68.77% vs Blade; 54.51% vs Twig; 79.29% vs Inertia |
| list-100         |  25.37 |  49.38 |  50.39 |   38.39 | xph     | 48.62% vs Blade; 49.66% vs Twig; 33.92% vs Inertia |
| control-flow-100 |  34.31 |  49.97 |  55.38 |   37.08 | xph     | 31.34% vs Blade; 38.05% vs Twig; 7.49% vs Inertia  |
| dashboard-nested | 259.88 | 399.33 | 380.46 |  263.04 | xph     | 34.92% vs Blade; 31.69% vs Twig; 1.20% vs Inertia  |

### Rust

| Fixture          |   xph | MiniJinja | Inertia | Fastest | Less time than others                  |
| ---------------- | ----: | --------: | ------: | ------- | -------------------------------------- |
| static           |  0.02 |      0.17 |   86.91 | xph     | 88.96% vs MiniJinja; 99.98% vs Inertia |
| escaped          |  0.22 |      0.47 |   82.22 | xph     | 53.13% vs MiniJinja; 99.73% vs Inertia |
| list-100         |  3.24 |     19.07 |  191.73 | xph     | 83.00% vs MiniJinja; 98.31% vs Inertia |
| control-flow-100 |  3.43 |     23.53 |  186.46 | xph     | 85.40% vs MiniJinja; 98.16% vs Inertia |
| dashboard-nested | 56.98 |    154.12 |  753.39 | xph     | 63.03% vs MiniJinja; 92.44% vs Inertia |

Apple M4 Pro · PHP 8.6.0 · Node v22.23.1 · Rust 1.100.1 · Blade v13.38.0 · Twig v3.30.0 · MiniJinja 2.24.0 · Inertia 3.11.0 (React 19.3.1) · inertia-laravel-rust 0.1.1.

[Raw results](results.json)

Compilation includes xph's TypeScript checks; rendering uses warm caches and OPcache with debug instrumentation disabled.

Inertia uses the React adapter with server-side rendering. Its compilation is esbuild's JSX transform, without type checks. Its rendering is in-process: Inertia's SSR render function and React's `renderToString` in Node, using React's production build, the way an Inertia SSR server renders each request. It includes Inertia's page JSON in the output but excludes the HTTP request Laravel makes to the SSR server.

The Rust tables are for [Laravel for Rust](https://github.com/laravel/laravel-rust):

- xph uses the Rust target, rendering typed props in a release build. Its compilation is xph's code generation with TypeScript checks; `rustc` compiles the generated modules once per build and is not included.
- MiniJinja is Laravel for Rust's default HTML view engine, configured as Laravel configures it: HTML auto-escaping with Laravel's escaper and formatter, and semi-strict undefined values. Templates are compiled once and rendered with a prepared context.
- Inertia is `inertia-laravel-rust`, the adapter Laravel for Rust uses, with server-side rendering: each render builds the page, posts it to Inertia's Node SSR server for the same React pages over localhost HTTP, and renders the default root view around the result. It has no compilation step of its own.

Every engine's output is checked against Blade's before timing.

[Cold startup, project builds, component/slot rendering, and runtime lookup comparisons](PROJECT.md) (run with `pnpm bench:project`).
