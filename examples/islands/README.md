# Islands kitchen sink

Every island feature on one page, with Tailwind CSS in the template and in the islands.
`Case.xph` and the React counter use CSS Modules. Each card says what to expect.

From the repository root, run `pnpm build` once. Then, in this directory:

```sh
pnpm dev # http://localhost:8080
```

Edit an island to see it update in place.

`pnpm test:e2e`, in the repository root, checks the same page in Google Chrome.
When you add a card, add what it should do to `e2e/kitchen.test.ts`.
