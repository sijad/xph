//! Compiles the components into `OUT_DIR` on `cargo build`.
fn main() {
    xph::build::Builder::new().build();
}
