<script setup>
import { computed, ref } from 'vue';
import { KBookCover, KButton, KEmptyState, KPairMark } from '@kindred/ui';
import ReadingBar from '../components/ReadingBar.vue';
import { useReading } from '../composables/useReading.js';
import { authorsLine, formatBytes, isOnShelf, kindleIssues, plural } from '../library/books.js';
import { moodsOf, paceOf } from '../library/storygraph.js';

// "dark · tense · fast-paced", from StoryGraph, under the title.
const moodLine = item => [...moodsOf(item).slice(0, 3), paceOf(item) && `${paceOf(item)}-paced`].filter(Boolean).join(' · ');

const props = defineProps({
  library: { type: Object, default: null },
  items: { type: Array, required: true },
  shelfItems: { type: Array, required: true },
  status: { type: String, required: true },
  search: { type: Function, required: true },
  searching: Boolean,
  scanning: Boolean,
  syncing: Boolean,
  removingId: { type: String, default: '' },
});
const emit = defineEmits(['open', 'delete', 'scan', 'sync', 'recheck']);

const { progressOf } = useReading();
const TYPES = [['book', 'Books'], ['comic', 'Comics'], ['periodical', 'Periodicals'], ['dictionary', 'Dictionaries'], ['document', 'Documents']];
const REMOVE = { duplicate: 'Delete this copy', leftover: 'Delete leftover', unknown: 'Delete' };
const picked = ref('book');
const tabs = computed(() => TYPES
  .map(([id, label]) => ({ id, label, count: props.items.filter(item => item.type === id).length }))
  .filter(tab => tab.count));
// Fall back to the first group with anything in it, so the list is never blank by default.
const type = computed(() => (tabs.value.some(tab => tab.id === picked.value) ? picked.value : tabs.value[0]?.id));
const issues = computed(() => kindleIssues(props.items, props.shelfItems));
const shown = computed(() => props.items.filter(item => item.type === type.value).filter(props.search));
const ticked = ref([]);
const chosen = computed(() => shown.value.filter(item => ticked.value.includes(item.id))); // only what is on screen
const allTicked = computed(() => chosen.value.length === shown.value.length);
</script>

<template>
  <main class="column">
    <div class="page-head">
      <div class="device-name">
        <svg aria-hidden="true" width="62" height="78" viewBox="0 0 62 78"><rect x="1.5" y="1.5" width="59" height="75" rx="7" /><rect x="14" y="8" width="40" height="62" /></svg>
        <div><h1>{{ library?.name || 'Kindle' }}</h1><p class="k-muted">{{ library ? `${plural(items.length, 'item')}. ` : '' }}{{ status }}</p></div>
      </div>
      <div v-if="library" class="actions">
        <KButton variant="ghost" :disabled="scanning || syncing" @click="emit('recheck')">Recheck details</KButton>
        <KButton :working="syncing" :disabled="scanning" @click="emit('sync')">{{ syncing ? 'Updating' : 'Update Kindle catalogue' }}</KButton>
        <KButton variant="primary" :working="scanning" @click="emit('scan')">{{ scanning ? 'Scanning' : 'Scan again' }}</KButton>
      </div>
    </div>

    <KEmptyState v-if="!library" title="No Kindle scanned yet" description="Plug it in and unlock it. If OpenMTP is open, close it, because only one app can talk to the Kindle at a time.">
      <template #art><span class="art-device" /></template>
      <template #actions><KButton variant="primary" :working="scanning" @click="emit('scan')">{{ scanning ? 'Scanning' : 'Scan Kindle' }}</KButton></template>
    </KEmptyState>

    <template v-else>
      <section v-if="issues.length && !searching" class="issues" aria-labelledby="issues-title">
        <h2 id="issues-title">{{ plural(issues.length, 'book') }} {{ issues.length === 1 ? 'needs' : 'need' }} a look</h2>
        <ul>
          <li v-for="{ item, kind, why } in issues" :key="item.id">
            <span class="thumb"><KBookCover :src="item.coverUrl" grey thumb /></span>
            <div class="what"><p class="k-book-title">{{ item.title }}</p><p class="k-muted">{{ why }}</p><p class="k-data k-muted file">{{ item.fileName }}</p></div>
            <div class="actions">
              <KButton v-if="kind !== 'duplicate'" @click="emit('open', item)">Open details</KButton>
              <KButton variant="danger" :working="removingId === item.id" :disabled="Boolean(removingId)" @click="emit('delete', [item])">{{ removingId === item.id ? 'Deleting' : REMOVE[kind] }}</KButton>
            </div>
          </li>
        </ul>
      </section>

      <section class="all" aria-label="Everything on the Kindle">
        <div class="filters"><button v-for="tab in tabs" :key="tab.id" type="button" class="filter" :aria-pressed="type === tab.id" @click="picked = tab.id">{{ tab.label }} {{ tab.count }}</button>
          <KButton v-if="chosen.length" class="bulk" variant="danger" :working="Boolean(removingId)" @click="emit('delete', chosen)">{{ removingId ? 'Deleting' : `Delete ${chosen.length} from Kindle` }}</KButton>
        </div>
        <KEmptyState v-if="!shown.length" title="Nothing here" :description="searching ? 'Nothing in this group matches that search.' : 'The last scan found nothing on the Kindle.'" />
        <div v-else class="scroll">
          <table>
            <thead><tr><th scope="col" class="tick"><label><input type="checkbox" :checked="allTicked" aria-label="Select all" @change="ticked = allTicked ? [] : shown.map(item => item.id)"></label></th><th scope="col">Title</th><th scope="col">Author</th><th scope="col">Format</th><th scope="col" class="size">Size</th><th scope="col">Read</th><th scope="col">Where it is</th><th scope="col"><span class="k-sr">Actions</span></th></tr></thead>
            <tbody>
              <tr v-for="item in shown" :key="item.id">
                <td class="tick"><label><input v-model="ticked" type="checkbox" :value="item.id" :aria-label="`Select ${item.title}`"></label></td>
                <th scope="row"><div class="title"><span class="thumb"><KBookCover :src="item.coverUrl" grey thumb /></span><div><button type="button" class="k-book-title" @click="emit('open', item)">{{ item.title }}</button><p v-if="moodLine(item)" class="mood k-muted">{{ moodLine(item) }}</p></div></div></th>
                <td :class="{ 'k-muted': !item.authors?.length }">{{ authorsLine(item) || 'No author yet' }}</td>
                <td class="k-data">{{ item.format }}</td>
                <td class="k-data size">{{ formatBytes(item.size) || '–' }}</td>
                <td><ReadingBar v-if="progressOf(item)?.percent != null" :percent="progressOf(item).percent" /><span v-else class="k-muted">–</span></td>
                <td><div class="where"><KPairMark :shelf="isOnShelf(item, shelfItems)" kindle /> {{ isOnShelf(item, shelfItems) ? 'Shelf and Kindle' : 'Kindle only' }}</div></td>
                <td class="last"><KButton variant="ghost" class="k-alarm" :aria-label="`Delete ${item.title} from the Kindle`" :disabled="Boolean(removingId)" @click="emit('delete', [item])">Delete</KButton></td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>
    </template>
  </main>
