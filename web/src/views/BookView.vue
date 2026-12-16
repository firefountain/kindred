<script setup>
import { computed, ref, watch } from 'vue';
import { ChevronLeft } from 'lucide-vue-next';
import { KBookCover, KButton, KPairMark } from '@kindred/ui';
import ReadingBar from '../components/ReadingBar.vue';
import SuggestionGrid from '../components/SuggestionGrid.vue';
import { getRecommendations, getStorygraphSimilar } from '../api/library.js';
import { useReading } from '../composables/useReading.js';
import { ago, authorsLine, duration, formatBytes, isFieldChanged, plural, sourceName } from '../library/books.js';

// `item` is the reactive draft owned by App and edited in place; `saved` is the
// book as last stored, used to show what has changed.
const props = defineProps({
  item: { type: Object, required: true },
  saved: { type: Object, required: true },
  libraryId: { type: String, required: true },
  changes: { type: Number, required: true },
  fromShelf: Boolean,
  onShelf: Boolean,
  onKindle: Boolean,
  saving: Boolean,
  finding: Boolean,
  sending: Boolean,
  removing: Boolean,
  canDeleteFromKindle: Boolean,
});
const emit = defineEmits(['back', 'save', 'undo', 'find', 'compare', 'send', 'delete-from-kindle', 'delete-from-shelf', 'store']);

const TYPES = [['book', 'Book'], ['comic', 'Comic'], ['periodical', 'Periodical'], ['dictionary', 'Dictionary'], ['document', 'Document']];
const FIELDS = [
  { key: 'title', label: 'Title' },
  { key: 'authors', label: 'Authors' },
  { key: 'series', label: 'Series' },
  { key: 'seriesIndex', label: 'Number in series', number: true },
  { key: 'publisher', label: 'Publisher' },
  { key: 'language', label: 'Language' },
  { key: 'isbn', label: 'ISBN', data: true },
  { key: 'asin', label: 'ASIN', data: true },
  { key: 'tags', label: 'Tags' },
  { key: 'description', label: 'Description' },
];
const dirty = computed(() => props.changes > 0);
const tagInput = ref('');
// Authors are split on semicolons because names like "Haldeman, Joe" hold commas.
// The text is kept apart from the list so typing a separator is not undone.
const authorsText = ref('');
watch(() => props.saved, () => { authorsText.value = (props.item.authors || []).join('; '); tagInput.value = ''; }, { immediate: true });
watch(dirty, value => { if (!value) authorsText.value = (props.item.authors || []).join('; '); });

function setAuthors() {
  props.item.authors = authorsText.value.split(';').map(name => name.trim()).filter(Boolean);
}
function addTag() {
  const value = tagInput.value.trim();
  if (value) props.item.tags = [...new Set([...(props.item.tags || []), value])];
  tagInput.value = '';
}
function changed(key) { return isFieldChanged(props.saved, props.item, key); }
function source(key) {
  if (changed(key)) return 'Changed by you';
  const value = props.item[key];
  if (value == null || value === '' || (Array.isArray(value) && !value.length)) return '';
  return sourceName(props.item.metadataSource?.[key]) || 'From the file';
}

// How far you are: from the Kindle's last scan, or set here.
const { progressOf, setPercent } = useReading();
const progress = computed(() => progressOf(props.saved));
const readSoFar = ref(null);
const marking = ref(false);
const markProblem = ref('');
watch(() => progress.value?.percent, percent => { readSoFar.value = percent == null ? null : Math.floor(percent * 100 + 1e-6); }, { immediate: true });
async function mark(percent) {
  if (typeof percent !== 'number' || marking.value) return;
  marking.value = true;
  markProblem.value = '';
  try { await setPercent(props.libraryId, props.saved.id, percent / 100); }
  catch (error) { markProblem.value = error.message; }
  finally { marking.value = false; }
}
const progressNote = computed(() => {
  const { msLeft, ms, lastReadAt, finishedAt, highlights, by } = progress.value || {};
  return [finishedAt ? `Finished ${ago(finishedAt)}` : msLeft && `About ${duration(msLeft)} left at your pace`, ms && `${duration(ms)} spent reading`, highlights && plural(highlights, 'highlight'),
    !finishedAt && lastReadAt && `Last read ${ago(lastReadAt)}`, by === 'you' && 'Set by you'].filter(Boolean);
});

