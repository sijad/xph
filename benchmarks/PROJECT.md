# Project benchmarks

## Cold processes

| Operation           | Median µs/op |
| ------------------- | -----------: |
| compiler-process    |    109937.37 |
| build-process       |    119579.08 |
| php-request-process |     46499.29 |

## Builds

| Operation         | Median µs/op |
| ----------------- | -----------: |
| full-build        |     10215.00 |
| noop-rebuild      |      6013.46 |
| leaf-edit-rebuild |      8414.54 |

## Rendering

| Operation            | Median µs/op |
| -------------------- | -----------: |
| components-and-slots |       103.16 |
| configure-and-render |       104.97 |
| renderer-and-assets  |       104.76 |

## Runtime membership lookups

| Literal list       | in_array µs/op | isset µs/op |
| ------------------ | -------------: | ----------: |
| boolean-attributes |         0.0186 |      0.0224 |
| url-attributes     |         0.0192 |      0.0236 |
| url-lists          |         0.0189 |      0.0237 |
| unsafe-tags        |         0.0174 |      0.0207 |
| unsafe-schemes     |         0.0213 |      0.0242 |
| asset-types        |         0.0175 |      0.0214 |

Five components render 100 cards with nested component calls, default slots, numeric attributes, and escaped text. Renderer measurements include dependency asset collection and stylesheet emission. Builds include output writes and PHP syntax checks for every component. Leaf edits include the source write; unchanged importers are reused. Cold timings include process startup and module loading; filesystem caches may be warm. PHP CLI OPcache is enabled but its cache is not shared between processes. These are CLI request proxies, not HTTP/FPM latency measurements.

Apple M4 Pro · PHP 8.6.0 · Node v22.23.1.

Run with `pnpm bench:project`. Control counts with `BENCH_SAMPLES`, `BENCH_PROJECT_ITERATIONS`, and `BENCH_RENDERS`.

[Raw results](project-results.json)
