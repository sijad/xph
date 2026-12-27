# Compiler fixtures

Generated from `source` with xph commit `91f198f`. After building the sibling `../xph` checkout,
refresh them from the repository root:

```sh
node tests/fixtures/build.mjs
```

Pass the path to another xph's `dist/index.js` to use that instead. Then update the commit above
and run `composer test`.

`server-error` is not refreshed by the script: it is `component.xph` compiled with `compile()`,
`target: 'php'`, `debug: true` and `scopeId: 'component'`, with a hand-written `manifest.php`.
