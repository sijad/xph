# Islands kitchen sink

Every island feature on one page: the four frameworks, each `client:*` directive,
fallbacks, data and errors. Each card says what to expect and shows whether its
island is waiting, mounted or failed.

From the repository root, run `pnpm build` once. Then, in this directory:

```sh
pnpm start # http://localhost:8080
```

`pnpm test:e2e`, in the repository root, checks the same page in Google Chrome.
When you add a card, add what it should do to `e2e/kitchen.test.ts`.
