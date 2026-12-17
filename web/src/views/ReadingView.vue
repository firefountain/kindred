<script setup>
import { computed, onMounted, ref } from 'vue';
import { KBookCover, KButton, KEmptyState } from '@kindred/ui';
import ReadingBar from '../components/ReadingBar.vue';
import RatePrompt from '../components/RatePrompt.vue';
import { getChallenge, getStalled, getStoryGraphStats, getUpNext, holdBook, saveStoryGraphPrefs, setReadingGoal, setUpNext } from '../api/storygraph.js';
import { useReading } from '../composables/useReading.js';
import { ago, authorsLine, duration, plural, readingDays } from '../library/books.js';

const vLatest = element => { element.scrollLeft = element.scrollWidth; }; // narrow screens open on today
defineProps({ scanning: Boolean, kindleStatus: { type: String, required: true } });
const emit = defineEmits(['open', 'scan', 'shelf']);
const { reading, problem, load } = useReading();

// From StoryGraph: what you queued next, finished books waiting for stars, and your charts.
const upNext = ref([]);
const toRate = ref([]);
const autoSend = ref(true);
const stats = ref(null);
async function loadStoryGraph() {
  try {
    const answer = await getUpNext();
    upNext.value = answer.books;
    toRate.value = answer.toRate;
    autoSend.value = answer.prefs.autoSendUpNext;
  } catch { /* StoryGraph is optional */ }
  stats.value = (await getStoryGraphStats().catch(() => null))?.stats || null;
  stalled.value = (await getStalled().catch(() => null))?.books || [];
  challenge.value = (await getChallenge().catch(() => null))?.challenge || null;
}
// Books not opened for a month: pause them, give up, or keep going.
const stalled = ref([]);
const holding = ref('');
async function hold(book, status) {
  holding.value = book.id;
  try { await holdBook(book.id, status); stalled.value = stalled.value.filter(entry => entry.id !== book.id); }
  finally { holding.value = ''; }
}
// The yearly goal on StoryGraph.
const challenge = ref(null);
const goalInput = ref('');
const settingGoal = ref(false);
const goalProblem = ref('');
async function saveGoal() {
  settingGoal.value = true;
  goalProblem.value = '';
  try { challenge.value = (await setReadingGoal(Number(goalInput.value))).challenge; }
  catch (error) { goalProblem.value = error.message; }
  finally { settingGoal.value = false; }
}
const goalLine = computed(() => {
  const c = challenge.value;
  if (!c) return '';
  if (!c.goal) return `${plural(c.read, 'book')} read in ${year} on StoryGraph.`;
  const pace = c.ahead > 0 ? `, ${plural(c.ahead, 'book')} ahead` : c.ahead < 0 ? `, ${plural(-c.ahead, 'book')} behind` : c.onTrack ? ', on track' : '';
  return `${c.read} of ${c.goal} books in ${year}${pace}.`;
});
onMounted(() => { load(); loadStoryGraph(); });
async function dropUpNext(book) { upNext.value = (await setUpNext(book.id, false)).books; }
async function flipAutoSend() { autoSend.value = (await saveStoryGraphPrefs({ autoSendUpNext: !autoSend.value })).autoSendUpNext; }
const rated = book => { toRate.value = toRate.value.filter(entry => entry.id !== book.id); };
const charts = computed(() => (stats.value?.charts || []).filter(chart => chart.data.some(([, value]) => value > 0)).map(chart => {
  const rows = [...chart.data].sort((a, b) => b[1] - a[1]).slice(0, 6);
  const top = rows[0]?.[1] || 1;
  return { title: chart.title.replace(/ · .*$/, ''), rows: rows.map(([label, value]) => ({ label, value, width: `${(value / top) * 100}%` })) };
}));

const now = computed(() => reading.value?.books.filter(book => book.status === 'reading') || []);
const finished = computed(() => (reading.value?.books.filter(book => book.status === 'finished') || []).sort((a, b) => b.finishedAt - a.finishedAt));
const year = new Date().getFullYear();
const facts = computed(() => {
  const { ms, highlights, wordsPerMinute } = reading.value;
  const thisYear = finished.value.filter(book => new Date(book.finishedAt).getFullYear() === year).length;
  return [
    ms && [duration(ms), 'spent reading'],
    finished.value.length && [thisYear, `finished in ${year}`],
    wordsPerMinute && [wordsPerMinute, 'words a minute'],
    highlights && [highlights, highlights === 1 ? 'highlight or note' : 'highlights and notes'],
  ].filter(Boolean);
});
const days = computed(() => readingDays(reading.value.days));
const daysRead = computed(() => days.value.filter(day => day.read).length);
const longest = computed(() => Math.max(...reading.value.weeks.map(week => week.ms)));
const date = time => new Date(time).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
</script>

