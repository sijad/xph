import type { Attribute, BlockDefinition, BlockMetadata } from './index.js';

/**
 * Block metadata with each attribute's `control` split into the editor options. Pure, so it runs
 * in frontmatter: `export const block = defineBlock<Props>({ … })`. A literal
 * `{ … } satisfies Block<Props>` is read the same way without running anything.
 */
export function defineBlock<Props = Record<string, unknown>>(
	metadata: BlockMetadata<Props>,
): BlockDefinition<Props> {
	const attributes: Record<string, Attribute> = {};
	const controls: Record<string, string | false> = {};
	for (const [name, attribute] of Object.entries(metadata.attributes ?? {}) as [
		string,
		Attribute,
	][]) {
		const { control, ...settings } = attribute;
		attributes[name] = settings;
		if (control !== undefined) controls[name] = control;
	}
	return {
		metadata: { ...metadata, attributes } as BlockMetadata<Props>,
		editor: { controls } as BlockDefinition<Props>['editor'],
	};
}
