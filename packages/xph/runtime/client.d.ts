/** Files that browser scripts and islands can import: add `"xph/client"` to `types` in tsconfig.json. */
declare module '*.module.css' {
	const classes: { readonly [name: string]: string };
	export default classes;
}
declare module '*.css' {}
declare module '*.module.scss' {
	const classes: { readonly [name: string]: string };
	export default classes;
}
declare module '*.scss' {}
declare module '*.module.sass' {
	const classes: { readonly [name: string]: string };
	export default classes;
}
declare module '*.sass' {}
