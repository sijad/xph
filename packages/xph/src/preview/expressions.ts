import { JsExpressions } from '../js/expressions.js';

/** Expressions for `xph render`: server code does not run, so given data holds what methods return. */
export class PreviewExpressions extends JsExpressions {
	protected override serverCall(server: string, method: string): string {
		return this.member(server, method);
	}
}
