declare module 'postcss-import' {
	import type { Plugin } from 'postcss';
	export default function postcssImport(options: {
		/** Keep only the first copy of a stylesheet that is imported more than once. */
		skipDuplicates?: boolean;
		warnOnEmpty?: boolean;
		resolve?(specifier: string, directory: string): string;
		load?(file: string): Promise<string>;
	}): Plugin;
}
