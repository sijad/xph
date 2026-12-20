import { go } from './go/target.js';
import { js } from './js/target.js';
import { php } from './php/target.js';
import { rust } from './rust/target.js';
import type { TargetBackend } from './target.js';
import type { Target } from './types.js';

/** Every output language. Adding one means implementing TargetBackend and listing it here. */
const targets: Record<Target, TargetBackend> = { php, rust, go, js };

/** The backend of a configured target. No language is the default, so a missing one is an error. */
export function targetOf(name: Target | undefined): TargetBackend {
	if (name === undefined || !Object.hasOwn(targets, name))
		throw new Error(
			'target must be ' +
				Object.keys(targets)
					.map((key) => `'${key}'`)
					.join(' or ') +
				'.',
		);
	return targets[name];
}
