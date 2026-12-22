<script setup>
import { computed, ref, watch } from 'vue';
import { ChevronLeft } from 'lucide-vue-next';
import { KBookCover, KButton, KPairMark } from '@kindred/ui';
import ReadingBar from '../components/ReadingBar.vue';
import SuggestionGrid from '../components/SuggestionGrid.vue';
import RatePrompt from '../components/RatePrompt.vue';
import { getSeriesGaps, getStoryGraphPreview, setFavorite, setMyTags, setUpNext } from '../api/storygraph.js';
import { getRecommendations, getStorygraphSimilar } from '../api/library.js';
import { useReading } from '../composables/useReading.js';
import { STATUS_LABEL, subjectsOfItem, topicSources } from '../library/storygraph.js';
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
  askingStoryGraph: Boolean,
});
const emit = defineEmits(['back', 'save', 'undo', 'find', 'storygraph', 'compare', 'send', 'delete-from-kindle', 'delete-from-shelf', 'store', 'like']);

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

// The page opens as a read-only view; the form is one click away and stays
// open while there are unsaved changes.
const editing = ref(false);
const showForm = computed(() => editing.value || dirty.value);
watch(() => props.saved.id, () => { editing.value = false; });
watch(() => props.saving, (now, before) => { if (before && !now && !dirty.value) editing.value = false; });
const languageName = code => {
  try { return (code && new Intl.DisplayNames(['en'], { type: 'language' }).of(code)) || code; } catch { return code; }
};
const typeName = computed(() => TYPES.find(([id]) => id === props.item.type)?.[1] || '');
const seriesLine = computed(() => props.item.series ? `${props.item.series}${props.item.seriesIndex != null && props.item.seriesIndex !== '' ? ` #${props.item.seriesIndex}` : ''}` : '');
const facts = computed(() => [
  ['Type', props.item.type !== 'book' ? typeName.value : ''],
  ['Publisher', props.item.publisher],
  ['Language', languageName(props.item.language)],
  ['ISBN', props.item.isbn, true],
  ['ASIN', props.item.asin, true],
  ['Reading', props.item.type === 'comic' && props.item.rightToLeft ? 'Right to left' : ''],
].filter(([, value]) => value));
const paragraphs = computed(() => String(props.item.description || '').split(/\n\s*\n|\n/).map(line => line.trim()).filter(Boolean));
const longDescription = computed(() => paragraphs.value.length > 3 || String(props.item.description || '').length > 700);
const descriptionOpen = ref(false);
watch(() => props.saved.id, () => { descriptionOpen.value = false; });
// StoryGraph's "who is this for" line; yours once it knows what you like.
const preview = ref(null);
const seriesGap = ref(null);
const inUpNext = ref(false);
const upNextBusy = ref(false);
watch(() => [props.saved.id, props.saved.storygraphId], async ([id, storygraphId]) => {
  preview.value = null;
  seriesGap.value = null;
  inUpNext.value = Boolean(props.saved.upNext);
  if (!storygraphId) return;
  const [answer, gaps] = await Promise.all([
    getStoryGraphPreview(props.libraryId, id).catch(() => null),
    props.saved.storygraphSeriesId ? getSeriesGaps().catch(() => null) : null,
  ]);
  if (props.saved.id !== id) return;
  preview.value = answer?.preview || null;
  seriesGap.value = gaps?.series?.find(entry => entry.seriesId === props.saved.storygraphSeriesId) || null;
}, { immediate: true });
// Favourite and your own tags: kept here and on StoryGraph.
const favorite = ref(false);
const myTags = ref([]);
const myTagInput = ref('');
const mineBusy = ref(false);
const mineProblem = ref('');
watch(() => props.saved.id, () => {
  favorite.value = Boolean(props.saved.storygraphFavorite);
  myTags.value = [...(props.saved.myTags || [])];
  myTagInput.value = '';
  mineProblem.value = '';
}, { immediate: true });
async function mine(work) {
  mineBusy.value = true;
  mineProblem.value = '';
  try { await work(); } catch (error) { mineProblem.value = error.message; } finally { mineBusy.value = false; }
}
const flipFavorite = () => mine(async () => { favorite.value = (await setFavorite(props.saved.id, !favorite.value)).favorite; });
const saveMyTags = next => mine(async () => { myTags.value = (await setMyTags(props.saved.id, next)).tags; myTagInput.value = ''; });
const addMyTag = () => { const tag = myTagInput.value.trim().toLowerCase(); if (tag && !myTags.value.includes(tag)) saveMyTags([...myTags.value, tag]); };
async function flipUpNext() {
  upNextBusy.value = true;
  try { await setUpNext(props.saved.id, !inUpNext.value); inUpNext.value = !inUpNext.value; }
  finally { upNextBusy.value = false; }
}
const finishedHere = computed(() => props.saved.storygraphId && (props.saved.storygraphRatePending || props.saved.storygraphRating || (progress.value?.status === 'finished' && props.saved.storygraphStatus === 'read')));
const rateDone = ref(false);
watch(() => props.saved.id, () => { rateDone.value = false; });
const quickInsight = computed(() => {
  const data = props.saved.storygraph;
  if (!data) return '';
  const pace = data.pace && Object.entries(data.pace).sort((left, right) => right[1] - left[1])[0]?.[0];
  const moods = Object.entries(data.moods || {}).sort((left, right) => right[1] - left[1]).slice(0, 3).map(([mood]) => mood);
  return [data.rating && `${data.rating.toFixed(2)} on StoryGraph`, pace && `${pace}-paced`, moods.join(', ')].filter(Boolean).join(' · ');
});
function showInsights() { document.getElementById('insights-title')?.scrollIntoView({ behavior: 'smooth', block: 'start' }); }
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
    const [{ off = false, series, author, similar }, storyGraph] = await Promise.all([
      getRecommendations(props.libraryId, props.saved.id),
      props.saved.storygraphId ? getStorygraphSimilar(props.saved.storygraphId).catch(() => ({ books: [] })) : { books: [] },
    ]);
    const groups = off ? [] : [
      { id: 'series', title: `More in ${series.name}`, books: series.books },
      { id: 'author', title: `More by ${author.name.split(', ').reverse().join(' ')}`, books: author.books },
      { id: 'storygraph', title: 'Similar on StoryGraph', books: storyGraph.books || [] },
      { id: 'similar', title: similar.genre ? `Well liked in ${similar.genre}` : 'Similar books', books: similar.books },
    ].filter(group => group.books.length);
    next.value = { loading: false, error: '', off, groups };
  } catch (error) { next.value = { loading: false, error: error.message, off: false, groups: [] }; }
}
// The page is rebuilt for each book, and better details make for better suggestions.
watch(() => JSON.stringify([props.saved.title, props.saved.authors, props.saved.tags, props.saved.storygraphId]), loadNext, { immediate: true });
// Moods most readers picked get a bar; the long tail is one line.
const moodEntries = computed(() => Object.entries(props.saved.storygraph?.moods || {}).sort((left, right) => right[1] - left[1]));
const mainMoods = computed(() => moodEntries.value.filter(([, percent], index) => percent >= 10 || index < 3));
const otherMoods = computed(() => moodEntries.value.slice(mainMoods.value.length));
const scales = computed(() => {
  const data = props.saved.storygraph || {};
  const yesNo = ['Yes', 'Complicated', 'No'];
  return [
    { title: 'Pace', values: data.pace && [data.pace.fast, data.pace.medium, data.pace.slow], labels: ['Fast', 'Medium', 'Slow'] },
    { title: 'Plot or character driven?', values: data.driven && [data.driven.plot, data.driven.mixed, data.driven.character], labels: ['Plot', 'A mix', 'Character'] },
    { title: 'Strong character development?', values: data.development && [data.development.yes, data.development.complicated, data.development.no], labels: yesNo },
    { title: 'Loveable characters?', values: data.loveable && [data.loveable.yes, data.loveable.complicated, data.loveable.no], labels: yesNo },
    { title: 'Diverse cast?', values: data.diverse && [data.diverse.yes, data.diverse.complicated, data.diverse.no], labels: yesNo },
    { title: 'Flaws a main focus?', values: data.flaws && [data.flaws.yes, data.flaws.complicated, data.flaws.no], labels: yesNo },
  ].filter(scale => scale.values)
    .map(scale => ({ ...scale, parts: scale.labels.map((label, index) => ({ label, percent: scale.values[index] || 0 })) }));
});
// Most-reported first; a long list folds after the first few.
const WARNINGS_SHOWN = 8;
// How much of it readers said there is.
const DEPTH = { graphic: 'A lot', moderate: 'Some', minor: 'In passing' };
const warningGroups = computed(() => ['graphic', 'moderate', 'minor']
  .map(severity => {
    const items = [...(props.saved.storygraph?.warnings?.[severity] || [])].sort((left, right) => (right.count || 0) - (left.count || 0));
    return { severity, shown: items.slice(0, WARNINGS_SHOWN), more: items.slice(WARNINGS_SHOWN) };
  })
  .filter(group => group.shown.length));
