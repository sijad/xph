<script setup lang="ts">
const props = defineProps<{ user: object; tags: string[]; none: unknown[]; nested: object }>();
</script>

<template>
	<output>{{ JSON.stringify(props) }}</output>
</template>
