// build.rs compiles these components into cargo's OUT_DIR on `cargo build`.
export default {
  target: "rust",
  srcDir: "components",
  assetBase: "/assets/",
};
