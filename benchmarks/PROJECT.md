# Project benchmarks

## Cold processes

| Operation           | Median µs/op |
| ------------------- | -----------: |
| compiler-process    |    232112.29 |
| build-process       |    258959.71 |
| php-request-process |     44569.58 |

## Builds

| Operation         | Median µs/op |
| ----------------- | -----------: |
| full-build        |     13235.58 |
| noop-rebuild      |      6181.28 |
| leaf-edit-rebuild |      8396.67 |

## Rendering

| Operation            | Median µs/op |
| -------------------- | -----------: |
| components-and-slots |       145.14 |
| configure-and-render |       147.93 |
| renderer-and-assets  |       148.00 |

## Runtime membership lookups

| Literal list       | in_array µs/op | isset µs/op |
| ------------------ | -------------: | ----------: |
| boolean-attributes |         0.0187 |      0.0225 |
| url-attributes     |         0.0191 |      0.0228 |
| url-lists          |         0.0186 |      0.0223 |
| unsafe-tags        |         0.0170 |      0.0209 |
| unsafe-schemes     |         0.0203 |      0.0240 |
| asset-types        |         0.0166 |      0.0199 |

Five components render 100 cards with nested component calls, default slots, numeric attributes, and escaped text. Renderer measurements include dependency asset collection and stylesheet emission. Builds include output writes and PHP syntax checks for every component. Leaf edits include the source write; unchanged importers are reused. Cold timings include process startup and module loading; filesystem caches may be warm. PHP CLI OPcache is enabled but its cache is not shared between processes. These are CLI request proxies, not HTTP/FPM latency measurements.

Apple M4 Pro · PHP 8.6.0 · Node v22.23.1.

Run with `pnpm bench:project`. Control counts with `BENCH_SAMPLES`, `BENCH_PROJECT_ITERATIONS`, and `BENCH_RENDERS`.

[Raw results](project-results.json)
