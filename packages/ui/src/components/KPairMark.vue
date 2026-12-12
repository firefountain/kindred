<script setup>
// Left is the shelf, right is the Kindle; filled means the book is there.
// Decorative: always put the words beside it.
defineProps({
  shelf: Boolean,
  kindle: Boolean,
  working: Boolean,
  failed: Boolean,
});
</script>

<template>
  <svg class="k-pair" width="17" height="15" viewBox="0 0 17 15" aria-hidden="true">
    <rect x="1" y="1" width="5" height="13" rx="1" :class="{ on: shelf }" />
    <rect x="9" y="1" width="7" height="13" rx="1.5" :class="{ on: kindle, working, failed }" />
    <path v-if="failed" class="failed" d="m10.8 5 3.4 5m0-5-3.4 5" />
  </svg>
</template>

<style scoped>
.k-pair { flex: none; fill: none; stroke: var(--k-ink); stroke-width: 1.5; }
.on { fill: var(--k-ink); }
.working { fill: var(--k-mark); }
.failed { fill: none; stroke: var(--k-alarm); }
</style>
