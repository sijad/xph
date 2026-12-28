import * as ts from './ts.js';

/**
 * `SafeHTML`: a string that templates write without escaping. As Astro does at runtime, a symbol
 * marks it, but only in its type, so every target knows it when compiling and no value changes.
 * The symbol is TypeScript's own, so that each declaration of the type is the same one.
 */
export const SAFE_HTML_TYPE = "string & { readonly [Symbol.toStringTag]: 'SafeHTML' }";

/** Whether a type is `SafeHTML`, or markup, which is one too. */
export function isSafeHTML(checker: ts.Checker, type: ts.Type): boolean {
	return (
		type.isIntersectionType() &&
		type.getTypes().some(
			(part) =>
				!!(part.flags & ts.TypeFlags.Object) &&
				part.getProperties().some((property) => {
					if (!property.name.includes('@toStringTag')) return false;
					const tag = checker.getTypeOfSymbol(property);
					return tag.isStringLiteralType() && tag.value === 'SafeHTML';
				}),
		)
	);
}
