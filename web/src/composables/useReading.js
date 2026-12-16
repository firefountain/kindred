import { computed, ref } from 'vue';
import { getReading, setReading } from '../api/library.js';

// One copy for the whole app: covers, lists and pages all show the same progress.
const reading = ref(null);
const problem = ref('');
const byItem = computed(() => new Map((reading.value?.books || []).flatMap(book => book.itemIds.map(id => [id, book]))));

async function load() {
  try { reading.value = await getReading(); problem.value = ''; }
  catch (error) { problem.value = error.message; }
}
async function setPercent(libraryId, itemId, percent) {
  reading.value = await setReading(libraryId, itemId, percent);
}
const progressOf = item => byItem.value.get(item.id) || null;

export function useReading() { return { reading, problem, load, setPercent, progressOf }; }
