<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { KButton, KEmptyState } from '@kindred/ui';
import SuggestionGrid from '../components/SuggestionGrid.vue';
import { getSuggestions } from '../api/library.js';
import { getFromYourAuthors, getSeriesGaps, getStoryGraphForYou } from '../api/storygraph.js';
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
// Books whose moods match the ones in the books you finish, from StoryGraph.
const moodPicks = ref({ loading: true, books: [], taste: null, configured: true, error: '' });
async function loadMoods() {
  try { moodPicks.value = { loading: false, error: '', ...await getStoryGraphForYou() }; }
  catch (error) { moodPicks.value = { loading: false, books: [], taste: null, configured: true, error: error.message }; }
}
const tasteLine = computed(() => {
  const taste = moodPicks.value.taste;
  if (!taste?.moods?.length) return '';
  const pace = taste.paces?.[0]?.[0];
  const moods = taste.moods.slice(0, 4).map(([mood]) => mood).join(', ');
  const from = taste.finished
    ? `From ${plural(taste.finished, 'book')} you finished${taste.books > taste.finished ? ` and ${taste.books - taste.finished} you are reading` : ''}.`
    : `From ${plural(taste.books, 'book')} you are reading; finished books will count for more.`;
  return `${moods[0].toUpperCase()}${moods.slice(1)}${pace ? `, mostly ${pace}-paced` : ''}. ${from}`;
});
// Series you have started: the books before your last one that you lack, and the one after.
const seriesBooks = ref([]);
async function loadSeries() {
  const series = (await getSeriesGaps().catch(() => null))?.series || [];
  seriesBooks.value = series.flatMap(entry => [
    ...entry.missing.map(book => ({ ...book, why: `#${book.seriesIndex} of ${entry.series}. You have ${entry.have.map(index => `#${index}`).join(', ')}` })),
    ...(entry.next ? [{ ...entry.next, why: `Next in ${entry.series}, #${entry.next.seriesIndex}` }] : []),
  ]);
}
// Books by authors you own that you do not have yet, newest first.
const authorBooks = ref([]);
const authorsLoading = ref(true);
async function loadAuthors() {
  authorBooks.value = ((await getFromYourAuthors().catch(() => null))?.books || []).map(book => ({ ...book, why: `By ${book.why}` }));
  authorsLoading.value = false;
}
onMounted(() => { load(true); loadMoods(); loadSeries(); loadAuthors(); });
onBeforeUnmount(() => { gone = true; clearTimeout(timer); });
</script>

<template>
  <main class="column">
    <h1>For you</h1>
    <KEmptyState v-if="found?.off" title="Suggestions are switched off" description="They come from Open Library, which is off in Settings."><template #actions><KButton @click="emit('settings')">Open Settings</KButton></template></KEmptyState>
    <template v-else>
      <p class="k-muted status" role="status">{{ status }}</p>
      <p v-if="problem" class="k-alarm" role="alert">{{ problem }} <KButton variant="ghost" @click="load(true)">Try again</KButton></p>
      <section v-if="moodPicks.configured && (moodPicks.loading || moodPicks.books.length || moodPicks.error)" class="moods" aria-labelledby="moods-title">
        <h2 id="moods-title">{{ moodPicks.taste?.finished ? 'Moods you finish' : 'Moods you are reading' }}</h2>
        <p class="k-muted lead" role="status">{{ moodPicks.loading ? 'Reading the moods of your books on StoryGraph. The first time takes a little while.' : tasteLine }}</p>
        <p v-if="moodPicks.error" class="k-alarm" role="alert">{{ moodPicks.error }} <KButton variant="ghost" @click="loadMoods">Try again</KButton></p>
        <SuggestionGrid v-if="moodPicks.books.length" :books="moodPicks.books" byline @store="query => emit('store', query)" />
      </section>
      <section v-if="seriesBooks.length" aria-labelledby="series-title">
        <h2 id="series-title">Series to carry on</h2>
        <SuggestionGrid :books="seriesBooks" byline @store="query => emit('store', query)" />
      </section>
      <section v-if="authorBooks.length" aria-labelledby="authors-title">
        <h2 id="authors-title">More from your authors</h2>
        <SuggestionGrid :books="authorBooks" byline @store="query => emit('store', query)" />
      </section>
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
.moods h2 { margin-bottom: 6px; }
.moods .lead { margin-bottom: 18px; }
</style>
