declare module 'react-refresh/runtime' {
	const runtime: {
		injectIntoGlobalHook(window: Window): void;
		register(type: unknown, id: string): void;
		createSignatureFunctionForTransform(): (...args: unknown[]) => unknown;
		getFamilyByType(type: unknown): object | undefined;
		performReactRefresh(): unknown;
	};
	export default runtime;
}
declare module '@prefresh/core';
declare module '@prefresh/utils' {
	export function flush(): void;
}
