<script lang="ts">
	import { shared } from './shared.svelte.ts';
</script>

<button class="rounded-md border px-3 py-1" onclick={() => shared.clicks++}>
	Shared {shared.clicks}
</button>
