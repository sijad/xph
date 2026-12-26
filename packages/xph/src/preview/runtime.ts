import vm from 'node:vm';
import type { Slots } from '../../runtime/xph.js';
import { failedIn, helpers, slotFunctions, type SlotFunctions } from '../js/runtime.js';

type Data = Record<string, unknown>;
type Render = (
	$: object,
	props: Data,
	server: Data,
	slots: SlotFunctions,
) => string | Promise<string>;

export interface PreviewComponent {
	/** The component's function, from `emitRender`. */
	code: string;
	/** The data its server block would return. */
	server: () => Data;
}

/** Server data that was not given. It is no component's failure, so it passes through as it is. */
export class MissingServerData extends Error {}

/** Render `id` from the compiled components of a project. Rejects with a `RenderError`. */
export function run(
	components: Map<string, PreviewComponent>,
	id: string,
	props: Data,
	slots: Slots,
): Promise<string> {
	const functions = new Map<string, Render>();
	const $ = {
		...helpers,
		async shared(id: string): Promise<Data> {
			try {
				return components.get(id)!.server();
			} catch (error) {
				throw failedIn(error, id);
			}
		},
		async render(id: string, props: Data, slots: Slots): Promise<string> {
			const { code, server } = components.get(id)!;
			let render = functions.get(id);
			if (!render) functions.set(id, (render = vm.runInThisContext(`(${code})`) as Render));
			try {
				return await render($, props, server(), slotFunctions(slots));
			} catch (error) {
				throw failedIn(error, id);
			}
		},
	};
	return $.render(id, props, slots);
}
