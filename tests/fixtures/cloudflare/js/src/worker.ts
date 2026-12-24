import { handle } from '../dist/server/router.js';

export default {
	fetch: (request) => handle(request),

	async scheduled(controller) {
		console.log('scheduled ' + controller.cron);
	},
} satisfies ExportedHandler;
