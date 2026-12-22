<script setup>
import { computed, ref } from 'vue';
import { KBookCover, KButton, KEmptyState, KPairMark } from '@kindred/ui';
import ReadingBar from '../components/ReadingBar.vue';
import CoverBadges from '../components/CoverBadges.vue';
import { barOf, matchesMood, matchesTopics, moodsOf, paceOf, subjectsOfItem, topicSources } from '../library/storygraph.js';
import { useReading } from '../composables/useReading.js';
import { authorsLine, isMissingDetails, isOnKindle, plural } from '../library/books.js';

const props = defineProps({
  items: { type: Array, required: true },
  search: { type: Function, required: true },
  searching: Boolean,
  picked: { type: Array, required: true },
  sendingId: { type: String, default: '' },
  failedId: { type: String, default: '' },
  kindleLibrary: { type: Object, default: null },
  kindleItems: { type: Array, required: true },
  kindleStatus: { type: String, required: true },
  adding: Boolean,
  importing: Boolean,
  enriching: Boolean,
  enrichmentJob: { type: Object, default: null },
});
const emit = defineEmits(['open', 'update:picked', 'send', 'delete', 'add', 'import-goodreads', 'fill', 'recheck', 'store']);

const { progressOf } = useReading();
const addInput = ref(null);
const goodreadsInput = ref(null);
const filter = ref('all');
const filters = [
  { id: 'all', label: 'All', test: () => true },
  { id: 'off', label: 'Not on Kindle', test: item => !isOnKindle(item) },
  { id: 'missing', label: 'Missing details', test: isMissingDetails },
];
const kinds = [
  { id: 'book', label: 'Books' },
  { id: 'comic', label: 'Comics' },
  { id: 'periodical', label: 'Periodicals' },
  { id: 'document', label: 'Documents' },
];
const kind = ref('book');
const inKind = item => item.type === kind.value || (!item.type && kind.value === 'book');
const countKind = id => props.items.filter(item => (item.type || 'book') === id).length;
const kindLabel = computed(() => kinds.find(entry => entry.id === kind.value).label.toLowerCase());
// Mood and pace come from StoryGraph; only those some book here has are offered.
const moods = ref([]);
const paces = ref([]);
// Short books: StoryGraph's page count for the edition it found.
const SHORT = 300;
// From StoryGraph's other bars: what drives the story, and its characters.
const STORY = [
  { id: 'plot', label: 'plot-driven', test: item => barOf(item, 'driven') === 'plot' },
  { id: 'character', label: 'character-driven', test: item => barOf(item, 'driven') === 'character' },
  { id: 'loveable', label: 'lovable characters', test: item => barOf(item, 'loveable') === 'yes' },
  { id: 'diverse', label: 'diverse cast', test: item => barOf(item, 'diverse') === 'yes' },
  { id: 'growth', label: 'characters change', test: item => barOf(item, 'development') === 'yes' },
];
const story = ref([]);
const short = ref(false);
const withMood = item => matchesMood(item, moods.value, paces.value) && aboutFits(item) && story.value.every(id => STORY.find(entry => entry.id === id).test(item)) && (!short.value || (item.storygraphPages && item.storygraphPages < SHORT)) && matchesTopics(item, topicFilter.value);
const hasShort = computed(() => props.items.filter(inKind).some(item => item.storygraphPages && item.storygraphPages < SHORT));
// About: standard genres and themes from every source; a book must have each one picked.
const about = ref([]);
const aboutChoices = computed(() => {
  const counts = {};
  for (const item of props.items.filter(inKind)) for (const { name, facet } of subjectsOfItem(item)) if (facet !== 'other') counts[name] = (counts[name] || 0) + 1;
  return Object.entries(counts).sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0])).map(([name]) => name);
});
const allAbout = ref(false);
const ABOUT_SHOWN = 14;
const shownAbout = computed(() => (allAbout.value ? aboutChoices.value : aboutChoices.value.slice(0, ABOUT_SHOWN)).filter(name => !about.value.includes(name)).sort(byName));
function aboutFits(item) {
  if (!about.value.length) return true;
  const own = new Set(subjectsOfItem(item).map(entry => entry.name));
  return about.value.every(name => own.has(name));
}
const flipAbout = name => { about.value = about.value.includes(name) ? about.value.filter(entry => entry !== name) : [...about.value, name]; };
// What's in it: each topic goes off, then "with", then "without".
const topics = ref({});
const topicChoices = computed(() => {
  const counts = {};
  const standard = new Set();
  for (const item of props.items.filter(inKind)) {
    for (const { name, standard: known } of topicSources(item)) { counts[name] = (counts[name] || 0) + 1; if (known) standard.add(name); }
  }
  // Standard names first; DoesTheDogDie's own questions after them, under "All".
  return Object.entries(counts).sort((left, right) => standard.has(right[0]) - standard.has(left[0]) || right[1] - left[1] || left[0].localeCompare(right[0])).map(([topic]) => topic);
});
const TOPICS_SHOWN = 16;
const allTopics = ref(false);
const topicFind = ref('');
const topicAny = ref(false);
const byName = (a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' });
// Your picks first, then A to Z: the most common ones, or all, or what you typed.
const pickedTopics = computed(() => Object.keys(topics.value).sort(byName));
const shownTopics = computed(() => {
  const find = topicFind.value.trim().toLowerCase();
  let rest = topicChoices.value.filter(topic => !(topic in topics.value));
  if (find) rest = rest.filter(topic => topic.toLowerCase().includes(find));
  else if (!allTopics.value) rest = rest.slice(0, TOPICS_SHOWN);
  return rest.sort(byName);
});
const cycleTopic = topic => {
  const next = { ...topics.value };
  const now = next[topic];
  if (!now) next[topic] = 'with';
  else if (now === 'with') next[topic] = 'without';
  else delete next[topic];
  topics.value = next;
};
const topicFilter = computed(() => ({
  with: Object.keys(topics.value).filter(topic => topics.value[topic] === 'with'),
  without: Object.keys(topics.value).filter(topic => topics.value[topic] === 'without'),
  any: topicAny.value,
}));
const topicLabel = topic => (topics.value[topic] === 'without' ? `no ${topic.toLowerCase()}` : topic.toLowerCase());
const moodOn = computed(() => about.value.length || moods.value.length || paces.value.length || short.value || story.value.length || Object.keys(topics.value).length);
const clearMoods = () => { about.value = []; moods.value = []; paces.value = []; short.value = false; story.value = []; topics.value = {}; };
const moodChoices = computed(() => {
  const counts = {};
  for (const item of props.items.filter(inKind)) for (const mood of moodsOf(item)) counts[mood] = (counts[mood] || 0) + 1;
  return Object.entries(counts).sort((left, right) => right[1] - left[1]).map(([mood]) => mood);
});
const paceChoices = computed(() => ['fast', 'medium', 'slow'].filter(pace => props.items.filter(inKind).some(item => paceOf(item) === pace)));
const lists = { moods, paces, story };
const storyChoices = computed(() => STORY.filter(entry => props.items.filter(inKind).some(entry.test)));
// Takes the ref's name: refs passed from the template arrive already unwrapped.
const flip = (name, value) => { const list = lists[name]; list.value = list.value.includes(value) ? list.value.filter(entry => entry !== value) : [...list.value, value]; };
const shown = computed(() => props.items.filter(inKind).filter(filters.find(entry => entry.id === filter.value).test).filter(withMood).filter(props.search));
const pickedBooks = computed(() => props.items.filter(item => props.picked.includes(item.id)));
// Fill the Kindle by mood: everything the filter shows that is not on it yet.
const toFill = computed(() => (moodOn.value ? shown.value.filter(item => !isOnKindle(item) && !props.picked.includes(item.id)) : []));
const pickToFill = () => emit('update:picked', [...props.picked, ...toFill.value.map(item => item.id)]);
const sending = computed(() => Boolean(props.sendingId));
// The drawn Kindle has room for twenty covers; the rest are counted.
const onDevice = computed(() => props.kindleItems.slice(0, Math.max(0, 20 - pickedBooks.value.length)));
const notDrawn = computed(() => props.kindleItems.length - onDevice.value.length);

function toggle(item) {
  if (isOnKindle(item)) return emit('open', item);
  if (sending.value) return;
  emit('update:picked', props.picked.includes(item.id) ? props.picked.filter(id => id !== item.id) : [...props.picked, item.id]);
}
function where(item) {
  if (item.id === props.sendingId) return 'Copying';
  if (item.id === props.failedId) return 'Did not send';
  if (isOnKindle(item)) return 'Shelf and Kindle';
  return props.picked.includes(item.id) ? 'Ready to send' : 'Shelf only';
}
</script>

<template>
  <div class="split">
    <main class="page">
      <div class="page-head">
        <div class="filters">
          <h1>Shelf</h1>
          <div class="kinds" role="tablist" aria-label="Shelf category">
            <button v-for="entry in kinds" :key="entry.id" type="button" class="kind" role="tab" :aria-selected="kind === entry.id" @click="kind = entry.id">{{ entry.label }} <span>{{ countKind(entry.id) }}</span></button>
          </div>
          <button v-for="entry in filters" :key="entry.id" type="button" class="filter" :aria-pressed="filter === entry.id" @click="filter = entry.id">{{ entry.label }} {{ items.filter(inKind).filter(entry.test).length }}</button>
        </div>
        <div class="actions">
          <input ref="addInput" type="file" accept=".epub,.zip,.cbz,.cbr" multiple hidden @change="emit('add', $event)">
          <input ref="goodreadsInput" type="file" accept=".csv,text/csv" hidden @change="emit('import-goodreads', $event)">
          <KButton variant="ghost" :working="importing" @click="goodreadsInput.click()">{{ importing ? 'Importing' : 'Import from Goodreads' }}</KButton>
          <KButton variant="ghost" :disabled="enriching || !items.length" @click="emit('recheck')">Recheck details</KButton>
          <KButton :working="enriching" @click="emit('fill')">{{ enriching ? `Filling ${enrichmentJob.current} of ${enrichmentJob.total}` : 'Fill missing details' }}</KButton>
          <KButton variant="primary" :working="adding" @click="addInput.click()">{{ adding ? 'Adding' : 'Add books' }}</KButton>
        </div>
        <div v-if="moodChoices.length" class="moods" role="group" aria-label="Filter by mood and pace, from StoryGraph">
          <span class="k-muted">Mood</span>
          <button v-for="mood in moodChoices" :key="mood" type="button" class="chip" :aria-pressed="moods.includes(mood)" @click="flip('moods', mood)">{{ mood }}</button>
          <span class="k-muted gap">Pace</span>
          <button v-for="pace in paceChoices" :key="pace" type="button" class="chip" :aria-pressed="paces.includes(pace)" @click="flip('paces', pace)">{{ pace }}</button>
          <template v-if="storyChoices.length"><span class="k-muted gap">Story</span><button v-for="entry in storyChoices" :key="entry.id" type="button" class="chip" :aria-pressed="story.includes(entry.id)" @click="flip('story', entry.id)">{{ entry.label }}</button></template>
          <template v-if="hasShort"><span class="k-muted gap">Length</span><button type="button" class="chip" :aria-pressed="short" @click="short = !short">under {{ SHORT }} pages</button></template>
          <button v-if="moodOn" type="button" class="clear" @click="clearMoods">Clear</button>
          <KButton v-if="toFill.length && !sending" class="fill" @click="pickToFill">Pick {{ toFill.length === 1 ? 'it' : `these ${toFill.length}` }} for the Kindle</KButton>
        </div>
        <div v-if="aboutChoices.length" class="moods topics" role="group" aria-label="Filter by what the books are about: genres and themes from every source, in one set of names">
          <span class="k-muted">About</span>
          <button v-for="name in about" :key="`p${name}`" type="button" class="chip" aria-pressed="true" @click="flipAbout(name)">{{ name }}</button>
          <span v-if="about.length && shownAbout.length" class="k-muted" aria-hidden="true">·</span>
          <button v-for="name in shownAbout" :key="name" type="button" class="chip" aria-pressed="false" @click="flipAbout(name)">{{ name }}</button>
          <button v-if="aboutChoices.length > ABOUT_SHOWN" type="button" class="clear" @click="allAbout = !allAbout">{{ allAbout ? 'Fewer' : `All ${aboutChoices.length}` }}</button>
        </div>
        <div v-if="topicChoices.length" class="moods topics" role="group" aria-label="Filter by what is in the books, from StoryGraph, Hardcover and DoesTheDogDie. Each topic goes on, then off as without, then clears.">
          <span class="k-muted">What’s in it</span>
          <input v-model="topicFind" type="search" class="k-input find-topic" placeholder="Find a topic" aria-label="Find a topic">
          <button v-for="topic in pickedTopics" :key="`p${topic}`" type="button" class="chip" :class="topics[topic]" aria-pressed="true" :title="topics[topic] === 'with' ? 'Click again for books without it' : ''" @click="cycleTopic(topic)">{{ topicLabel(topic) }}</button>
          <span v-if="pickedTopics.length && shownTopics.length" class="k-muted" aria-hidden="true">·</span>
          <button v-for="topic in shownTopics" :key="topic" type="button" class="chip" aria-pressed="false" @click="cycleTopic(topic)">{{ topicLabel(topic) }}</button>
          <span v-if="topicFind && !shownTopics.length" class="k-muted">No topic like that</span>
          <button v-if="!topicFind && topicChoices.length > TOPICS_SHOWN" type="button" class="clear" @click="allTopics = !allTopics">{{ allTopics ? 'Fewer' : `All ${topicChoices.length}` }}</button>
          <template v-if="topicFilter.with.length > 1">
            <span class="k-muted gap">Books with</span>
            <button type="button" class="chip" :aria-pressed="!topicAny" @click="topicAny = false">all of them</button>
            <button type="button" class="chip" :aria-pressed="topicAny" @click="topicAny = true">any of them</button>
          </template>
        </div>
      </div>

      <KEmptyState v-if="!items.length" title="Your shelf is empty" description="Add EPUB books, CBZ or CBR comics, or a ZIP of them. You can also find books in the Store.">
        <template #actions><KButton variant="primary" @click="addInput.click()">Add books</KButton><KButton @click="emit('store')">Go to Store</KButton></template>
      </KEmptyState>
      <KEmptyState v-else-if="!shown.length" :title="`No ${kindLabel} here`" :description="moodOn ? 'No book here matches all of those. StoryGraph readers pick these.' : searching ? 'Nothing matches that search.' : (kind === 'periodical' ? 'Newspapers and magazines you add land here.' : kind === 'comic' ? 'Add CBZ or CBR files with Add books.' : 'Nothing in this category yet.')" />
      <ul v-else class="shelf">
        <li v-for="item in shown" :key="item.id" :class="{ picked: picked.includes(item.id) }">
          <button
            type="button" class="stand"
            :aria-pressed="isOnKindle(item) ? undefined : picked.includes(item.id)"
            :aria-label="isOnKindle(item) ? `Open ${item.title}` : `Pick ${item.title} to send`"
            @click="toggle(item)"
          ><span class="cover-wrap"><KBookCover :src="item.coverUrl" :title="item.title" :author="authorsLine(item)" /><CoverBadges :item="item" /></span></button>
          <div class="caption">
            <button type="button" class="title-link k-book-title" @click="emit('open', item)"><span>{{ item.title }}</span></button>
            <p class="k-muted">{{ authorsLine(item) || 'No author yet' }}</p>
            <p class="where"><KPairMark shelf :kindle="isOnKindle(item)" :working="item.id === sendingId || picked.includes(item.id)" :failed="item.id === failedId" /> {{ where(item) }}</p>
            <ReadingBar v-if="progressOf(item)?.percent" class="read" :percent="progressOf(item).percent" />
          </div>
        </li>
      </ul>
    </main>

    <aside class="dock" aria-labelledby="dock-title">
      <div class="dock-head"><h2 id="dock-title">{{ kindleLibrary?.name || 'Kindle' }}</h2><span class="k-muted">{{ kindleStatus }}</span></div>
      <div class="device" aria-hidden="true">
        <div class="device-screen">
          <div class="device-count"><span>On device</span><span>{{ kindleItems.length }}</span></div>
          <div class="device-grid">
            <span v-for="book in pickedBooks.slice(0, 20)" :key="`p-${book.id}`" class="arriving" />
            <KBookCover v-for="book in onDevice" :key="book.id" :src="book.coverUrl" grey thumb />
          </div>
          <div v-if="notDrawn > 0" class="device-more">and {{ notDrawn }} more</div>
        </div>
      </div>
      <template v-if="pickedBooks.length">
        <div><strong class="dock-line">{{ plural(pickedBooks.length, 'book') }} {{ sending ? 'left to send' : 'ready to send' }}</strong><p class="k-muted">Your shelf keeps its {{ pickedBooks.length === 1 ? 'copy' : 'copies' }}.</p></div>
        <div class="actions">
          <KButton variant="primary" :working="sending" @click="emit('send')">{{ sending ? 'Copying' : `Send ${plural(pickedBooks.length, 'book')}` }}</KButton>
          <KButton v-if="!sending" variant="ghost" @click="emit('update:picked', [])">Put back</KButton>
          <KButton v-if="!sending" variant="danger" @click="emit('delete')">Delete from shelf</KButton>
        </div>
      </template>
      <div v-else><strong class="dock-line">Nothing to send</strong><p class="k-muted">Pick covers to send those books, or to delete them.</p></div>
    </aside>
  </div>
</template>

<style scoped>
.kinds { max-width: 100%; overflow-x: auto; display: inline-flex; gap: 4px; padding: 3px; border: 1px solid var(--k-line, #d7d9d2); border-radius: 999px; }
.kind { border: 0; background: none; border-radius: 999px; padding: 5px 12px; font-size: 13px; font-weight: 600; }
.kind[aria-selected="true"] { background: var(--k-ink); color: var(--k-screen); }
.kind span { opacity: .65; }
.shelf { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(164px, 50%), 1fr)); row-gap: 28px; margin: 24px -12px 0; }
.shelf li { display: flex; flex-direction: column; min-width: 0; }
.stand { display: flex; align-items: flex-end; height: 232px; padding: 0 12px; border: 0; border-bottom: 2px solid var(--k-ink); background: none; text-align: left; }
.cover-wrap { position: relative; display: inline-flex; transition: transform .18s cubic-bezier(.2, .8, .2, 1); }
.picked .cover-wrap { transform: translateY(-10px); }
.moods { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; width: 100%; font-size: 13px; }
.moods .gap { margin-left: 10px; }
.moods .fill { margin-left: auto; }
.topics .find-topic { width: 150px; padding: 4px 8px; font-size: 13px; }
.topics .chip.without { border-color: var(--k-ink); background: none; color: var(--k-ink); text-decoration: line-through; text-decoration-thickness: 1px; }
.chip { padding: 4px 11px; border: 1px solid var(--k-line); border-radius: 99px; background: none; font-size: 13px; text-transform: capitalize; }
.chip[aria-pressed="true"] { border-color: var(--k-ink); background: var(--k-ink); color: var(--k-screen); }
.clear { padding: 4px 6px; border: 0; background: none; font-size: 13px; text-decoration: underline; text-underline-offset: 3px; }
.stand .k-cover { max-width: 148px; max-height: 222px; transition: transform .18s cubic-bezier(.2, .8, .2, 1); }
.stand:hover .k-cover { filter: brightness(1.07); }
.caption { padding: 10px 12px 0; font-size: 13px; }
.caption p { margin-top: 3px; }
.title-link { padding: 0; border: 0; background: none; text-align: left; font-size: 15px; line-height: 1.35; }
.title-link span { margin-left: -3px; padding: 1px 3px; box-decoration-break: clone; -webkit-box-decoration-break: clone; }
.title-link:hover { text-decoration: underline; text-underline-offset: 4px; }
.picked .title-link span { background: var(--k-mark); color: var(--k-on-mark); }
.caption .where { display: flex; align-items: center; gap: 7px; margin-top: 7px; }
.caption .read { margin-top: 7px; }
.device { width: 100%; max-width: 300px; padding: 14px 14px 14px 38px; border: 2px solid var(--k-ink); border-radius: var(--k-radius-device); background: var(--k-paper); }
/* The drawn screen stays e-paper grey in the dark theme too. */
.device-screen { min-height: 260px; padding: 12px; background: #dfe1dc; color: #161917; --k-ink: #161917; --k-mid: #565c55; --k-paper: #f3f4f1; }
.device-count { display: flex; justify-content: space-between; padding-bottom: 10px; font-size: 12px; }
.device-grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 8px; }
.arriving { aspect-ratio: 2 / 3; border: 1.5px dashed var(--k-ink); border-radius: var(--k-radius-book); background: var(--k-mark); }
.device-more { padding-top: 10px; font-size: 12px; }
.dock-line { display: block; font-size: 17px; line-height: 1.3; }
@media (prefers-reduced-motion: reduce) { .stand .k-cover, .cover-wrap { transition: none; } }
</style>
