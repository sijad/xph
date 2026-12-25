import type { ComponentChildren } from 'preact';
import { useState } from 'preact/hooks';

export interface DialogProps {
	open?: boolean;
	title: ComponentChildren;
	children?: ComponentChildren;
	footNote?: ComponentChildren;
}

/** Takes its title and content from slots. */
export default function Dialog({ open = false, title, children, footNote }: DialogProps) {
	const [isOpen, setOpen] = useState(open);
	const [isWide, setWide] = useState(false);
	return (
		<>
			<button className="rounded-md border px-3 py-1" onClick={() => setOpen(!isOpen)}>
				{isOpen ? 'Close' : 'Open'}
			</button>
			{isOpen && (
				<section role="dialog" className={isWide ? 'p-6' : 'p-2'}>
					<h4>{title}</h4>
					{children}
					{footNote}
					<button onClick={() => setWide(!isWide)}>{isWide ? 'Narrower' : 'Wider'}</button>
				</section>
			)}
		</>
	);
}
