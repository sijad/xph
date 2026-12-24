<script lang="ts">
	import card from '../card.module.scss';
	let n = $state(0);
</script>

<button class={[card.card, 'box']} onclick={() => n++}>{n}</button>

<style lang="scss">
	@use '../tokens';
	@reference '../tailwind.css';

	.box {
		@apply font-semibold;
		color: tokens.$ink;

		&:disabled {
			color: red;
		}
	}
</style>