<template>
  <main class="column">
    <div class="page-head">
      <div><h1>Reading</h1><p class="k-muted">{{ kindleStatus }}. Progress is read from the Kindle at every scan.</p></div>
      <div class="actions"><KButton :working="scanning" @click="emit('scan')">{{ scanning ? 'Scanning' : 'Scan Kindle' }}</KButton></div>
    </div>
    <p v-if="problem" class="k-alarm" role="alert">{{ problem }} <KButton variant="ghost" @click="load">Try again</KButton></p>
    <p v-else-if="!reading" class="k-muted" role="status">Loading.</p>
    <KEmptyState v-else-if="!reading.books.length" title="No reading recorded yet" description="Plug in the Kindle, unlock it and scan. Or open any book on your shelf and set how far you are.">
      <template #actions><KButton variant="primary" :working="scanning" @click="emit('scan')">{{ scanning ? 'Scanning' : 'Scan Kindle' }}</KButton><KButton @click="emit('shelf')">Go to Shelf</KButton></template>
    </KEmptyState>

    <template v-if="reading?.books.length">
      <dl v-if="facts.length" class="facts"><div v-for="[value, label] in facts" :key="label"><dd>{{ value }}</dd><dt class="k-muted">{{ label }}</dt></div></dl>

      <section v-if="challenge" class="goal" aria-labelledby="r-goal">
        <h2 id="r-goal">Your {{ year }} goal</h2>
        <div v-if="challenge.goal" class="goal-bar" role="img" :aria-label="goalLine"><span :style="{ width: `${Math.min(100, challenge.read / challenge.goal * 100)}%` }" /></div>
        <p class="k-muted">{{ goalLine }}</p>
        <form v-if="!challenge.goal" class="goal-form" @submit.prevent="saveGoal">
          <label for="goal-books">Books to read this year</label>
          <input id="goal-books" v-model="goalInput" type="number" min="1" max="1000" inputmode="numeric" required>
          <KButton type="submit" :working="settingGoal">{{ settingGoal ? 'Setting' : 'Set goal on StoryGraph' }}</KButton>
        </form>
        <p v-if="goalProblem" class="k-alarm" role="alert">{{ goalProblem }}</p>
      </section>

      <section v-if="stalled.length" aria-labelledby="r-stalled">
        <h2 id="r-stalled">Still reading these?</h2>
        <p class="k-muted">Not opened for over a month. Pausing or giving up tells StoryGraph too; a book you give up on counts against its moods in your picks. Open it again and it is back to reading.</p>
        <ul class="rate-list">
          <li v-for="book in stalled" :key="book.id">
            <span class="thumb"><KBookCover :src="book.coverUrl" thumb /></span>
            <div class="what"><button type="button" class="k-book-title" @click="emit('open', [book.id])">{{ book.title }}</button><p class="k-muted">{{ [book.percent != null && `${Math.round(book.percent * 100)}%`, book.lastReadAt && `last read ${ago(book.lastReadAt)}`].filter(Boolean).join(', ') }}</p></div>
            <div class="hold">
              <KButton :disabled="holding === book.id" @click="hold(book, 'paused')">Pause</KButton>
              <KButton :disabled="holding === book.id" @click="hold(book, 'did-not-finish')">Give up</KButton>
              <KButton variant="ghost" :disabled="holding === book.id" @click="hold(book, 'keep')">Still reading</KButton>
            </div>
          </li>
        </ul>
      </section>

      <section v-if="toRate.length" aria-labelledby="r-rate">
        <h2 id="r-rate">How were they?</h2>
        <p class="k-muted">You finished {{ toRate.length === 1 ? 'this' : 'these' }}. Stars go to StoryGraph, and help it learn what you like.</p>
        <ul class="rate-list">
          <li v-for="book in toRate" :key="book.id">
            <span class="thumb"><KBookCover :src="book.coverUrl" thumb /></span>
            <div class="what"><button type="button" class="k-book-title" @click="emit('open', [book.id])">{{ book.title }}</button><p class="k-muted">{{ authorsLine(book) }}</p></div>
            <RatePrompt :item="book" compact @done="rated(book)" />
          </li>
        </ul>
      </section>

      <section v-if="now.length" aria-labelledby="r-now">
        <h2 id="r-now">Reading now</h2>
        <ul class="now">
          <li v-for="book in now" :key="book.key">
            <span class="thumb"><KBookCover :src="book.coverUrl" thumb /></span>
            <div class="what">
              <button type="button" class="k-book-title" :disabled="!book.itemIds.length" @click="emit('open', book.itemIds)">{{ book.title }}</button>
              <p class="k-muted">{{ authorsLine(book) }}</p>
            </div>
            <div class="far">
              <ReadingBar :percent="book.percent" />
              <p class="k-muted">{{ [book.msLeft && `About ${duration(book.msLeft)} left`, book.lastReadAt && `Last read ${ago(book.lastReadAt)}`].filter(Boolean).join('. ') }}</p>
            </div>
          </li>
        </ul>
      </section>

      <section v-if="upNext.length" aria-labelledby="r-next">
        <h2 id="r-next">Up Next</h2>
        <p class="k-muted">Also on your StoryGraph Up Next. <label class="auto"><input type="checkbox" :checked="autoSend" @change="flipAutoSend"> When you finish a book, send the next one to the Kindle if it is plugged in.</label></p>
        <ol class="next">
          <li v-for="(book, index) in upNext" :key="book.id">
            <span class="k-data k-muted">{{ index + 1 }}</span>
            <span class="thumb"><KBookCover :src="book.coverUrl" thumb /></span>
            <div class="what"><button type="button" class="k-book-title" @click="emit('open', [book.id])">{{ book.title }}</button><p class="k-muted">{{ [authorsLine(book), book.sync?.filename && 'on the Kindle'].filter(Boolean).join(' · ') }}</p></div>
            <KButton variant="ghost" :aria-label="`Take ${book.title} out of Up Next`" @click="dropUpNext(book)">Take out</KButton>
          </li>
        </ol>
      </section>

      <section v-if="daysRead" aria-labelledby="r-days">
        <h2 id="r-days">Days you read</h2>
        <p class="k-muted">{{ plural(daysRead, 'day') }} in the last six months that the Kindle kept a date for. It keeps your last visit to each book and every highlight, so frequent scans fill in more days.</p>
        <div v-latest class="scroll">
          <div class="days" role="img" :aria-label="`You read on ${plural(daysRead, 'day')} in the last six months`">
            <span v-for="day in days" :key="day.date" :class="{ read: day.read, marked: day.marks }" :title="`${date(`${day.date}T12:00`)}: ${day.marks ? plural(day.marks, 'highlight') : day.read ? 'read' : 'nothing recorded'}`" />
          </div>
        </div>
        <p class="key k-muted" aria-hidden="true"><i class="read" /> Read <i class="marked" /> Read and highlighted</p>
      </section>

      <section v-if="reading.since" aria-labelledby="r-weeks">
        <h2 id="r-weeks">Time by week</h2>
        <p v-if="!longest" class="k-muted">Starts with your next scan. The Kindle only keeps a running total for each book, so Kindred works out each week from the difference between scans.</p>
        <ol v-else v-latest class="weeks">
          <li v-for="(week, index) in reading.weeks" :key="week.from" :title="`Week from ${date(week.from)}: ${duration(week.ms) || 'nothing'}`">
            <span class="value">{{ week.ms && (week.ms === longest || index === 11) ? duration(week.ms) : '' }}</span>
            <span class="bar" :style="{ height: `${week.ms / longest * 120}px` }" />
            <span class="k-muted"><span class="k-sr">Week from </span>{{ date(week.from) }}<span class="k-sr">: {{ duration(week.ms) || 'nothing' }}</span></span>
          </li>
        </ol>
      </section>

      <section v-if="finished.length" aria-labelledby="r-done">
        <h2 id="r-done">Finished</h2>
        <ul class="done">
          <li v-for="book in finished" :key="book.key">
            <button type="button" :disabled="!book.itemIds.length" :aria-label="`Open ${book.title}`" @click="emit('open', book.itemIds)"><KBookCover :src="book.coverUrl" :title="book.title" :author="authorsLine(book)" /></button>
            <p class="k-book-title">{{ book.title }}</p>
            <p class="k-muted">{{ [new Date(book.finishedAt).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }), duration(book.ms)].filter(Boolean).join(', ') }}</p>
          </li>
        </ul>
      </section>
      <section v-if="stats" aria-labelledby="r-sg">
        <h2 id="r-sg">On StoryGraph</h2>
        <p class="k-muted">{{ [stats.streak.current && `${plural(stats.streak.current, 'day')} in a row of reading logged there`, stats.streak.longest > stats.streak.current && `longest ${plural(stats.streak.longest, 'day')}`].filter(Boolean).join(', ') || 'Your StoryGraph charts' }}.{{ charts.length ? '' : ' Its charts of moods, pace and genres fill in as books are marked read there, which Kindred does when you finish one.' }}</p>
        <div v-if="charts.length" class="charts">
          <figure v-for="chart in charts" :key="chart.title">
            <figcaption>{{ chart.title }}</figcaption>
            <dl><div v-for="row in chart.rows" :key="row.label"><dt>{{ row.label }}</dt><dd><span :style="{ width: row.width }" /><b class="k-data">{{ row.value }}</b></dd></div></dl>
          </figure>
        </div>
      </section>
    </template>
  </main>
