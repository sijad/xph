// `npx xph-cloudflare build` compiles the components into outDir and writes router.rs beside it.
// Both stay outside src/, which wrangler watches: writing there would start another build.
export default {
  target: "rust",
  srcDir: "src",
  outDir: "dist/server/views",
  assetBase: "/assets/",
};