</template>

<style scoped>
.device-name { display: flex; align-items: center; gap: 24px; }
.device-name svg { flex: none; }
.device-name rect:first-child { fill: var(--k-paper); stroke: var(--k-ink); stroke-width: 2.5; }
.device-name rect:last-child { fill: var(--k-line); }
.device-name p { margin-top: 4px; }
.art-device { width: 78px; height: 104px; border: 2px solid var(--k-ink) !important; border-bottom: 0 !important; border-radius: 10px 10px 0 0 !important; background: var(--k-paper); }
.issues { margin-top: 36px; padding-top: 18px; border-top: 2px solid var(--k-ink); }
.issues h2 { font-size: 19px; }
.issues li { display: flex; flex-wrap: wrap; align-items: center; gap: 12px 18px; padding: 14px 0; border-bottom: 1px solid var(--k-line); }
.issues .what { flex: 1 1 300px; min-width: 0; }
.issues .k-book-title { font-size: 17px; }
.issues .what p + p { margin-top: 3px; }
.file { font-size: 13px; overflow-wrap: anywhere; }
.thumb { flex: none; width: 40px; }
.all { margin-top: 40px; }
.all .filters { border-bottom: 2px solid var(--k-ink); }
/* Positioned so the hidden column label scrolls with the table, not the page. */
.scroll { position: relative; overflow-x: auto; }
table { width: 100%; min-width: 860px; border-collapse: collapse; }
th, td { padding: 10px 20px 10px 0; border-bottom: 1px solid var(--k-line); text-align: left; font-weight: 400; }
thead th { color: var(--k-mid); font-size: 13px; }
tbody th { width: 38%; }
.all .filters { min-height: 52px; }
.bulk { margin-left: auto; }
.tick { width: 44px; padding: 0; }
.tick label { display: grid; place-items: center start; width: 44px; height: 44px; }
.tick input { width: 18px; height: 18px; margin: 0; accent-color: var(--k-ink); }
.size { text-align: right; white-space: nowrap; }
.title { display: flex; align-items: center; gap: 14px; }
.mood { margin-top: -6px; font-size: 13px; }
.title button { min-height: 44px; padding: 0; border: 0; background: none; font-size: 16px; text-align: left; }
.title button:hover { text-decoration: underline; text-underline-offset: 4px; }
.where { display: flex; align-items: center; gap: 8px; white-space: nowrap; }
.last { padding-right: 0; text-align: right; }
</style>
