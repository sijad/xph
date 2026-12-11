// `npx xph build` (or `go generate ./...`) compiles these components into the views package.
export default {
  target: "go",
  srcDir: "resources/xph",
  outDir: "views",
  assetBase: "/xph/",
};
