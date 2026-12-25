/** The prop that receives a named slot in JSX frameworks, as `slotProp` in xph checks it. */
export const slotProp = (name: string): string =>
	name.replace(/[-_]([a-z])/g, (_, letter) => letter.toUpperCase());
