import type { Block } from '../../packages/xph-wordpress/src/index.js';

interface Props {
	title: string;
	count: number;
	size: 'small' | 'large';
	optional?: boolean;
}
const attributes = {
	title: { default: 'Hello', control: 'Title' },
	count: { default: 1 },
	size: { default: 'small' as const },
};
const valid = {
	name: 'example/card',
	title: 'Card',
	apiVersion: 3,
	attributes: { ...attributes, optional: { control: false } },
	supports: { html: false, spacing: { margin: ['top', 'bottom'] }, color: { text: true } },
	variations: [
		{ name: 'large', title: 'Large', attributes: { size: 'large' }, isActive: ['size'] },
	],
} satisfies Block<Props>;
const title: string = valid.attributes.title.default;
void title;
// @ts-expect-error only v3
void ({ name: 'example/card', title: 'Card', apiVersion: 2, attributes } satisfies Block<Props>);
void ({
	name: 'example/card',
	title: 'Card',
	// @ts-expect-error defaults match Props
	attributes: { ...attributes, count: { default: 'bad' } },
} satisfies Block<Props>);
// @ts-expect-error required props need defaults
void ({ name: 'example/card', title: 'Card' } satisfies Block<Props>);
void ({
	name: 'example/card',
	title: 'Card',
	// @ts-expect-error enums match literal unions
	attributes: { ...attributes, size: { default: 'small', enum: ['huge'] } },
} satisfies Block<Props>);
void ({
	name: 'example/card',
	title: 'Card',
	// @ts-expect-error the declared type matches Props
	attributes: { ...attributes, title: { default: '', type: 'number' } },
} satisfies Block<Props>);
void ({
	name: 'example/card',
	title: 'Card',
	// @ts-expect-error controls reference actual props through attribute keys
	attributes: { ...attributes, typo: { control: 'Typo' } },
} satisfies Block<Props>);
void ({
	name: 'example/card',
	title: 'Card',
	// @ts-expect-error controls accept labels or false
	attributes: { ...attributes, title: { default: '', control: true } },
} satisfies Block<Props>);
void ({
	name: 'example/card',
	title: 'Card',
	attributes,
	// @ts-expect-error supports use the official schema types
	supports: { html: 'false' },
} satisfies Block<Props>);
void ({
	name: 'example/card',
	title: 'Card',
	attributes,
	// @ts-expect-error nested support values are typed
	supports: { spacing: { margin: ['diagonal'] } },
} satisfies Block<Props>);
void ({
	name: 'example/card',
	title: 'Card',
	attributes,
	// @ts-expect-error generated render paths cannot be overridden
	render: 'file:custom.php',
} satisfies Block<Props>);
// @ts-expect-error top-level misspellings are rejected
void ({ name: 'example/card', title: 'Card', attributes, titlle: 'Typo' } satisfies Block<Props>);
void ({
	name: 'example/card',
	title: 'Card',
	attributes,
	// @ts-expect-error variation attribute values match Props
	variations: [{ name: 'bad', title: 'Bad', attributes: { size: 'huge' } }],
} satisfies Block<Props>);

// Components write block metadata as a literal checked with `satisfies`.
export const block = {
	name: 'example/card',
	title: 'Card',
	attributes: {
		title: { default: 'Hello', control: 'Title' },
		count: { default: 1, control: false },
		size: { default: 'small' },
	},
} satisfies Block<Props>;
// @ts-expect-error required props need defaults
export const missing = { name: 'example/card', title: 'Card' } satisfies Block<Props>;
