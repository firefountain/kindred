<script setup>
import { computed } from 'vue';
import { moodsOf, paceOf } from '../library/storygraph.js';

// Small labels over the foot of a cover: the two moods most readers picked and the pace.
const props = defineProps({ item: { type: Object, required: true } });
const badges = computed(() => {
  const pace = paceOf(props.item);
  return [...moodsOf(props.item).slice(0, 2), pace && `${pace}`].filter(Boolean);
});
const label = computed(() => `StoryGraph: ${badges.value.join(', ')}${paceOf(props.item) ? '-paced' : ''}`);
</script>

<template>
  <span v-if="badges.length" class="badges" :title="label" :aria-label="label">
    <span v-for="(badge, index) in badges" :key="badge" :class="{ pace: index === badges.length - 1 && paceOf(item) }">{{ badge }}</span>
  </span>
</template>

<style scoped>
.badges { position: absolute; left: 6px; right: 6px; bottom: 6px; display: flex; flex-wrap: wrap; gap: 3px; pointer-events: none; }
.badges span { padding: 2px 6px; border-radius: 99px; background: rgb(22 25 23 / 82%); color: #f3f4f1; font-size: 10.5px; font-weight: 600; line-height: 1.3; letter-spacing: .01em; backdrop-filter: blur(2px); }
.badges .pace { background: rgb(243 244 241 / 90%); color: #161917; }
</style>
