<!-- Takes its title and content from slots. -->
<script lang="ts">
	import type { Snippet } from 'svelte';

	interface Props {
		title: Snippet;
		children?: Snippet;
		'foot-note'?: Snippet;
	}
	let { title, children, 'foot-note': footNote }: Props = $props();
	let isOpen = $state(false);
	let isWide = $state(false);
</script>

<button class="rounded-md border px-3 py-1" onclick={() => (isOpen = !isOpen)}>
	{isOpen ? 'Close' : 'Open'}
</button>
{#if isOpen}
	<section role="dialog" class={isWide ? 'p-6' : 'p-2'}>
		<h4>{@render title()}</h4>
		{@render children?.()}
		{@render footNote?.()}
		<button onclick={() => (isWide = !isWide)}>{isWide ? 'Narrower' : 'Wider'}</button>
	</section>
{/if}