// The other sources: Hardcover's warnings with counts, DoesTheDogDie's yes and no.
const hardcoverWarnings = computed(() => props.saved.hardcover?.warnings || []);
const dddYes = computed(() => props.saved.ddd?.yes || []);
const dddNo = computed(() => props.saved.ddd?.no || []);
const hardcoverGenres = computed(() => (props.saved.hardcover?.genres || []).slice(0, 6).map(genre => genre.name));
const hasTopics = computed(() => warningGroups.value.length || hardcoverWarnings.value.length || dddYes.value.length || dddNo.value.length);
// Every source at once, in Kindred's standard names; what each source said sits behind it.
const mergedTopics = computed(() => topicSources(props.saved));
const standardTopics = computed(() => mergedTopics.value.filter(entry => entry.standard));
const otherTopics = computed(() => mergedTopics.value.filter(entry => !entry.standard));
const topicTitle = entry => [`From ${entry.sources.join(', ')}`, ...(entry.details.length ? [`Said as: ${entry.details.join('; ')}`] : [])].join('\n');
const FACET_LABEL = { genre: 'Genre', theme: 'Themes', setting: 'Setting', audience: 'For', form: 'Form', other: 'Also tagged' };
const aboutGroups = computed(() => {
  const groups = {};
  for (const entry of subjectsOfItem(props.saved)) (groups[entry.facet] ||= []).push(entry);
  return Object.entries(FACET_LABEL).filter(([facet]) => groups[facet]).map(([facet, label]) => ({ facet, label, entries: groups[facet] }));
});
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
        <div v-if="!showForm" class="view">
          <p v-if="seriesLine" class="series">{{ seriesLine }}</p>
          <button v-if="quickInsight" type="button" class="insight-line" @click="showInsights">{{ quickInsight }}<span v-if="STATUS_LABEL[saved.storygraphStatus]"> · {{ STATUS_LABEL[saved.storygraphStatus] }} on StoryGraph</span></button>
          <p v-else-if="saved.type === 'book'" class="insight-line none">No StoryGraph moods yet. <KButton variant="ghost" :working="askingStoryGraph" @click="emit('storygraph')">{{ askingStoryGraph ? 'Looking' : 'Get from StoryGraph' }}</KButton></p>
          <p v-if="preview?.personal || preview?.general" class="preview"><span class="k-muted">{{ preview.personal ? 'For you' : 'For readers' }}</span> {{ preview.personal || preview.general }} <span class="sgai" title="Written by SGAI, StoryGraph's own AI. It runs on StoryGraph; your reading data stays there.">SGAI</span></p>
          <div v-if="seriesGap" class="gap">
            <p><span class="k-muted">{{ seriesGap.series }}</span> You have {{ seriesGap.have.map(index => `#${index}`).join(', ') }} of {{ seriesGap.total }}.</p>
            <ul>
              <li v-for="book in [...seriesGap.missing, seriesGap.next].filter(Boolean)" :key="book.id">
                <span>#{{ book.seriesIndex }} {{ book.title }}<span class="k-muted"> · {{ seriesGap.missing.includes(book) ? 'missing' : 'next' }}</span></span>
                <KButton variant="ghost" @click="emit('store', `${book.title} ${book.authors?.[0] || ''}`.trim())">Find copies</KButton>
              </li>
            </ul>
          </div>
          <div v-if="finishedHere && !rateDone" class="rated"><RatePrompt :item="saved" @done="rateDone = true" /></div>
          <ul v-if="item.tags?.length" class="chips" aria-label="Tags"><li v-for="tag in item.tags" :key="tag">{{ tag }}</li></ul>
          <div v-if="paragraphs.length" class="description" :class="{ clamped: longDescription && !descriptionOpen }">
            <p v-for="(paragraph, index) in paragraphs" :key="index">{{ paragraph }}</p>
          </div>
          <button v-if="longDescription" type="button" class="more" :aria-expanded="descriptionOpen" @click="descriptionOpen = !descriptionOpen">{{ descriptionOpen ? 'Show less' : 'Read more' }}</button>
          <p v-if="!paragraphs.length && !facts.length && !item.tags?.length" class="k-muted">No details yet. Find details fills them in from the book sources, or add them yourself.</p>
          <dl v-if="facts.length" class="facts">
            <template v-for="[label, value, data] in facts" :key="label"><dt>{{ label }}</dt><dd :class="{ 'k-data': data }">{{ value }}</dd></template>
          </dl>
          <div class="view-actions">
            <KButton class="edit" @click="editing = true">Edit details</KButton>
            <KButton v-if="onShelf && libraryId && fromShelf && progress?.status !== 'finished'" variant="ghost" :working="upNextBusy" :aria-pressed="inUpNext" @click="flipUpNext">{{ inUpNext ? 'In Up Next. Take out' : 'Add to Up Next' }}</KButton>
            <KButton v-if="saved.type !== 'comic'" variant="ghost" @click="emit('like', saved.id)">More like this</KButton>
            <KButton v-if="saved.storygraphId" variant="ghost" class="heart" :disabled="mineBusy" :aria-pressed="favorite" @click="flipFavorite"><span aria-hidden="true">{{ favorite ? '♥' : '♡' }}</span> {{ favorite ? 'Favourite' : 'Add to favourites' }}</KButton>
          </div>
          <div class="mine">
            <span class="k-muted">Your tags</span>
            <button v-for="tag in myTags" :key="tag" type="button" class="mytag" :aria-label="`Remove your tag ${tag}`" :disabled="mineBusy" @click="saveMyTags(myTags.filter(entry => entry !== tag))">{{ tag }} <span aria-hidden="true">×</span></button>
            <form @submit.prevent="addMyTag"><input v-model="myTagInput" :disabled="mineBusy" aria-label="Add your own tag" placeholder="add a tag" maxlength="40"></form>
            <span v-if="saved.storygraphId" class="k-muted small">also on StoryGraph</span>
          </div>
          <p v-if="mineProblem" class="k-alarm" role="alert">{{ mineProblem }}</p>
        </div>
        <template v-else>
        <div class="form-head"><h2>Edit details</h2><KButton v-if="!dirty" variant="ghost" @click="editing = false">Done</KButton></div>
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
        </template>
      </div>
    </div>

    <section v-if="saved.storygraph" class="insights" aria-labelledby="insights-title">
      <header>
        <h2 id="insights-title">From StoryGraph</h2>
        <p class="muted">What readers reported on StoryGraph, not what is in the file. <a v-if="saved.storygraphUrl" :href="saved.storygraphUrl" target="_blank" rel="noreferrer">Open on StoryGraph</a> · <button type="button" class="linkish" :disabled="askingStoryGraph" @click="emit('storygraph')">{{ askingStoryGraph ? 'Refreshing' : 'Refresh' }}</button></p>
        <p v-if="saved.storygraph.rating" class="rating">{{ saved.storygraph.rating.toFixed(2) }} stars<span v-if="saved.storygraph.reviews" class="muted"> from {{ saved.storygraph.reviews.toLocaleString() }} reviews</span></p>
      </header>
      <div v-if="mainMoods.length" class="block">
        <h3>Moods</h3>
        <div v-for="[mood, percent] in mainMoods" :key="mood" class="mood">
          <span class="mood-name">{{ mood }}</span>
          <span class="bar" aria-hidden="true"><span :style="{ width: `${percent}%` }" /></span>
          <span class="mood-pct">{{ percent }}%</span>
        </div>
        <p v-if="otherMoods.length" class="muted">Also {{ otherMoods.map(([mood, percent]) => `${mood} ${percent}%`).join(', ') }}</p>
      </div>
      <div class="scales">
        <div v-for="scale in scales" :key="scale.title" class="block">
          <h3>{{ scale.title }}</h3>
          <span class="stack" aria-hidden="true"><span v-for="(part, index) in scale.parts" :key="part.label" :class="`tone-${index}`" :style="{ width: `${part.percent}%` }" /></span>
          <p class="legend"><span v-for="(part, index) in scale.parts" :key="part.label"><i :class="`tone-${index}`" aria-hidden="true" />{{ part.label }} {{ part.percent }}%</span></p>
        </div>
      </div>
      <div v-if="aboutGroups.length" class="block">
        <h3>About</h3>
        <div v-for="group in aboutGroups" :key="group.facet" class="severity">
          <h4>{{ group.label }}</h4>
          <div class="warnings"><span v-for="entry in group.entries" :key="entry.name" :title="`From ${entry.sources.join(', ')}`">{{ entry.name }}<small v-if="entry.sources.length > 1"> ×{{ entry.sources.length }}</small></span></div>
        </div>
        <p class="muted">Genres and themes from every source, in one set of names. ×2 means two sources agree.</p>
      </div>
      <div v-if="hasTopics" class="block">
        <h3>What’s in it</h3>
        <div v-if="standardTopics.length" class="severity">
          <h4>All sources</h4>
          <div class="warnings"><span v-for="entry in standardTopics" :key="entry.name" :title="topicTitle(entry)">{{ entry.name }}<small v-if="entry.sources.length > 1"> ×{{ entry.sources.length }}</small></span></div>
          <details v-if="otherTopics.length">
            <summary>{{ otherTopics.length }} more, in the sources’ own words</summary>
            <div class="warnings"><span v-for="entry in otherTopics" :key="entry.name" :title="topicTitle(entry)">{{ entry.name }}</span></div>
          </details>
          <p class="muted">StoryGraph, Hardcover and DoesTheDogDie together. Hover a topic for who said it and how.</p>
        </div>
        <details class="by-source">
        <summary>By source</summary>
        <div v-for="group in warningGroups" :key="group.severity" class="severity">
          <h4>{{ DEPTH[group.severity] }}</h4>
          <div class="warnings">
            <span v-for="warning in group.shown" :key="warning.name">{{ warning.name }}<small v-if="warning.count"> {{ warning.count }}</small></span>
          </div>
          <details v-if="group.more.length">
            <summary>{{ group.more.length }} more</summary>
            <div class="warnings"><span v-for="warning in group.more" :key="warning.name">{{ warning.name }}<small v-if="warning.count"> {{ warning.count }}</small></span></div>
          </details>
        </div>
        <p v-if="warningGroups.length" class="muted">Topics readers noted on StoryGraph. The number is how many of them did.</p>
        <div v-if="hardcoverWarnings.length" class="severity">
          <h4>On Hardcover</h4>
          <div class="warnings">
            <span v-for="warning in hardcoverWarnings.slice(0, WARNINGS_SHOWN)" :key="warning.name">{{ warning.name }}<small v-if="warning.count"> {{ warning.count }}</small></span>
          </div>
          <details v-if="hardcoverWarnings.length > WARNINGS_SHOWN">
            <summary>{{ hardcoverWarnings.length - WARNINGS_SHOWN }} more</summary>
            <div class="warnings"><span v-for="warning in hardcoverWarnings.slice(WARNINGS_SHOWN)" :key="warning.name">{{ warning.name }}<small v-if="warning.count"> {{ warning.count }}</small></span></div>
          </details>
        </div>
        <div v-if="dddYes.length" class="severity">
          <h4>DoesTheDogDie: yes</h4>
          <div class="warnings">
            <span v-for="answer in dddYes.slice(0, WARNINGS_SHOWN)" :key="answer.name" :title="`${answer.yes} said yes, ${answer.no} said no`">{{ answer.name }}<small> {{ answer.yes }}/{{ answer.yes + answer.no }}</small></span>
          </div>
          <details v-if="dddYes.length > WARNINGS_SHOWN">
            <summary>{{ dddYes.length - WARNINGS_SHOWN }} more</summary>
            <div class="warnings"><span v-for="answer in dddYes.slice(WARNINGS_SHOWN)" :key="answer.name" :title="`${answer.yes} said yes, ${answer.no} said no`">{{ answer.name }}<small> {{ answer.yes }}/{{ answer.yes + answer.no }}</small></span></div>
          </details>
        </div>
        <details v-if="dddNo.length" class="severity">
          <summary>DoesTheDogDie: {{ dddNo.length }} things readers say are not in it</summary>
          <div class="warnings none"><span v-for="answer in dddNo" :key="answer.name" :title="`${answer.no} said no, ${answer.yes} said yes`">{{ answer.name }}</span></div>
        </details>
        <p v-if="hardcoverWarnings.length || dddYes.length || dddNo.length" class="muted">
          <template v-if="saved.hardcover?.url"><a :href="saved.hardcover.url" target="_blank" rel="noreferrer">Hardcover</a> counts readers per warning<template v-if="hardcoverGenres.length">; genres there: {{ hardcoverGenres.join(', ') }}</template>. </template>
          <template v-if="saved.ddd?.url"><a :href="saved.ddd.url" target="_blank" rel="noreferrer">DoesTheDogDie</a> shows yes votes out of all votes.</template>
        </p>
        </details>
      </div>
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
.view { display: grid; gap: 18px; margin-top: 8px; padding-top: 24px; border-top: 2px solid var(--k-ink); }
.view .series { font-weight: 600; }
.insight-line { justify-self: start; padding: 0; border: 0; background: none; color: var(--k-mid); font-size: 14px; text-align: left; text-decoration: underline; text-decoration-color: var(--k-line); text-underline-offset: 4px; }
.insight-line:hover { color: var(--k-ink); }
.insight-line.none { display: flex; align-items: center; gap: 8px; text-decoration: none; }
.chips { display: flex; flex-wrap: wrap; gap: 6px; margin: 0; padding: 0; list-style: none; }
.chips li { border: 1px solid var(--k-line); border-radius: 99px; padding: 4px 11px; font-size: 13px; }
.description { display: grid; gap: 12px; max-width: 68ch; font-size: 16px; line-height: 1.6; }
.description.clamped { max-height: 13em; overflow: hidden; -webkit-mask-image: linear-gradient(#000 70%, transparent); mask-image: linear-gradient(#000 70%, transparent); }
.more { justify-self: start; margin-top: -8px; padding: 0; border: 0; background: none; font-weight: 600; text-decoration: underline; text-underline-offset: 4px; }
.facts { display: grid; grid-template-columns: max-content 1fr; gap: 8px 28px; margin: 4px 0 0; padding-top: 16px; border-top: 1px solid var(--k-line); font-size: 14px; }
.facts dt { color: var(--k-mid); }
.facts dd { margin: 0; }
.view-actions { display: flex; flex-wrap: wrap; gap: 8px; }
.heart[aria-pressed="true"] span { color: #c2410c; }
.mine { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; font-size: 14px; }
.mine .k-muted:first-child { margin-right: 4px; font-size: 12px; font-weight: 600; letter-spacing: .04em; text-transform: uppercase; }
.mytag { padding: 3px 9px; border: 1px solid var(--k-ink); border-radius: 99px; background: none; font-size: 13px; }
.mine input { width: 120px; padding: 3px 9px; border: 1px dashed var(--k-line); border-radius: 99px; background: none; color: var(--k-ink); font: inherit; font-size: 13px; }
.mine .small { font-size: 12px; }
.sgai { margin-left: 4px; padding: 1px 5px; border: 1px solid var(--k-line); border-radius: 4px; color: var(--k-mid); font-size: 10.5px; font-weight: 600; letter-spacing: .04em; vertical-align: 1px; }
.preview { max-width: 62ch; font-size: 15px; line-height: 1.5; }
.preview .k-muted, .gap .k-muted:first-child { margin-right: 6px; font-size: 12px; font-weight: 600; letter-spacing: .04em; text-transform: uppercase; }
.gap { display: grid; gap: 6px; padding: 12px 14px; border: 1px solid var(--k-line); border-radius: 8px; }
.gap li { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 4px 12px; font-size: 15px; }
.rated { padding: 14px; border: 1px solid var(--k-line); border-radius: 8px; }
.form-head { display: flex; align-items: center; justify-content: space-between; margin: 8px 0 12px; }
.form-head h2 { font-size: 18px; }
.peek { display: flex; align-items: center; gap: 6px; min-height: 44px; margin: -12px 0 24px; padding: 0; border: 0; background: none; font-weight: 600; text-decoration: underline; text-underline-offset: 4px; }
.mini { width: 36px; }
.mini + span:not(.mini) { margin-left: 8px; }
.insights { margin-top: 56px; padding-top: 24px; border-top: 2px solid var(--k-ink); display: grid; gap: 24px; }
.insights header { display: grid; gap: 6px; }
.insights h2 { font-size: 24px; }
.insights h3 { font-size: 15px; margin-bottom: 8px; }
.insights h4 { font-size: 13px; text-transform: capitalize; margin: 10px 0 6px; }
.insights .rating { font-weight: 700; }
.linkish { padding: 0; border: 0; background: none; color: inherit; font: inherit; text-decoration: underline; text-underline-offset: 3px; }
.insights .muted { color: var(--k-mid); font-size: 13px; font-weight: 400; }
.mood { display: grid; grid-template-columns: 110px 1fr 44px; align-items: center; gap: 8px; font-size: 13px; margin-bottom: 4px; text-transform: capitalize; }
.mood + .muted { margin-top: 6px; }
.bar { height: 8px; border-radius: 99px; background: var(--k-line); overflow: hidden; }
.bar span { display: block; height: 100%; background: var(--k-ink); }
.mood-pct { text-align: right; font-variant-numeric: tabular-nums; }
.scales { display: grid; grid-template-columns: repeat(auto-fill, minmax(240px, 1fr)); gap: 20px 32px; }
.stack { display: flex; gap: 2px; height: 10px; border-radius: 99px; overflow: hidden; background: var(--k-line); }
.stack span { display: block; height: 100%; }
.tone-0 { background: var(--k-ink); }
.tone-1 { background: color-mix(in srgb, var(--k-ink) 50%, transparent); }
.tone-2 { background: color-mix(in srgb, var(--k-ink) 22%, transparent); }
.legend { display: flex; flex-wrap: wrap; gap: 4px 12px; margin-top: 6px; font-size: 12px; font-variant-numeric: tabular-nums; }
.legend i { display: inline-block; width: 8px; height: 8px; border-radius: 99px; margin-right: 5px; }
.warnings { display: flex; flex-wrap: wrap; gap: 6px; }
.warnings span { border: 1px solid var(--k-line); border-radius: 6px; padding: 3px 7px; font-size: 12px; }
.warnings small { color: var(--k-mid); font-variant-numeric: tabular-nums; }
.severity details { margin-top: 6px; }
.severity summary { cursor: pointer; font-size: 12px; color: var(--k-mid); margin-bottom: 6px; }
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
.by-source { margin-top: 10px; }
.by-source > summary { cursor: pointer; font-weight: 600; }
.tags { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; padding: 6px 8px; }
.tags:focus-within { outline: 2px solid var(--k-ink); outline-offset: 3px; }
.tag { display: inline-flex; align-items: center; max-width: 100%; padding-left: 9px; border: 1px solid currentColor; border-radius: 4px; font-size: 14px; overflow-wrap: anywhere; }
.tag button { align-self: stretch; min-width: 28px; min-height: 28px; padding: 0; border: 0; background: none; }
.tags input { flex: 1 1 110px; min-width: 0; min-height: 30px; padding: 0 4px; border: 0; outline: 0; background: none; }
.tags input::placeholder { color: inherit; opacity: .75; }
</style>
