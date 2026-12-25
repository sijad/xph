# xph vs Astro on Cloudflare Workers

Production builds of the same four pages: a static page, a dynamic route, a list of 100 components, and a dashboard of nested components. Each one uses a layout with a slot and scoped styles, and builds its data on every request, as if it came from a database. [Sources](cloudflare)

Before timing, the pages' HTML is compared. It is the same except for spacing, how characters are escaped, and scoped styles: Astro puts the stylesheet in the page, and xph links to it. Astro uses its Cloudflare adapter's defaults, and the Rust Worker the build settings of the `cloudflare-rust` template.

## On Cloudflare

CPU time per request in microseconds, as Cloudflare measured it; lower is better. Run with `pnpm bench:cloudflare:live`.

### Median

| Page             | xph (Rust) | xph (JavaScript) | Astro |
| ---------------- | ---------: | ---------------: | ----: |
| static           |        384 |              311 |   839 |
| dynamic          |        387 |              298 |   793 |
| list-100         |        382 |              476 |   966 |
| dashboard-nested |        665 |            1,347 | 2,771 |

### Mean

The mean includes the slow first requests of every new instance of a Worker.

| Page             | xph (Rust) | xph (JavaScript) | Astro |
| ---------------- | ---------: | ---------------: | ----: |
| static           |        412 |              326 |   945 |
| dynamic          |        395 |              293 |   933 |
| list-100         |        405 |              545 | 1,375 |
| dashboard-nested |        694 |            1,642 | 3,224 |

### 99th percentile

| Page             | xph (Rust) | xph (JavaScript) |  Astro |
| ---------------- | ---------: | ---------------: | -----: |
| static           |      2,013 |            1,096 |  2,754 |
| dynamic          |        643 |              472 |  2,636 |
| list-100         |        862 |            2,632 |  3,317 |
| dashboard-nested |      1,122 |            5,873 | 15,236 |

Measured on 2026-12-22 from EVN · Astro 7.5.3 · @astrojs/cloudflare 15.0.0 · Rust 1.100.1. [Raw results](cloudflare-live-results.json)

- Each Worker got 150 requests per page, one every 300 ms, taking turns with the others. This is light traffic, like a small site's. V8 probably optimizes the code less than under the constant load of the local benchmark.
- The numbers come from Cloudflare's analytics, which sample requests, so expect them to vary between runs.
- Astro runs without its adapter's KV and Images bindings, which these pages don't use.

### Run it yourself

It runs in your own Cloudflare account, and the Free plan is enough. Log in once with `npx wrangler login`, or set `CLOUDFLARE_API_TOKEN` to a token that can edit Workers and read account analytics. The script shows the account and asks before it deploys three temporary Workers to your workers.dev subdomain. It sends them about 1,800 requests, reads their CPU time and deletes them. With several accounts, choose one with `CLOUDFLARE_ACCOUNT_ID`.

## On one machine

The same builds, served by [workerd](https://github.com/cloudflare/workerd), the runtime of Cloudflare Workers, under constant load. Run with `pnpm bench:cloudflare`; it needs no account.

### CPU time per request

Median microseconds; lower is better.

| Page             | xph (Rust) | xph (JavaScript) | Astro |
| ---------------- | ---------: | ---------------: | ----: |
| static           |       38.5 |             32.5 |  86.5 |
| dynamic          |       38.4 |             32.1 |  90.6 |
| list-100         |       49.1 |             53.9 | 175.4 |
| dashboard-nested |      152.3 |            235.8 | 771.9 |

A Worker that only returns a constant string takes 25.8 µs, so that much of every number is workerd and HTTP.

### Requests per second

| Page             | xph (Rust) | xph (JavaScript) |  Astro |
| ---------------- | ---------: | ---------------: | -----: |
| static           |     25,991 |           30,991 | 12,215 |
| dynamic          |     26,056 |           31,538 | 11,910 |
| list-100         |     20,385 |           18,741 |  6,056 |
| dashboard-nested |      6,594 |            4,326 |  1,425 |

### The Worker

| Worker                  | xph (Rust) | xph (JavaScript) |   Astro |
| ----------------------- | ---------: | ---------------: | ------: |
| Size                    |     324 KB |            39 KB |  510 KB |
| Size, gzipped           |     106 KB |            10 KB |  144 KB |
| Start to first response |    17.1 ms |          13.7 ms | 25.5 ms |

The Worker that only returns a string starts in 12.3 ms.

Apple M4 Pro · workerd 1.20261223.1 · Astro 7.5.3 · @astrojs/cloudflare 15.0.0 · Rust 1.101.0. [Raw results](cloudflare-results.json)

- CPU time is what the workerd process used, divided by the requests it answered: 3 samples of 1 s with 32 connections, one Worker at a time. A Worker's isolate runs on one thread, so requests per second follow from it.
- The dashboard is about 48 KB of HTML.
