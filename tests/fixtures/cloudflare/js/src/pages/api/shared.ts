const handlers = {
	GET: () => new Response('got'),
	handlers: [() => new Response('posted')],
};

export const {
	GET,
	handlers: [POST],
} = handlers;
