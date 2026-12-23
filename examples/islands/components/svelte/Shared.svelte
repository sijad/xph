<script lang="ts">
	import { shared } from './shared.svelte.ts';
</script>

<button onclick={() => shared.clicks++}>Shared {shared.clicks}</button>