// What to read next. Looked up when the book opens; takes a few seconds the first time.
const next = ref({ loading: false, error: '', off: false, groups: [] });
const nextCount = computed(() => next.value.groups.reduce((sum, group) => sum + group.books.length, 0));
const nextCovers = computed(() => next.value.groups.flatMap(group => group.books).filter(book => book.coverUrl).slice(0, 4));
async function loadNext() {
  if (props.saved.type !== 'book' || !props.saved.title) return;
  next.value = { loading: true, error: '', off: false, groups: [] };
  try {
    const moods = Object.entries(props.saved.storygraph?.moods || {}).sort((left, right) => right[1] - left[1]).map(([mood]) => mood);
    const [{ off = false, series, author, similar }, storyGraph] = await Promise.all([
      getRecommendations(props.libraryId, props.saved.id),
      moods.length ? getStorygraphSimilar(moods).catch(() => ({ books: [] })) : { books: [] },
    ]);
    const groups = off ? [] : [
      { id: 'series', title: `More in ${series.name}`, books: series.books },
      { id: 'author', title: `More by ${author.name.split(', ').reverse().join(' ')}`, books: author.books },
      { id: 'storygraph', title: 'StoryGraph readers also like', books: storyGraph.books || [] },
      { id: 'similar', title: similar.genre ? `Well liked in ${similar.genre}` : 'Similar books', books: similar.books },
    ].filter(group => group.books.length);
    next.value = { loading: false, error: '', off, groups };
  } catch (error) { next.value = { loading: false, error: error.message, off: false, groups: [] }; }
}
// The page is rebuilt for each book, and better details make for better suggestions.
watch(() => JSON.stringify([props.saved.title, props.saved.authors, props.saved.tags, props.saved.storygraph?.moods]), loadNext, { immediate: true });
const moodEntries = computed(() => Object.entries(props.saved.storygraph?.moods || {}).sort((left, right) => right[1] - left[1]));
const scales = computed(() => {
  const data = props.saved.storygraph || {};
  return [
    { title: 'Pace', values: data.pace && [data.pace.fast, data.pace.medium, data.pace.slow], labels: ['Fast', 'Medium', 'Slow'] },
    { title: 'Plot or character driven?', values: data.driven && [data.driven.plot, data.driven.mixed, data.driven.character], labels: ['Plot', 'A mix', 'Character'] },
    { title: 'Strong character development?', values: data.development && [data.development.yes, data.development.complicated, data.development.no], labels: ['Yes', 'Complicated', 'No'] },
    { title: 'Loveable characters?', values: data.loveable && [data.loveable.yes, data.loveable.complicated, data.loveable.no], labels: ['Yes', 'Complicated', 'No'] },
    { title: 'Diverse cast?', values: data.diverse && [data.diverse.yes, data.diverse.complicated, data.diverse.no], labels: ['Yes', 'Complicated', 'No'] },
    { title: 'Flaws a main focus?', values: data.flaws && [data.flaws.yes, data.flaws.complicated, data.flaws.no], labels: ['Yes', 'Complicated', 'No'] },
  ].filter(scale => scale.values);
});
const warningGroups = computed(() => ['graphic', 'moderate', 'minor']
  .map(severity => ({ severity, items: props.saved.storygraph?.warnings?.[severity] || [] }))
  .filter(group => group.items.length));
const nextSection = ref(null);
function showNext() { nextSection.value.focus(); nextSection.value.scrollIntoView(); }
</script>

