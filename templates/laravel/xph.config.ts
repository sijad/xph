// Settings for xph/laravel: build_path in config/xph.php must match outDir.
export default {
  target: "php",
  srcDir: "resources",
  outDir: "storage/framework/xph",
  assetBase: "/xph/",
  debug: process.env.APP_DEBUG === "true",
};
