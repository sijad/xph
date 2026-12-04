# Project benchmarks

## Cold processes

| Operation           | Median µs/op |
| ------------------- | -----------: |
| compiler-process    |    234163.79 |
| build-process       |    263384.17 |
| php-request-process |     47710.37 |

## Builds

| Operation         | Median µs/op |
| ----------------- | -----------: |
| full-build        |     13674.79 |
| noop-rebuild      |      6559.08 |
| leaf-edit-rebuild |     10158.06 |

## Rendering

| Operation            | Median µs/op |
| -------------------- | -----------: |
| components-and-slots |       149.19 |
| configure-and-render |       148.68 |
| renderer-and-assets  |       149.80 |

## Runtime membership lookups

| Literal list       | in_array µs/op | isset µs/op |
| ------------------ | -------------: | ----------: |
| boolean-attributes |         0.0187 |      0.0225 |
| url-attributes     |         0.0193 |      0.0229 |
| url-lists          |         0.0188 |      0.0225 |
| unsafe-tags        |         0.0172 |      0.0206 |
| unsafe-schemes     |         0.0203 |      0.0240 |
| asset-types        |         0.0168 |      0.0202 |

Five components render 100 cards with nested component calls, default slots, numeric attributes, and escaped text. Renderer measurements include dependency asset collection and stylesheet emission. Builds include output writes and PHP syntax checks for every component. Leaf edits include the source write; unchanged importers are reused. Cold timings include process startup and module loading; filesystem caches may be warm. PHP CLI OPcache is enabled but its cache is not shared between processes. These are CLI request proxies, not HTTP/FPM latency measurements.

Apple M4 Pro · PHP 8.6.0 · Node v22.23.1.

Run with `pnpm bench:project`. Control counts with `BENCH_SAMPLES`, `BENCH_PROJECT_ITERATIONS`, and `BENCH_RENDERS`.

[Raw results](project-results.json)
