<script setup>
import { percentText } from '../library/books.js';

defineProps({ percent: { type: Number, required: true }, label: { type: String, default: 'Read' } });
</script>

<template>
  <span class="reading"><span class="track" aria-hidden="true"><span :style="{ width: `${percent * 100}%` }" /></span><span><span class="k-sr">{{ label }}: </span>{{ percentText(percent) }}</span></span>
</template>

<style scoped>
.reading { display: flex; align-items: center; gap: 8px; font-size: 13px; white-space: nowrap; }
.track { flex: 1 1 60px; min-width: 40px; height: 5px; overflow: hidden; border-radius: 3px; background: var(--k-line); }
.track span { display: block; height: 100%; background: var(--k-ink); }
</style>
