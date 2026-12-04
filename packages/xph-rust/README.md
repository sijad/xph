# xph runtime for Rust

Runtime for [xph](https://xph.js.org/) components compiled to Rust with `target: 'rust'`.
Generated modules depend on it for HTML serialization, slots, the `Component` trait and the
asset `Manifest`. It has no web-framework dependencies. The `build` feature adds
`xph::build`, which compiles the components from a build script.

See the [Rust guide](https://github.com/sijad/xph/blob/main/docs/rust.md).
