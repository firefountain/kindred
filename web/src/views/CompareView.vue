<script setup>
import { computed, onMounted, reactive, ref, watch } from 'vue';
import { ChevronLeft } from 'lucide-vue-next';
import { KBookCover, KButton } from '@kindred/ui';
import { metadataStore } from '../stores/metadata.js';
import { persistMetadata } from '../api/metadata.js';
import { authorsLine, compareRows, plural, sourceName } from '../library/books.js';

const props = defineProps({
  book: { type: Object, required: true },
  // Without it the server falls back to its own active library, which may not
  // be the one being edited.
  libraryId: { type: String, required: true },
  // Set while rechecking several books: { index, total }.
  step: { type: Object, default: null },
});
const emit = defineEmits(['saved', 'back', 'skip']);
const leave = () => emit(props.step ? 'skip' : 'back');

const state = metadataStore.state;
const take = reactive({});
const takeCover = ref(false);
const saving = ref(false);
const saveError = ref('');
const loadError = ref('');

const rows = computed(() => compareRows(props.book, state.result));
const covers = computed(() => state.coverCandidates.filter(cover => cover.url !== props.book.coverUrl).slice(0, 8));
const count = computed(() => rows.value.filter(row => take[row.field]).length + (takeCover.value ? 1 : 0));

watch(() => state.result, () => {
  // Rechecking moves straight past a book the sources know and agree with.
  if (props.step && state.result && !rows.value.length && props.book.coverUrl && state.providers.some(provider => provider.resultCount)) return emit('skip');
  for (const key of Object.keys(take)) delete take[key];
  for (const row of rows.value) take[row.field] = row.take;
  takeCover.value = !props.book.coverUrl && covers.value.length > 0;
  if (takeCover.value) metadataStore.selectCover(covers.value[0]);
});

async function load() {
  loadError.value = '';
  try {
    await metadataStore.enrich(props.book, { baseSource: 'manual', baseConfidence: 1 });
  } catch (error) {
    loadError.value = error?.message || 'The sources could not be reached.';
  }
}

function pickAll(value) {
  for (const row of rows.value) take[row.field] = value;
  if (value && covers.value.length && !takeCover.value) pickCover(covers.value[0]);
  if (!value) takeCover.value = false;
}
function pickCover(cover) {
  takeCover.value = Boolean(cover);
  if (cover) metadataStore.selectCover(cover);
}
function show(value) {
  if (Array.isArray(value)) return value.join(', ') || 'Not set';
  return String(value ?? '').trim() || 'Not set';
}
function suggestedNote(row) {
  const sure = row.source !== 'merged' && row.confidence ? `, ${Math.round(row.confidence * 100)}% sure` : '';
  const other = row.other && !Array.isArray(row.other.value) && String(row.other.value).length < 60 ? `. ${sourceName(row.other.source)} says ${row.other.value}` : '';
  return `${sourceName(row.source)}${sure}${other}`;
}

async function save() {
  if (!count.value) return leave();
  saving.value = true;
  saveError.value = '';
  try {
    const chosen = rows.value.filter(row => take[row.field]);
    const proposed = metadataStore.applyChosenMetadata(props.book, {
      values: Object.fromEntries(chosen.map(row => [row.field, row.suggested])),
      sources: Object.fromEntries(chosen.map(row => [row.field, { source: row.source, confidence: row.confidence }])),
      takeCover: takeCover.value,
    });
    const persisted = await persistMetadata(proposed, {
      ...state.result, provenance: proposed.metadataProvenance, decisions: proposed.metadataDecisions,
    }, { libraryId: props.libraryId });
    emit('saved', persisted?.item || proposed, count.value);
  } catch (error) {
    saveError.value = error.message;
  } finally {
    saving.value = false;
  }
}

onMounted(load);
</script>

