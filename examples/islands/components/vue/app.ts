import type { App } from 'vue';

export default (app: App) => {
	app.provide('greeting', 'from the app entrypoint');
};
