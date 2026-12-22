// `npx xph-cloudflare build` compiles the components into src/views and writes src/router.rs.
export default {
  target: "rust",
  srcDir: "src",
  outDir: "src/views",
  assetBase: "/assets/",
};
