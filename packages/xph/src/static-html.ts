/** Compile-time equivalents of the runtime's HTML serialization. */
export function escapeHTML(value: unknown): string {
	if (typeof value !== 'string') {
		if (value == null || typeof value === 'boolean') return '';
		if (typeof value === 'number') return String(value);
		throw new Error('Only scalar values can be escaped');
	}
	const text = value;
	let next = text.search(/[&<>"']/);
	if (next < 0) return text;
	// A loop over the characters, as replace() with a function takes several times longer.
	let html = '';
	let start = 0;
	for (; next < text.length; next++) {
		let entity: string;
		switch (text.charCodeAt(next)) {
			case 38:
				entity = '&amp;';
				break;
			case 60:
				entity = '&lt;';
				break;
			case 62:
				entity = '&gt;';
				break;
			case 34:
				entity = '&quot;';
				break;
			case 39:
				entity = '&#039;';
				break;
			default:
				continue;
		}
		html += text.slice(start, next) + entity;
		start = next + 1;
	}
	return html + text.slice(start);
}

/** Elements that have no closing tag. */
export const VOID_ELEMENTS: ReadonlySet<string> = new Set(
	'area base br col embed hr img input link meta param source track wbr'.split(' '),
);

const booleanAttributes = new Set(
	'allowfullscreen async autofocus autoplay checked controls default defer disabled disablepictureinpicture disableremoteplayback formnovalidate inert ismap itemscope loop multiple muted nomodule novalidate open playsinline readonly required reversed scoped seamless selected'.split(
		' ',
	),
);
/** Present or absent for a boolean, but with other values too: `hidden="until-found"`. */
const optionalAttributes = new Set(['hidden', 'download', 'popover']);
const urlAttributes = new Set(
	'href src action formaction poster data background cite longdesc manifest codebase profile xlink:href'.split(
		' ',
	),
);
const urlLists = new Set('srcset imagesrcset ping archive'.split(' '));
const animationValues = new Set('to from by values'.split(' '));
/**
 * How attributes are written, as Astro does; `null` and `undefined` leave out any of them. The
 * runtimes have the same numbers, which generated code passes to them.
 */
export const AttributeKind = {
	/** Booleans are "true" and "false". */
	Text: 0,
	/** The name alone for a truthy value, and nothing for a falsy one. */
	Boolean: 1,
	/** The name alone for `true`, nothing for `false`, and otherwise text. */
	Optional: 2,
	Url: 3,
	UrlList: 4,
	Style: 5,
	/** On `<set>` and `<animate>`, values for another attribute, which may be a URL. */
	Animation: 6,
} as const;
export type AttributeKind = (typeof AttributeKind)[keyof typeof AttributeKind];
/** Names as written in HTML, including Alpine's: `@click.prevent`, `:class`, `x-on:click`. */
export const ATTRIBUTE_NAME = /^[a-zA-Z_@:][\w:.@%-]*$/;
/** Classify an attribute of an element, validating its name at compile time. */
export function attributeKind(name: string, tag: string): AttributeKind {
	const lower = name.toLowerCase();
	if (!ATTRIBUTE_NAME.test(name) || lower.startsWith('on') || lower === 'srcdoc')
		throw new Error('Unsupported HTML attribute: ' + name);
	if (lower === 'style') return AttributeKind.Style;
	if (urlAttributes.has(lower)) return AttributeKind.Url;
	if (urlLists.has(lower)) return AttributeKind.UrlList;
	if (animationValues.has(lower)) return AttributeKind.Animation;
	// Custom elements define what their attributes mean, except for the browser's own `popover`.
	if (tag.includes('-') && lower !== 'popover') return AttributeKind.Text;
	if (booleanAttributes.has(lower)) return AttributeKind.Boolean;
	return optionalAttributes.has(lower) ? AttributeKind.Optional : AttributeKind.Text;
}
/** The kind of an element's attribute, if it doesn't depend on a tag that only rendering knows. */
export function knownKind(
	n: { name: string; tag?: string },
	a: { name?: string },
): AttributeKind | undefined {
	const kind = attributeKind(a.name!, n.tag ? '' : n.name);
	const depends = kind === AttributeKind.Boolean || kind === AttributeKind.Optional;
	return n.tag && depends ? undefined : kind;
}
/** Whether an attribute without a value means `true` on this element, such as `disabled`. */
export const isBooleanAttribute = (name: string, tag: string) =>
	!tag.includes('-') &&
	(booleanAttributes.has(name.toLowerCase()) || optionalAttributes.has(name.toLowerCase()));
function safeUrl(value: string, name: string, tag: string): void {
	// Most URLs in a page are relative: without a colon there is no scheme to check.
	if (!value.includes(':')) return;
	// Match the URL parser's C0 trimming, including NUL.
	// eslint-disable-next-line no-control-regex
	const url = value.replace(/[\t\r\n]/g, '').replace(/^[\x00-\x20]+|[\x00-\x20]+$/g, '');
	const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(url)?.[1]?.toLowerCase();
	if (
		scheme === 'data' &&
		tag === 'img' &&
		name === 'src' &&
		/^data:image\/(?:png|jpeg|gif|webp|avif|bmp|x-icon);base64,[a-z0-9+/=\t\n\v\f\r ]*$/i.test(url)
	)
		return;
	if (scheme && ['javascript', 'vbscript', 'data'].includes(scheme))
		throw new Error('Unsafe URL scheme in ' + name);
}

/**
 * The attributes of an element that are merged when it renders, if any are. A slot's name is
 * constant, and only checked as such outside the merge: a spread cannot give one.
 */
export function mergedAttributes<T extends { name?: string; code: string }>(
	attributes: T[],
	staticValues: ReadonlyMap<string, { value: unknown }>,
): { slot: string; merged: T[] } | undefined {
	if (!attributes.some((a) => a.name === undefined || a.name === 'class:list')) return;
	const slot = attributes.find((a) => a.name === 'slot');
	return {
		slot: slot ? staticAttribute('slot', staticValues.get(slot.code)?.value, '') : '',
		merged: attributes.filter((a) => a.name !== 'slot'),
	};
}

/** `kind` is known for names the compiler classified. */
export function staticAttribute(
	name: string,
	value: unknown,
	tag: string,
	kind = attributeKind(name, tag),
): string {
	if (value == null) return '';
	if (typeof value === 'string' && (kind === AttributeKind.Text || kind === AttributeKind.Optional))
		return ' ' + name + '="' + escapeHTML(value) + '"';
	if (kind === AttributeKind.Style && typeof value === 'object' && !Array.isArray(value)) {
		value = Object.entries(value)
			.flatMap(([key, entry]) => {
				if (entry == null || (typeof entry === 'string' && !entry.trim())) return [];
				if (typeof entry !== 'string' && typeof entry !== 'number')
					throw new Error('Style properties require strings or numbers');
				const name = key.startsWith('--')
					? key
					: key.replace(/[A-Z]/g, (letter) => '-' + letter.toLowerCase());
				return [name + ':' + entry];
			})
			.join(';');
	}
	if (!['string', 'number', 'boolean'].includes(typeof value))
		throw new Error('HTML attributes require scalar values');
	const text = String(value);
	if (kind === AttributeKind.Url) safeUrl(text, name.toLowerCase(), tag.toLowerCase());
	else if (kind === AttributeKind.UrlList)
		for (const url of text.split(/[\t\n\v\f\r ,]+/).filter(Boolean))
			safeUrl(url, name.toLowerCase(), tag.toLowerCase());
	else if (kind === AttributeKind.Animation && /^(?:set|animate)$/i.test(tag))
		for (const url of text.split(';')) safeUrl(url, name.toLowerCase(), tag.toLowerCase());
	if (kind === AttributeKind.Boolean || (kind === AttributeKind.Optional && value === true))
		return value ? ' ' + name : '';
	if (kind === AttributeKind.Optional && value === false) return '';
	return ' ' + name + '="' + escapeHTML(text) + '"';
}
