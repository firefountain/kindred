<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { KButton, KEmptyState } from '@kindred/ui';
import SuggestionGrid from '../components/SuggestionGrid.vue';
import { getSuggestions } from '../api/library.js';
import { plural } from '../library/books.js';

const emit = defineEmits(['store', 'settings']);
const found = ref(null);
const problem = ref('');
let timer = null;
let gone = false;

const groups = computed(() => (!found.value || found.value.off ? [] : [
  { title: 'Next in a series', books: found.value.series },
  { title: 'Based on your books', books: found.value.similar },
  { title: 'More by authors you have', books: found.value.authors },
].filter(group => group.books.length)));
const status = computed(() => {
  const { running, done, total } = found.value || {};
  if (!found.value) return problem.value ? '' : 'Loading.';
  return running ? `Looking up your books, ${done} of ${total} done. This is slow the first time only.` : total ? `Based on ${plural(total, 'book')} on your shelf and Kindle.` : '';
});

// The first look at a library takes a while, so show what there is and keep asking.
async function load(start) {
  clearTimeout(timer);
  problem.value = '';
  try {
    found.value = await getSuggestions(start);
    problem.value = found.value.error || '';
    if (found.value.running && !gone) timer = setTimeout(load, 2500, false);
  } catch (error) { problem.value = error.message; }
}
onMounted(() => load(true));
onBeforeUnmount(() => { gone = true; clearTimeout(timer); });
</script>

<template>
  <main class="column">
    <h1>For you</h1>
    <KEmptyState v-if="found?.off" title="Suggestions are switched off" description="They come from Open Library, which is off in Settings."><template #actions><KButton @click="emit('settings')">Open Settings</KButton></template></KEmptyState>
    <template v-else>
      <p class="k-muted status" role="status">{{ status }}</p>
      <p v-if="problem" class="k-alarm" role="alert">{{ problem }} <KButton variant="ghost" @click="load(true)">Try again</KButton></p>
      <section v-for="group in groups" :key="group.title">
        <h2>{{ group.title }}</h2>
        <SuggestionGrid :books="group.books" byline @store="query => emit('store', query)" />
      </section>
      <KEmptyState v-if="found && !found.running && !problem && !groups.length" title="No suggestions yet" description="Add books to your shelf, or fill in their authors and tags, and suggestions appear here." />
    </template>
  </main>
</template>

<style scoped>
.status { margin-top: 8px; }
section { margin-top: 32px; padding-top: 20px; border-top: 2px solid var(--k-ink); }
h2 { margin-bottom: 18px; font-size: 22px; }
</style>