<template>
  <main class="column compare">
    <button type="button" class="back" @click="emit('back')"><ChevronLeft :size="17" aria-hidden="true" /><template v-if="step">Stop rechecking</template><span v-else class="k-book-title">{{ book.title }}</span></button>
    <div class="page-head head">
      <div><h1 v-if="step" class="k-book-title">{{ book.title }}</h1><h1 v-else>Compare sources</h1><p v-if="step"><strong>Book {{ step.index + 1 }} of {{ step.total }}</strong></p><p class="k-muted">{{ state.result ? (rows.length ? 'Pick a side for each detail. Everything else already matches.' : 'Nothing to pick. The sources agree with what you have, or had nothing to add.') : 'Asking the sources about this book.' }}</p></div>
      <div v-if="rows.length || covers.length" class="actions"><KButton variant="ghost" @click="pickAll(false)">Keep all mine</KButton><KButton @click="pickAll(true)">Take all suggested</KButton></div>
    </div>

    <div v-if="!state.result" class="waiting" role="status">
      <template v-if="loadError"><p class="k-alarm"><strong>The sources did not answer.</strong> {{ loadError }}</p><div class="actions"><KButton @click="load">Try again</KButton><KButton v-if="step" variant="ghost" @click="leave">Skip this book</KButton></div></template>
      <p v-else><span class="working">Looking</span> This usually takes a few seconds.</p>
    </div>

    <div v-else class="layout">
      <div class="rows">
        <section v-for="row in rows" :key="row.field" role="group" :aria-label="row.label">
          <h2>{{ row.label }}</h2>
          <div class="sides">
            <button type="button" class="side mine" :aria-pressed="!take[row.field]" @click="take[row.field] = false"><span class="answer" :class="{ 'k-data': row.field === 'isbn' }">{{ show(row.current) }}</span><small>Yours</small></button>
            <button type="button" class="side theirs" :aria-pressed="Boolean(take[row.field])" @click="take[row.field] = true"><span class="answer" :class="{ 'k-data': row.field === 'isbn' }">{{ show(row.suggested) }}</span><small>{{ suggestedNote(row) }}</small></button>
          </div>
        </section>
      </div>
      <aside>
        <section v-if="covers.length">
          <h2>Cover</h2>
          <div class="covers">
            <button type="button" :aria-pressed="!takeCover" @click="pickCover(null)"><KBookCover :src="book.coverUrl" :title="book.title" :author="authorsLine(book)" /><span>Yours</span></button>
            <button v-for="cover in covers" :key="cover.url" type="button" class="theirs" :aria-pressed="takeCover && state.selectedCover?.url === cover.url" @click="pickCover(cover)"><KBookCover :src="cover.url" :title="book.title" author="No picture" /><span>{{ sourceName(cover.source) }}</span></button>
          </div>
        </section>
        <section>
          <h2>Who answered</h2>
          <ul>
            <li v-for="provider in state.providers" :key="provider.providerId">
              <span>{{ sourceName(provider.providerId) }}</span>
              <span v-if="provider.error" class="k-alarm">{{ provider.error.message }}</span>
              <span v-else class="k-muted">{{ provider.resultCount ? `${provider.resultCount} match${provider.resultCount === 1 ? '' : 'es'}` : 'No match' }}</span>
            </li>
          </ul>
          <KButton v-if="state.errors.length" :working="state.enriching" @click="load">{{ state.enriching ? 'Asking again' : 'Ask again' }}</KButton>
        </section>
      </aside>
    </div>
  </main>
  <div v-if="state.result" class="savebar"><div>
    <span aria-live="polite"><strong v-if="saveError" class="k-alarm">Not saved. {{ saveError }}</strong><template v-else><strong>{{ count ? `Taking ${plural(count, 'change')}.` : 'Keeping everything as it is.' }}</strong> <span v-if="count" class="k-muted">Saved straight away.</span></template></span>
    <div class="actions"><KButton v-if="count || !step" variant="ghost" :disabled="saving" @click="leave">{{ step ? 'Skip' : 'Cancel' }}</KButton><KButton variant="primary" :working="saving" @click="save">{{ saving ? 'Saving' : count ? `Save ${plural(count, 'change')}` : step ? 'Keep mine' : 'Done' }}</KButton></div>
  </div></div>
</template>

<style scoped>
.compare { padding-top: 24px; }
.head { align-items: flex-end; padding: 12px 0 22px; border-bottom: 2px solid var(--k-ink); }
.head p { margin-top: 4px; }
.waiting { display: flex; flex-direction: column; align-items: flex-start; gap: 16px; padding: 32px 0; }
.working { padding: 2px 6px; background: var(--k-mark); color: var(--k-on-mark); font-weight: 600; }
.layout { display: flex; flex-wrap: wrap; gap: 32px 56px; }
.rows { flex: 999 1 560px; min-width: 0; }
.rows section { display: flex; flex-wrap: wrap; gap: 10px 20px; padding: 18px 0; border-bottom: 1px solid var(--k-line); }
.rows h2 { flex: 0 0 100px; padding-top: 12px; font-size: 15px; font-weight: 600; }
.sides { flex: 999 1 300px; min-width: 0; display: flex; flex-wrap: wrap; gap: 10px; }
.side { flex: 1 1 240px; min-width: 0; display: flex; flex-direction: column; gap: 5px; padding: 12px 14px; border: 1px solid var(--k-line); border-radius: var(--k-radius); background: none; color: var(--k-mid); text-align: left; }
.side:hover { border-color: var(--k-ink); }
.answer { max-height: 12em; overflow-y: auto; font-size: 16px; line-height: 1.4; overflow-wrap: anywhere; }
.side small { font-size: 13px; }
.mine[aria-pressed="true"] { border-color: var(--k-ink); background: var(--k-paper); color: var(--k-ink); }
.side.theirs[aria-pressed="true"] { border-color: var(--k-on-mark); background: var(--k-mark); color: var(--k-on-mark); }
aside { flex: 1 1 280px; display: flex; flex-direction: column; gap: 34px; padding-top: 22px; }
.covers { display: grid; grid-template-columns: repeat(auto-fill, minmax(84px, 1fr)); align-items: end; gap: 16px 12px; margin-top: 14px; }
.covers button { display: flex; flex-direction: column; align-items: flex-start; gap: 8px; padding: 0; border: 0; background: none; font-size: 13px; text-align: left; }
.covers button > span:last-child { padding: 1px 4px; }
.covers [aria-pressed="true"] .k-cover { outline: 2px solid var(--k-ink); outline-offset: 3px; }
.covers .theirs[aria-pressed="true"] > span:last-child { background: var(--k-mark); color: var(--k-on-mark); }
aside ul { margin: 6px 0 14px; }
aside li { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 2px 12px; padding: 10px 0; border-bottom: 1px solid var(--k-line); }
</style>
