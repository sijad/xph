# xph-build

Builds [xph](https://xph.js.org/) components from a Cargo build script, so a crate renders them
with no separate `xph build` step and no generated files in `src/`.

```toml
[dependencies]
xph = { git = "https://github.com/sijad/xph" }

[build-dependencies]
xph-build = { git = "https://github.com/sijad/xph" }
```

```rust
// build.rs
fn main() {
    xph_build::Builder::new().build();
}
```

```rust
// src/main.rs: declares `mod views`
include!(concat!(env!("OUT_DIR"), "/xph.rs"));
```

The build script runs the `xph` CLI, so it needs Node.js and the `xph` npm package. See the
[Rust target docs](https://github.com/sijad/xph/blob/main/docs/rust.md#building-from-buildrs).
