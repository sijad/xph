<script setup lang="ts">
defineProps<{ text: string }>();
</script>

<template>
	<output>{{ text }}</output>
</template>