</template>

<style scoped>
section { margin-top: 36px; padding-top: 20px; border-top: 2px solid var(--k-ink); }
h2 { font-size: 22px; }
h2 + p { max-width: 68ch; margin-top: 6px; }
.facts { display: flex; flex-wrap: wrap; gap: 20px 56px; margin: 32px 0 0; }
.facts div { display: flex; flex-direction: column; }
.facts dd { margin: 0; font-size: 40px; font-weight: 600; line-height: 1.1; letter-spacing: -.02em; }
.now li { display: flex; flex-wrap: wrap; align-items: center; gap: 10px 18px; padding: 12px 0; border-bottom: 1px solid var(--k-line); }
.thumb { flex: none; width: 44px; }
.what { flex: 1 1 240px; min-width: 0; }
.what button { min-height: 32px; padding: 0; border: 0; background: none; font-size: 17px; text-align: left; }
.what button:hover:enabled { text-decoration: underline; text-underline-offset: 4px; }
.far { flex: 0 1 320px; min-width: 200px; }
.far p { margin-top: 4px; font-size: 13px; }
.scroll { overflow-x: auto; margin-top: 18px; }
.days { display: grid; grid-template-rows: repeat(7, 18px); grid-auto-columns: 18px; grid-auto-flow: column; gap: 4px; width: max-content; }
.days span, .key i { border: 1px solid var(--k-line); border-radius: 3px; }
.days .read, .key .read { border-color: var(--k-mid); background: var(--k-mid); }
.days .marked, .key .marked { border-color: var(--k-ink); background: var(--k-ink); }
.key { display: flex; align-items: center; gap: 8px; margin-top: 10px; font-size: 13px; }
.key i { width: 14px; height: 14px; }
.key i + i, .key .marked { margin-left: 12px; }
/* Positioned so the hidden labels scroll with the chart, not the page. */
.weeks { position: relative; display: flex; gap: 6px; max-width: 760px; margin: 18px 0 0; padding: 0; overflow-x: auto; list-style: none; }
.weeks li { flex: 1 0 48px; display: flex; flex-direction: column; justify-content: flex-end; height: 172px; font-size: 12px; text-align: center; }
.weeks .value { align-self: center; font-weight: 600; white-space: nowrap; }
.weeks .bar { width: 24px; margin: 4px auto 0; border-radius: 4px 4px 0 0; background: var(--k-ink); }
.weeks .k-muted { padding-top: 6px; border-top: 1px solid var(--k-mid); white-space: nowrap; }
.done { display: grid; grid-template-columns: repeat(auto-fill, minmax(130px, 1fr)); gap: 24px 18px; margin-top: 20px; font-size: 13px; }
.done button { display: block; width: 100%; max-width: 130px; padding: 0; border: 0; background: none; text-align: left; }
.done .k-book-title { margin-top: 8px; font-size: 15px; }
.rate-list li, .next li { display: flex; flex-wrap: wrap; align-items: center; gap: 10px 18px; padding: 14px 0; border-bottom: 1px solid var(--k-line); }
.rate-list .rate { flex: 1 1 320px; }
.next li > .k-data { width: 18px; }
.auto { display: inline-flex; align-items: center; gap: 6px; margin-left: 4px; }
.auto input { accent-color: var(--k-ink); }
.charts { display: grid; grid-template-columns: repeat(auto-fill, minmax(240px, 1fr)); gap: 28px 40px; margin-top: 20px; }
figcaption { font-weight: 600; text-transform: capitalize; }
.charts dl { margin: 8px 0 0; }
.charts dl div { display: grid; grid-template-columns: 96px 1fr; align-items: center; gap: 10px; padding: 3px 0; font-size: 13px; }
.charts dt { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; text-transform: capitalize; }
.charts dd { display: flex; align-items: center; gap: 6px; margin: 0; }
.charts dd span { height: 10px; border-radius: 2px; background: var(--k-ink); }
.charts dd b { font-weight: 400; color: var(--k-mid); }
.goal-bar { height: 10px; max-width: 520px; margin-top: 12px; border-radius: 99px; background: var(--k-line); overflow: hidden; }
.goal-bar span { display: block; height: 100%; background: var(--k-ink); }
.goal > .k-muted { margin-top: 8px; }
.goal-form { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; margin-top: 12px; }
.goal-form input { width: 90px; min-height: 40px; padding: 6px 10px; border: 1px solid var(--k-line); border-radius: 6px; background: var(--k-paper); color: var(--k-ink); font: inherit; }
.hold { display: flex; flex-wrap: wrap; gap: 8px; }
</style>
