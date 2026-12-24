<script lang="ts">
	let { count }: { count: number } = $props();
	let n = $state(count);
</script>

<button class="rounded-md border px-3 py-1" onclick={() => n++}>Svelte {n}</button>

<style>
	@reference '../tailwind.css';

	button {
		@apply font-semibold;
		color: rgb(194, 65, 12);
	}
</style>
