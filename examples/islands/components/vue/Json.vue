<script setup lang="ts">
defineOptions({ inheritAttrs: false });
</script>

<template>
	<output>{{ JSON.stringify($attrs) }}</output>
</template>
