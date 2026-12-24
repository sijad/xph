/** Whether an export looks like a component, by the rule of Vite's React plugin. */
export function isComponent(value: any): boolean {
	if (typeof value === 'function') {
		if (value.prototype) {
			if (value.prototype.isReactComponent || value.prototype.render) return true;
			const names = Object.getOwnPropertyNames(value.prototype);
			if (names.length > 1 || names[0] !== 'constructor') return false;
		}
		return /^[A-Z]/.test(value.name || value.displayName || '');
	}
	// `memo` and `forwardRef` components of React.
	return (
		typeof value === 'object' &&
		value !== null &&
		/^Symbol\(react\.(?:memo|forward_ref)\)$/.test(String(value.$$typeof))
	);
}
