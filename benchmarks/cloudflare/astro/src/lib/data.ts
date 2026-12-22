// Built on every request, like rows from a database.
export const post = (slug: string) => ({
	title: `Post <${slug}>`,
	body: 'Text with <tags>, & and quotes.',
});
export const list = () => ({
	items: Array.from({ length: 100 }, (_, i) => ({
		name: `Item <${i}> & value`,
		active: i % 2 === 0,
	})),
});
export const dashboard = () => ({
	title: 'Dashboard <overview> & activity',
	groups: Array.from({ length: 10 }, (_, g) => ({
		id: `group-${g}`,
		name: `Group <${g}> & team`,
		items: Array.from({ length: g % 4 === 0 ? 0 : 20 }, (_, i) => ({
			name: `Item "${i}" <details> & notes`,
			href: `/items/${g}/${i}?view=full&sort=name`,
			active: i % 3 !== 0,
			featured: i % 5 === 0,
			tags: Array.from({ length: 3 }, (_, t) => `Tag <${t}> & label`),
		})),
	})),
});
