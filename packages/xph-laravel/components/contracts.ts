/** Values for the placeholders of a text, such as `name` for `:name`. */
type Replacements = Record<string, string | number>;

export interface AppHelpers {
	/** The name of the application, from `APP_NAME`. */
	name: string;
	/** The environment, such as `production`, from `APP_ENV`. */
	env: string;
}

/** The methods that a form can only send through a hidden field. */
export type FormMethod = 'PUT' | 'PATCH' | 'DELETE';

export interface FormHelpers {
	/** The hidden field that holds the CSRF token, as HTML. */
	csrf: string;
	/** The CSRF token itself, such as for a `<meta>` tag or `fetch`. */
	token: string;
	/** The hidden field that makes a form send another method than POST, as HTML. */
	method(verb: FormMethod): string;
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

export interface StrHelpers {
	/** The first words of a text, with `...` at the end if there are more. */
	words(text: string, count: number): string;
}
