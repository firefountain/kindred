<script setup>
import { computed, onMounted } from 'vue';
import { KBookCover, KButton, KEmptyState } from '@kindred/ui';
import ReadingBar from '../components/ReadingBar.vue';
import { useReading } from '../composables/useReading.js';
import { ago, authorsLine, duration, plural, readingDays } from '../library/books.js';

const vLatest = element => { element.scrollLeft = element.scrollWidth; }; // narrow screens open on today
defineProps({ scanning: Boolean, kindleStatus: { type: String, required: true } });
const emit = defineEmits(['open', 'scan', 'shelf']);
const { reading, problem, load } = useReading();
onMounted(load);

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
</style>
