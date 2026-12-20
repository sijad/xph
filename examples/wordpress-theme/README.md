# WordPress theme example

1. Run `pnpm install` at the workspace root.
2. Set `outDir` in `xph.config.ts` to a theme directory of a WordPress installation, such as `../wp-content/themes/xph-example`.
3. Run `pnpm --filter xph-wordpress-theme-example dev` and activate **XPH Example** in WordPress.

Choose **Landing Page** in the page editor to try the custom template. With [ACF](https://www.advancedcustomfields.com/) active, it shows the fields from `src/acf.ts`. Use `build` instead of `dev` for deployment.
