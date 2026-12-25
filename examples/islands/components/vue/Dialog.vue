<script setup lang="ts">
import { ref } from 'vue';

const isOpen = ref(false);
const isWide = ref(false);
</script>

<!-- Takes its title and content from slots. -->
<template>
	<button class="rounded-md border px-3 py-1" @click="isOpen = !isOpen">
		{{ isOpen ? 'Close' : 'Open' }}
	</button>
	<section v-if="isOpen" role="dialog" :class="isWide ? 'p-6' : 'p-2'">
		<h4><slot name="title" /></h4>
		<slot />
		<slot name="foot-note" />
		<button @click="isWide = !isWide">{{ isWide ? 'Narrower' : 'Wider' }}</button>
	</section>
</template>