<template>
  <main class="column book">
    <button type="button" class="back" @click="emit('back')"><ChevronLeft :size="17" aria-hidden="true" />{{ fromShelf ? 'Shelf' : 'Kindle' }}</button>
    <div class="layout">
      <div class="side">
        <div class="stand"><KBookCover :src="item.coverUrl" :title="item.title" :author="authorsLine(item)" :grey="!fromShelf" /></div>
        <p class="where"><KPairMark :shelf="onShelf" :kindle="onKindle" :working="sending" /> {{ sending ? 'Copying' : onShelf && onKindle ? 'Shelf and Kindle' : onShelf ? 'Shelf only' : 'Kindle only' }}</p>
        <KButton v-if="fromShelf" :variant="onKindle ? 'secondary' : 'primary'" :working="sending" :disabled="dirty" @click="emit('send')">{{ sending ? 'Copying' : onKindle ? 'Send again' : 'Send to Kindle' }}</KButton>
        <div class="pair">
          <KButton v-if="canDeleteFromKindle" variant="danger" :working="removing" :disabled="dirty || sending" @click="emit('delete-from-kindle')">{{ removing ? 'Deleting' : 'Delete from Kindle' }}</KButton>
          <KButton v-if="fromShelf" variant="danger" :disabled="dirty || sending || removing" @click="emit('delete-from-shelf')">Delete from shelf</KButton>
        </div>
        <form v-if="['book', 'comic'].includes(saved.type)" class="progress" @submit.prevent="mark(readSoFar)">
          <ReadingBar v-if="progress?.percent != null" :percent="progress.percent" />
          <p v-for="note in progressNote" :key="note" class="k-muted small">{{ note }}</p>
          <div class="set"><label for="f-read">Read so far</label><input id="f-read" v-model.number="readSoFar" type="number" min="0" max="100" required class="k-input"><span>%</span><KButton type="submit" :working="marking">Set</KButton></div>
          <KButton v-if="progress?.status !== 'finished'" variant="ghost" :disabled="marking" @click="mark(100)">Mark as finished</KButton>
          <p v-if="markProblem" class="k-alarm small" role="alert">{{ markProblem }}</p>
        </form>
        <div class="pair">
          <KButton :disabled="dirty || finding" @click="emit('compare')">Compare sources</KButton>
          <KButton :working="finding" :disabled="dirty" @click="emit('find')">{{ finding ? 'Looking' : 'Find details' }}</KButton>
        </div>
        <p v-if="dirty" class="k-muted small">Save or undo your changes to use these.</p>
        <p class="k-data k-muted file">{{ [item.format, formatBytes(item.size)].filter(Boolean).join(' · ') }}<br>{{ item.fileName }}</p>
      </div>

      <div class="main">
        <h1 class="k-book-title">{{ item.title || 'Untitled' }}</h1>
        <p class="byline k-muted">{{ authorsLine(item) || 'No author yet' }}</p>
        <button v-if="nextCount" type="button" class="peek" @click="showNext">
          <span v-for="book in nextCovers" :key="book.id" class="mini" aria-hidden="true"><KBookCover :src="book.coverUrl" thumb /></span>
          <span>{{ plural(nextCount, 'book') }} to read next</span>
        </button>
        <form id="book-form" @submit.prevent="emit('save')">
          <div class="field">
            <label for="f-type">Type</label>
            <div class="value"><select id="f-type" v-model="item.type" class="k-input" :class="{ 'is-changed': changed('type') }"><option v-for="[id, label] in TYPES" :key="id" :value="id">{{ label }}</option></select></div>
            <span class="source">{{ changed('type') ? 'Changed by you' : '' }}</span>
          </div>
          <div v-if="fromShelf && item.type === 'comic'" class="field">
            <label for="f-rtl">Right to left</label>
            <div class="value"><label class="check"><input id="f-rtl" v-model="item.rightToLeft" type="checkbox" :true-value="true" false-value="">For manga. Puts the halves of a double page in the right order on the Kindle.</label></div>
            <span class="source">{{ changed('rightToLeft') ? 'Changed by you' : '' }}</span>
          </div>
          <div v-for="field in FIELDS" :key="field.key" class="field">
            <label :for="`f-${field.key}`">{{ field.label }}</label>
            <div class="value">
              <template v-if="field.key === 'authors'">
                <input id="f-authors" v-model="authorsText" class="k-input" :class="{ 'is-changed': changed('authors') }" placeholder="Not set" aria-describedby="authors-help" @input="setAuthors">
                <p v-if="item.authors?.length > 1 || authorsText.includes(',')" id="authors-help" class="k-muted small">Put a semicolon between authors.</p>
              </template>
              <div v-else-if="field.key === 'tags'" class="k-input tags" :class="{ 'is-changed': changed('tags') }">
                <span v-for="tag in item.tags" :key="tag" class="tag">{{ tag }}<button type="button" :aria-label="`Remove tag ${tag}`" @click="item.tags = item.tags.filter(value => value !== tag)">×</button></span>
                <input id="f-tags" v-model="tagInput" placeholder="Add a tag" @keydown.enter.prevent="addTag" @blur="addTag">
              </div>
              <textarea v-else-if="field.key === 'description'" id="f-description" v-model="item.description" rows="6" class="k-input" :class="{ 'is-changed': changed('description') }" placeholder="Not set" />
              <input v-else-if="field.number" :id="`f-${field.key}`" v-model.number="item[field.key]" type="number" step="0.1" class="k-input" :class="{ 'is-changed': changed(field.key) }" placeholder="Not set">
              <input v-else :id="`f-${field.key}`" v-model="item[field.key]" class="k-input" :class="{ 'is-changed': changed(field.key), 'k-data': field.data }" placeholder="Not set">
            </div>
            <span class="source">{{ source(field.key) }}</span>
          </div>
        </form>
      </div>
    </div>

    <section v-if="saved.storygraph" class="insights" aria-labelledby="insights-title">
      <h2 id="insights-title">From StoryGraph</h2>
      <p class="muted">Reader-submitted signals. Not from the file.</p>
      <p v-if="saved.storygraph.rating" class="rating">{{ saved.storygraph.rating.toFixed(2) }} stars<span v-if="saved.storygraph.reviews"> · {{ saved.storygraph.reviews.toLocaleString() }} reviews</span></p>
      <div v-if="moodEntries.length" class="block">
        <h3>Moods</h3>
        <div v-for="[mood, percent] in moodEntries" :key="mood" class="mood">
          <span class="mood-name">{{ mood }}</span>
          <span class="mood-bar"><span :style="{ width: `${percent}%` }" /></span>
          <span class="mood-pct">{{ percent }}%</span>
        </div>
      </div>
      <div v-for="scale in scales" :key="scale.title" class="block">
        <h3>{{ scale.title }}</h3>
        <div class="triple">
          <span v-for="(label, index) in scale.labels" :key="label" class="triple-cell" :style="{ flex: `${scale.values[index] || 1} 1 0` }">{{ label }} {{ scale.values[index] }}%</span>
        </div>
      </div>
      <div v-if="warningGroups.length" class="block">
        <h3>Content warnings</h3>
        <div v-for="group in warningGroups" :key="group.severity">
          <h4>{{ group.severity }}</h4>
          <div class="warnings"><span v-for="warning in group.items" :key="warning.name">{{ warning.name }} <small>{{ warning.count }}</small></span></div>
        </div>
      </div>
      <a v-if="saved.storygraphUrl" :href="saved.storygraphUrl" target="_blank" rel="noreferrer">Open on StoryGraph</a>
    </section>

    <section v-if="saved.type === 'book'" ref="nextSection" class="next" tabindex="-1" aria-labelledby="next-title">
      <h2 id="next-title">Read next</h2>
      <p class="k-muted" role="status">{{ next.loading ? 'Looking for books like this one.' : next.off ? 'Suggestions come from Open Library, which is switched off in Settings.' : !next.error && !nextCount ? 'No suggestions yet. Filling in the author and tags gives Kindred more to go on.' : '' }}</p>
      <p v-if="next.error" class="k-alarm" role="alert">{{ next.error }} <KButton variant="ghost" @click="loadNext">Try again</KButton></p>
      <template v-for="group in next.groups" :key="group.id">
        <h3>{{ group.title }}</h3>
        <SuggestionGrid :books="group.books" :byline="group.id === 'similar'" @store="query => emit('store', query)" />
      </template>
    </section>
  </main>
  <div v-if="dirty || saving" class="savebar"><div>
    <span aria-live="polite"><strong>{{ plural(changes, 'change') }} not saved.</strong> <span class="k-muted">{{ fromShelf ? 'Saving updates your shelf copy only.' : 'Saving also updates the Kindle catalogue.' }}</span></span>
    <div class="actions"><KButton variant="ghost" :disabled="saving" @click="emit('undo')">Undo changes</KButton><KButton type="submit" form="book-form" variant="primary" :working="saving">{{ saving ? 'Saving' : 'Save' }}</KButton></div>
  </div></div>
