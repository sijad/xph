<script setup lang="ts">
import { ref } from 'vue';
import type { CounterProps } from './types';

const props = defineProps<CounterProps>();
const n = ref(props.count);
</script>

<template>
	<button class="counter rounded-md border px-3 py-1" @click="n++">Vue {{ n }}</button>
</template>

<style scoped>
@reference '../tailwind.css';

.counter {
	@apply font-semibold;
	color: rgb(24, 121, 78);
}
</style>
