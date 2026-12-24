/** Show on each card whether its islands are waiting, mounted or failed. */
export function trackCases(): void {
	for (const card of document.querySelectorAll<HTMLElement>('[data-case]')) {
		const status = card.querySelector<HTMLElement>('[data-status]')!;
		const show = (text: string) => {
			status.textContent = text;
			status.dataset.status = text;
		};
		// Every component here renders a button or an output; fallbacks have neither.
		const update = () => {
			const islands = [...card.querySelectorAll('xph-island')].filter(
				(island) => !island.parentElement!.closest('xph-island'),
			);
			if (islands.length && islands.every((island) => island.querySelector('button, output')))
				show('mounted');
		};
		new MutationObserver(update).observe(card.querySelector('.island')!, {
			childList: true,
			subtree: true,
		});
		update();
		card.addEventListener('xph:island-error', () => show('failed'));
	}
}
