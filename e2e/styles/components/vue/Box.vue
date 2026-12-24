<script setup lang="ts">
import { ref } from 'vue';
import card from '../card.module.scss';

const n = ref(0);
</script>

<template>
	<button :class="[card.card, 'box']" @click="n++">{{ n }}</button>
</template>

<style scoped lang="scss">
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
