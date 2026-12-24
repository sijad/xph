import type {} from 'xph-cloudflare/runtime';

declare module 'xph-cloudflare/runtime' {
	interface Locals {
		user?: string;
	}
}
