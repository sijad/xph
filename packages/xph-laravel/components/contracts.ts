/** Values for the placeholders of a text, such as `name` for `:name`. */
type Replacements = Record<string, string | number>;

export interface FormHelpers {
	/** The hidden field that holds the CSRF token, as HTML. */
	csrf: string;
	/** The CSRF token itself, such as for a `<meta>` tag or `fetch`. */
	token: string;
	/** The hidden field that makes a form send another method, such as `PUT`, as HTML. */
	method(verb: string): string;
}

export interface LangHelpers {
	/** The current language, such as `en`. */
	locale: string;
	/** Translates a text, whose key is the text in English. */
	t(key: string, replace?: Replacements): string;
	/** Translates the singular or plural of a text, such as `:count comment|:count comments`. */
	choice(key: string, count: number, replace?: Replacements): string;
}

export interface RouteHelpers {
	/** The full URL of a path. */
	url(path: string): string;
	/** The full URL of a file in `public`. */
	asset(path: string): string;
}

export interface ViteHelpers {
	/** The nonce of the Content Security Policy, if the request has one. */
	nonce?: string;
	/** The script that React needs before `vite()` while Vite's dev server runs, as HTML. */
	reactRefresh: string;
	/** The tags that load Vite entry points, such as `resources/js/app.ts`, as HTML. */
	vite(entries: string[]): string;
}
