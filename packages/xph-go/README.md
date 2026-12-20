# xph runtime for Go

Runtime for [xph](https://xph.js.org/) components compiled to Go with `target: 'go'`.
Generated packages depend on it for HTML serialization, slots, `xph.Component`, JSON
conversion and the asset `Manifest`. It uses only the standard library and has no
web-framework code.

```sh
go get github.com/sijad/xph/packages/xph-go
```

See the [Go guide](https://github.com/sijad/xph/blob/main/docs/go.md).

Versions are tags of this repository named `packages/xph-go/vX.Y.Z`, matching the `xph` npm
package that generates the code. Releasing that package creates the tag.
