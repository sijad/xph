/** The project's `appEntrypoint`, from the compiler. */
declare module 'xph:vue-app' {
	const setup: ((app: import('vue').App) => void | Promise<void>) | undefined;
	export default setup;
}
