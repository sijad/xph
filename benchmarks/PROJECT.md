# Project benchmarks

## Cold processes

| Operation           | Median µs/op |
| ------------------- | -----------: |
| compiler-process    |    229883.88 |
| build-process       |    262367.46 |
| php-request-process |     46168.17 |

## Builds

| Operation         | Median µs/op |
| ----------------- | -----------: |
| full-build        |     13902.76 |
| noop-rebuild      |      7310.56 |
| leaf-edit-rebuild |      9431.42 |

## Rendering

| Operation            | Median µs/op |
| -------------------- | -----------: |
| components-and-slots |       144.85 |
| configure-and-render |       146.77 |
| renderer-and-assets  |       146.95 |

## Runtime membership lookups

| Literal list       | in_array µs/op | isset µs/op |
| ------------------ | -------------: | ----------: |
| boolean-attributes |         0.0184 |      0.0221 |
| url-attributes     |         0.0193 |      0.0230 |
| url-lists          |         0.0188 |      0.0227 |
| unsafe-tags        |         0.0171 |      0.0208 |
| unsafe-schemes     |         0.0206 |      0.0242 |
| asset-types        |         0.0167 |      0.0201 |

Five components render 100 cards with nested component calls, default slots, numeric attributes, and escaped text. Renderer measurements include dependency asset collection and stylesheet emission. Builds include output writes and PHP syntax checks for every component. Leaf edits include the source write; unchanged importers are reused. Cold timings include process startup and module loading; filesystem caches may be warm. PHP CLI OPcache is enabled but its cache is not shared between processes. These are CLI request proxies, not HTTP/FPM latency measurements.

Apple M4 Pro · PHP 8.6.0 · Node v22.23.1.

Run with `pnpm bench:project`. Control counts with `BENCH_SAMPLES`, `BENCH_PROJECT_ITERATIONS`, and `BENCH_RENDERS`.

[Raw results](project-results.json)
