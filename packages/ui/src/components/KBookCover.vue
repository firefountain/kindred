<script setup>
import { ref, watch } from 'vue';

// `grey` is for books seen on the Kindle. `thumb` drops the words from the
// fallback, for covers too small to read.
const props = defineProps({
  src: String,
  title: String,
  author: String,
  grey: Boolean,
  thumb: Boolean,
});
const failed = ref(false);
watch(() => props.src, () => { failed.value = false; });
// Open Library answers a missing cover with a 1x1 image instead of an error.
function check(event) { if (event.target.naturalWidth < 2) failed.value = true; }
</script>

<template>
  <span :class="['k-cover', { 'is-grey': grey, 'is-thumb': thumb, 'is-blank': !src || failed }]">
    <img v-if="src && !failed" :src="src" alt="" loading="lazy" @load="check" @error="failed = true">
    <template v-else-if="!thumb">
      <span class="k-cover__title">{{ title || 'Untitled' }}</span>
      <span class="k-cover__author">{{ author || 'Unknown author' }}</span>
    </template>
  </span>
</template>

<style scoped>
.k-cover { display: block; width: 100%; overflow: hidden; border-radius: var(--k-radius-book); }
.k-cover img { display: block; width: 100%; max-height: inherit; object-fit: cover; }
.is-grey { filter: grayscale(1); }
.is-blank { aspect-ratio: 2 / 3; display: flex; flex-direction: column; justify-content: space-between; gap: 8px; padding: .8em .7em .7em .9em; border: 1.5px solid var(--k-ink); background: var(--k-paper); text-align: left; }
.is-thumb { aspect-ratio: 2 / 3; padding: 0; }
.is-thumb img { height: 100%; }
.is-thumb.is-blank { border: 1.5px dashed var(--k-mid); background: none; }
.k-cover__title { display: -webkit-box; overflow: hidden; -webkit-box-orient: vertical; -webkit-line-clamp: 6; font: 600 1.25em/1.1 var(--k-font-book); overflow-wrap: anywhere; }
.k-cover__author { font-size: max(12px, .8em); line-height: 1.2; }
</style>
