# Compiler fixtures

Generated with xph commit `91f198f` from the sibling `../xph` checkout.
`source/resources` contains the inputs; `debug` and `production` contain the real
compiler output. `runtime.php` is the unmodified upstream runtime, shared by both
builds, linked into the temporary directories PHPUnit copies them to. The upstream MIT
license is included in `LICENSE`.

Normal tests need only PHP and Composer. To refresh these fixtures after building
the sibling compiler, run this from the repository root (Node is needed only for
this maintenance step):

```sh
node tests/fixtures/build.mjs
```

Pass the path to another xph's `dist/index.js` to use that instead.

Review generated changes, update the upstream commit above, and run `composer test`.
`XPH_RUNTIME_PATH` can override the runtime for all PHP test classes. PHP functions
are process-global, so one suite run uses one runtime version.

`server-error` is a standalone `compile()` fixture with `target: 'php'`, `debug: true` and
`scopeId: 'component'`, using its adjacent `component.xph` as input. It reproduces
PHP's `Can only throw objects` error and source IDs relative to `resources`.
Its hand-written `manifest.php` registers the compiled file as `component` with no assets or dependencies.
