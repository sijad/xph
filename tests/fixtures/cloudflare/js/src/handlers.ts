export default {
	async scheduled(controller) {
		console.log('scheduled ' + controller.cron);
	},
} satisfies ExportedHandler;
