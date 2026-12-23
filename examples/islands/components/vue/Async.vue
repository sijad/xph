<script setup lang="ts">
import { inject } from 'vue';

const greeting = inject('greeting');
const text = await Promise.resolve('awaited');
</script>

<template>
	<output>{{ text }} {{ greeting }}</output>
</template>