</template>

<style scoped>
.peek { display: flex; align-items: center; gap: 6px; min-height: 44px; margin: -12px 0 24px; padding: 0; border: 0; background: none; font-weight: 600; text-decoration: underline; text-underline-offset: 4px; }
.mini { width: 36px; }
.mini + span:not(.mini) { margin-left: 8px; }
.insights { margin-top: 56px; padding-top: 24px; border-top: 2px solid var(--k-ink); display: grid; gap: 14px; }
.insights h2 { font-size: 24px; }
.insights h3 { font-size: 15px; margin-bottom: 6px; }
.insights h4 { font-size: 13px; text-transform: capitalize; margin: 8px 0 4px; }
.insights .rating { font-weight: 700; }
.insights .muted { color: var(--k-mid); font-size: 13px; }
.mood { display: grid; grid-template-columns: 110px 1fr 44px; align-items: center; gap: 8px; font-size: 13px; }
.mood-bar { height: 8px; border-radius: 99px; background: var(--k-line); overflow: hidden; }
.mood-bar span { display: block; height: 100%; background: var(--k-ink); }
.mood-pct { text-align: right; }
.triple { display: flex; gap: 3px; font-size: 12px; }
.triple-cell { padding: 6px 8px; border-radius: 6px; background: var(--k-paper-2, #eee); white-space: nowrap; overflow: hidden; }
.warnings { display: flex; flex-wrap: wrap; gap: 6px; }
.warnings span { border: 1px solid var(--k-line); border-radius: 6px; padding: 3px 7px; font-size: 12px; }
.warnings small { color: var(--k-mid); }
.next { margin-top: 56px; padding-top: 24px; border-top: 2px solid var(--k-ink); scroll-margin-top: 80px; outline: 0; }
.next > p:empty { display: none; }
.next h2 { font-size: 26px; }
.next h3 { margin: 28px 0 14px; font-size: 18px; }
.book { max-width: 1180px; padding-top: 24px; }
.layout { display: flex; flex-wrap: wrap; gap: 36px 64px; padding-top: 16px; }
.side { flex: 1 1 280px; max-width: 320px; display: flex; flex-direction: column; gap: 20px; }
.stand { border-bottom: 2px solid var(--k-ink); font-size: 26px; }
.stand .k-cover { max-width: 288px; }
.where { display: flex; align-items: center; gap: 9px; }
.progress { display: flex; flex-direction: column; gap: 6px; padding: 14px 0; border-block: 1px solid var(--k-line); }
.set { display: flex; align-items: center; gap: 8px; margin-top: 4px; }
.set label { flex: 1; font-weight: 600; }
.set .k-input { width: 76px; }
.pair { display: flex; flex-wrap: wrap; gap: 10px; }
.pair > * { flex: 1 1 auto; }
.small { font-size: 13px; }
.file { font-size: 13px; line-height: 1.6; overflow-wrap: anywhere; }
.main { flex: 999 1 480px; min-width: 0; }
.main h1 { font-size: clamp(30px, 4vw, 48px); line-height: 1.1; }
.byline { margin: 10px 0 28px; font-size: 18px; }
#book-form { border-top: 2px solid var(--k-ink); }
.field { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 20px; padding: 9px 0; border-bottom: 1px solid var(--k-line); }
.field label { flex: 0 0 124px; font-weight: 600; }
.value { flex: 999 1 260px; min-width: 0; }
.field .check { display: flex; align-items: center; gap: 10px; min-height: 44px; font-weight: 400; }
.check input { flex: none; width: 20px; height: 20px; accent-color: var(--k-ink); }
.value .small { margin-top: 5px; }
.source { flex: 0 0 124px; color: var(--k-mid); font-size: 13px; }
.value .k-data { font-size: 16px; }
.tags { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; padding: 6px 8px; }
.tags:focus-within { outline: 2px solid var(--k-ink); outline-offset: 3px; }
.tag { display: inline-flex; align-items: center; max-width: 100%; padding-left: 9px; border: 1px solid currentColor; border-radius: 4px; font-size: 14px; overflow-wrap: anywhere; }
.tag button { align-self: stretch; min-width: 28px; min-height: 28px; padding: 0; border: 0; background: none; }
.tags input { flex: 1 1 110px; min-width: 0; min-height: 30px; padding: 0 4px; border: 0; outline: 0; background: none; }
.tags input::placeholder { color: inherit; opacity: .75; }
</style>
