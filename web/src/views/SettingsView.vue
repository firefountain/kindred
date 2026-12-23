<script setup>
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue';
import { KButton } from '@kindred/ui';
import { checkSources, clearCache, forgetStoreKey, forgetStoryGraphCookies, forgetUsenetKey, getSettings, getStoreStatus, getStoryGraphStatus, getUsenetStatus, hideSuggestion, importStoryGraphCookies, moveBooksFolder, openStoryGraphSignIn, saveSettings, saveStoreKey, saveStoryGraphCookies, saveUsenetKey } from '../api/settings.js';
import { ago, formatBytes, plural } from '../library/books.js';
import { fillFromStoryGraph, getStoryGraphPrefs, getStoryGraphShelfStatus, saveStoryGraphPrefs, syncStoryGraph } from '../api/storygraph.js';
import { saveTheme, savedTheme } from '../library/theme.js';
import { getCatalogue, getSourcesStatus, syncHardcover } from '../api/sources.js';

const THEMES = [['system', 'Same as this computer'], ['light', 'Light'], ['dark', 'Dark']];
const settings = ref(null);
const store = ref(null);
const usenet = ref(null);
const storygraph = ref(null);
const theme = ref(savedTheme());
const keys = reactive({}); // typed, not yet saved, by source id ('store' for the Store)
const answers = ref({}); // the last check, by source id
const busy = ref('');
const problem = reactive({ about: '', text: '' });

// Runs one change at a time and shows its error beside the thing that failed.
async function run(id, task) {
  if (busy.value) return;
  busy.value = id;
  Object.assign(problem, { about: '', text: '' });
  try { await task(); } catch (error) { Object.assign(problem, { about: id, text: error.message }); } finally { busy.value = ''; }
}
const load = () => run('load', async () => {
  settings.value = await getSettings();
  // Asks Anna's Archive whether it is reachable, so it must not hold up the page.
  getStoreStatus().then(status => { store.value = status; }).catch(error => { store.value = { error: error.message }; });
  getUsenetStatus().then(status => { usenet.value = status; }).catch(error => { usenet.value = { error: error.message }; });
  readStoryGraph();
});
const toggle = (source, event) => run(source.id, async () => {
  const on = event.target.checked;
  try {
    settings.value = await saveSettings({ sources: { [source.id]: on } });
    delete answers.value[source.id];
  } catch (error) { event.target.checked = !on; throw error; }
});
const setKey = (source, key) => run(source.id, async () => {
  settings.value = await saveSettings({ keys: { [source.id]: key } });
  keys[source.id] = '';
  delete answers.value[source.id];
  if (key) await ask();
});
const check = () => run('check', ask);
async function ask() {
  const { results } = await checkSources();
  answers.value = Object.fromEntries(results.map(result => [result.id, result]));
}
const setStoreKey = key => run('store', async () => {
  try { store.value = { ...store.value, ...await (key ? saveStoreKey(key) : forgetStoreKey()) }; } finally { keys.store = ''; }
});
const setUsenetKey = key => run('usenet', async () => {
  try { usenet.value = key ? await saveUsenetKey(key) : await forgetUsenetKey(); } finally { keys.usenet = ''; }
});
const setStoryGraphCookies = value => run('storygraph', async () => {
  try {
    if (value) { await saveStoryGraphCookies(value); readStoryGraph(); } else storygraph.value = await forgetStoryGraphCookies();
  } finally { keys.storygraph = ''; }
});
// Asks StoryGraph whether the cookies still work, so like the Store it must not hold up the page.
function readStoryGraph() {
  getStoryGraphStatus({ check: true }).then(status => { storygraph.value = status; }).catch(error => { storygraph.value = { error: error.message }; });
}
const storyGraphNote = ref('');
// Background lookups and the two-way sync of reading status and progress.
const sgShelf = ref(null);
let sgWatch = null;
async function readShelfSync() {
  clearTimeout(sgWatch);
  try {
    sgShelf.value = await getStoryGraphShelfStatus();
    if (sgShelf.value.fill.running || sgShelf.value.sync.running) sgWatch = setTimeout(readShelfSync, 2000);
  } catch { sgShelf.value = null; }
}
onMounted(readShelfSync);
// Kindred's own StoryGraph choices.
const sgPrefs = ref(null);
onMounted(async () => { sgPrefs.value = await getStoryGraphPrefs().catch(() => null); });
async function flipPref(key) { sgPrefs.value = await saveStoryGraphPrefs({ [key]: !sgPrefs.value[key] }); }
onBeforeUnmount(() => clearTimeout(sgWatch));
const startSync = () => run('storygraph', async () => { sgShelf.value = await syncStoryGraph(); readShelfSync(); });
const lookAgain = () => run('storygraph', async () => { sgShelf.value = await fillFromStoryGraph(true); readShelfSync(); });
// Hardcover: reading status, progress and stars, both ways.
const hcSync = ref(null);
let hcWatch = null;
async function readHardcoverSync() {
  clearTimeout(hcWatch);
  try {
    hcSync.value = (await getSourcesStatus()).sync;
    if (hcSync.value?.running) hcWatch = setTimeout(readHardcoverSync, 2000);
  } catch { hcSync.value = null; }
}
onMounted(readHardcoverSync);
onBeforeUnmount(() => clearTimeout(hcWatch));
// Kindred's own catalogue, for searching in plain words by meaning.
const catalogue = ref(null);
let catalogueWatch = null;
async function readCatalogue() {
  clearTimeout(catalogueWatch);
  try {
    catalogue.value = await getCatalogue();
    if (catalogue.value.running) catalogueWatch = setTimeout(readCatalogue, 5000);
  } catch { catalogue.value = null; }
}
onMounted(readCatalogue);
onBeforeUnmount(() => clearTimeout(catalogueWatch));
const catalogueLine = computed(() => {
  const value = catalogue.value;
  if (!value) return '';
  const count = number => number.toLocaleString();
  if (!value.books) return value.running ? 'Starting Kindred’s own catalogue.' : 'Kindred’s own catalogue starts filling shortly.';
  const share = `${count(value.indexed)} books searchable by meaning`;
  const goal = `every Hardcover book with ${value.minReaders}+ readers, about ${count(value.goal)}`;
  if (value.phase === 'waiting') return `${share}. Waiting for Hardcover or the network; it carries on by itself.`;
  if (value.running) return `${share}; filling in the background toward ${goal}.`;
  if (value.error) return `${share}. Paused: ${value.error}. It tries again in a few minutes.`;
  if (value.done) return `${share}, on this computer: ${goal}. New ones are looked for every week.`;
  return `${share}, on this computer.`;
});
const startHardcoverSync = () => run('hardcover-sync', async () => { hcSync.value = await syncHardcover(); });
const hardcoverLine = computed(() => {
  const sync = hcSync.value;
  if (!sync) return '';
  if (sync.running) return 'Syncing with Hardcover.';
  if (sync.error) return sync.error;
  if (!sync.at) return 'Kindred syncs your reading with Hardcover in the background, after StoryGraph.';
  const moves = [sync.pushed && `${plural(sync.pushed, 'change')} sent to Hardcover`, sync.pulled && `${plural(sync.pulled, 'change')} taken from it`].filter(Boolean).join(', ');
  return `Synced with Hardcover ${ago(sync.at)}. ${moves ? `${moves}.` : 'Already in step.'}`;
});
const syncLine = computed(() => {
  const value = sgShelf.value;
  if (!value) return '';
  const { fill, sync } = value;
  if (fill.running) return `Finding your books on StoryGraph, ${fill.done} of ${fill.total}.`;
  if (sync.running) return 'Syncing reading status and progress.';
  if (sync.error) return sync.error;
  if (!sync.at) return 'Kindred syncs your reading with StoryGraph in the background, every half hour and after Kindle scans.';
  const moves = [sync.pushed && `${plural(sync.pushed, 'change')} sent to StoryGraph`, sync.pulled && `${plural(sync.pulled, 'change')} taken from it`].filter(Boolean).join(', ');
  return `Synced ${ago(sync.at)}${sync.username ? ` as ${sync.username}` : ''}. ${moves ? `${moves}.` : 'Already in step.'}`;
});
const openSignIn = () => run('storygraph', async () => {
  const { opened } = await openStoryGraphSignIn();
  storyGraphNote.value = `StoryGraph is open in ${opened}. Sign in there, then come back and choose Use my browser's sign-in.`;
});
const grabCookies = () => run('storygraph', async () => {
  storyGraphNote.value = 'Reading your browser. macOS may ask to let Kindred use its cookie key: choose Allow.';
  try {
    const result = await importStoryGraphCookies();
    if (!result.found) { storyGraphNote.value = ''; throw new Error('No StoryGraph sign-in found in Chrome, Brave, Edge, Arc or Firefox. Open the sign-in page, sign in, and try again.'); }
    if (!result.saved) { storyGraphNote.value = ''; throw new Error(result.error); }
    storyGraphNote.value = `Signed in with ${result.browser}.`;
    storygraph.value = result;
  } catch (error) { storyGraphNote.value = ''; throw error; }
});
const storyGraphState = computed(() => {
  const value = storygraph.value;
  if (!value?.configured) return null;
  const how = value.via && value.via !== 'paste' ? `Using ${value.via}'s sign-in` : 'Cookies pasted';
  const when = value.savedAt ? ` on ${new Date(value.savedAt).toLocaleDateString()}` : '';
  if (!('ok' in value)) return { text: `${how}${when}. Checking.` };
  if (!value.ok) return { text: `${how}${when}, but StoryGraph turned them away. Sign in again.`, bad: true };
  if (!value.signedIn) return { text: `${how}${when}. Working, but signed out: StoryGraph shows less.`, bad: true };
  return { text: `${how}${when}. Working.` };
});
const forget = () => run('cache', async () => { settings.value = await clearCache(); });
const unhide = book => run('hidden', async () => { settings.value = await hideSuggestion(book, false); });
const folder = ref(''); // typed, where there is no folder window
const moved = ref('');
const chooseFolder = () => run('folder', async () => {
  moved.value = '';
  const result = await moveBooksFolder(folder.value.trim());
  if (result.cancelled) return;
  settings.value = result;
  folder.value = '';
  const books = count => `${count} ${count === 1 ? 'book' : 'books'}`;
  moved.value = [`Saved.${result.moved ? ` ${books(result.moved)} moved.` : ''}`, result.missing ? `${books(result.missing)} could not be found to move.` : ''].filter(Boolean).join(' ');
});
function state(source) {
  const answer = answers.value[source.id];
  if (source.on && source.needsKey && !source.hasKey) return { text: 'Waiting for a key' };
  if (!source.on) return { text: 'Off' };
  if (!answer) return { text: 'On' };
  if (answer.ok) return { text: 'Working' };
  if (/\b429\b/.test(answer.error)) return { text: 'Too many requests. Try again in a minute.', bad: true };
  if (/\b(400|401|403)\b/.test(answer.error)) return { text: source.needsKey ? 'Refused. Check the key.' : 'Refused the request.', bad: true };
  return { text: 'Did not answer', bad: true };
}
const anyOn = computed(() => settings.value?.sources.some(source => source.enabled));
onMounted(load);
</script>

<template>
  <main class="column settings">
    <h1>Settings</h1>
    <div v-if="!settings" role="status"><template v-if="problem.text"><p class="k-alarm">Settings did not load. {{ problem.text }}</p><KButton @click="load">Try again</KButton></template><p v-else class="k-muted">Loading.</p></div>

    <template v-else>
      <section aria-labelledby="set-sources">
        <header><h2 id="set-sources">Book details</h2><p class="k-muted">Where Kindred looks up titles, covers and descriptions. Changes apply to the next lookup.</p>
          <KButton :working="busy === 'check'" :disabled="Boolean(busy) || !anyOn" @click="check">{{ busy === 'check' ? 'Checking' : 'Check sources' }}</KButton>
          <p v-if="problem.about === 'check'" class="k-alarm" role="alert">{{ problem.text }}</p>
        </header>
        <ul>
          <li v-for="source in settings.sources" :key="source.id">
            <label class="switch">
              <input type="checkbox" :checked="source.on" :disabled="Boolean(busy)" @change="toggle(source, $event)">
              <span><strong>{{ source.name }}</strong><span class="k-muted">{{ source.about }}</span></span>
            </label>
            <span class="state" :class="state(source).bad ? 'k-alarm' : 'k-muted'" aria-live="polite">{{ state(source).text }}</span>
            <div v-if="source.needsKey && source.on" class="key">
              <p v-if="source.keyFromEnv" class="k-muted">This key is set outside Kindred, where the server starts.</p>
              <template v-else-if="source.hasKey"><span>Key saved</span><KButton variant="ghost" :disabled="Boolean(busy)" @click="setKey(source, '')">Forget key</KButton></template>
              <form v-else @submit.prevent="setKey(source, (keys[source.id] || '').trim())">
                <input v-model="keys[source.id]" type="password" autocomplete="off" class="k-input" :aria-label="`${source.name} key`" placeholder="Paste the key">
                <KButton type="submit" :working="busy === source.id" :disabled="!keys[source.id]?.trim() || Boolean(busy)">{{ busy === source.id ? 'Saving' : 'Save key' }}</KButton>
                <a :href="source.keyUrl" target="_blank" rel="noreferrer">Get a key</a>
              </form>
            </div>
            <div v-if="source.id === 'hardcover' && source.on && source.hasKey && hcSync" class="key sync">
              <p :class="hcSync.error ? 'k-alarm' : 'k-muted'" role="status">{{ hardcoverLine }}</p>
              <p class="k-muted">What you are reading, how far you are, pauses, give-ups and stars go both ways. A book read on Hardcover is never moved back.</p>
              <KButton :working="busy === 'hardcover-sync' || hcSync.running" :disabled="Boolean(busy) || hcSync.running" @click="startHardcoverSync">{{ hcSync.running ? 'Syncing' : 'Sync now' }}</KButton>
              <p v-if="catalogueLine" class="k-muted" role="status">{{ catalogueLine }}</p>
              <p class="k-muted">Describe it in the Store searches this catalogue by what books are about, with a small model on this computer: no limit, nothing sent anywhere.</p>
            </div>
            <p v-if="problem.about === source.id" class="k-alarm problem" role="alert">{{ problem.text }}</p>
          </li>
        </ul>
      </section>

      <section aria-labelledby="set-store">
        <header><h2 id="set-store">Store</h2><p class="k-muted">An Anna’s Archive member key is optional. It makes downloads faster and skips the browser check.</p></header>
        <div class="body">
          <p v-if="!store" class="k-muted">Asking Anna’s Archive.</p>
          <p v-else-if="store.error" class="k-alarm">{{ store.error }}</p>
          <div v-else-if="store.keyConfigured" class="key"><span>Member key saved</span><KButton variant="ghost" :disabled="Boolean(busy)" @click="setStoreKey('')">Forget key</KButton></div>
          <form v-else class="key" @submit.prevent="setStoreKey((keys.store || '').trim())">
            <input v-model="keys.store" type="password" autocomplete="off" class="k-input" aria-label="Anna’s Archive member key" placeholder="Paste the key">
            <KButton type="submit" :working="busy === 'store'" :disabled="!keys.store?.trim() || Boolean(busy)">{{ busy === 'store' ? 'Saving' : 'Save key' }}</KButton>
          </form>
          <p v-if="problem.about === 'store'" class="k-alarm" role="alert">{{ problem.text }}</p>
        </div>
      </section>

      <section aria-labelledby="set-storygraph">
        <header><h2 id="set-storygraph">StoryGraph</h2><p class="k-muted">Adds StoryGraph's description, genres, series, moods, pace, what’s in each book and similar books when Kindred finds details for a book.</p>
          <p class="k-muted">StoryGraph only lets a real browser in. Sign in to StoryGraph in Chrome, Brave, Edge, Arc or Firefox, and Kindred borrows that browser's cookies. They stay on this computer. Safari can't be read.</p>
        </header>
        <div class="body">
          <p v-if="!storygraph" class="k-muted">Reading the cookies.</p>
          <p v-else-if="storygraph.error" class="k-alarm">{{ storygraph.error }}</p>
          <template v-else>
            <p v-if="storyGraphState" :class="storyGraphState.bad ? 'k-alarm' : ''" role="status">{{ storyGraphState.text }}</p>
            <p v-if="storyGraphNote" class="k-muted" role="status">{{ storyGraphNote }}</p>
            <div class="key">
              <KButton :variant="storygraph.configured && !storyGraphState?.bad ? 'secondary' : 'primary'" :working="busy === 'storygraph'" :disabled="Boolean(busy)" @click="grabCookies">Use my browser's sign-in</KButton>
              <KButton variant="ghost" :disabled="Boolean(busy)" @click="openSignIn">Open StoryGraph sign-in</KButton>
              <KButton v-if="storygraph.configured" variant="ghost" :disabled="Boolean(busy)" @click="setStoryGraphCookies('')">Forget</KButton>
            </div>
            <div v-if="storygraph.configured && sgShelf" class="sync">
              <p :class="sgShelf.sync.error ? 'k-alarm' : 'k-muted'" role="status">{{ syncLine }}</p>
              <p class="k-muted">Kindred sends what you are reading and how far you are, and takes back books you mark read on StoryGraph. A book read on StoryGraph is never moved back.</p>
              <div class="key">
                <KButton :working="sgShelf.sync.running" :disabled="Boolean(busy) || sgShelf.fill.running || sgShelf.sync.running" @click="startSync">{{ sgShelf.sync.running ? 'Syncing' : 'Sync now' }}</KButton>
                <KButton variant="ghost" :disabled="Boolean(busy) || sgShelf.fill.running" @click="lookAgain">Look up missing books again</KButton>
              </div>
              <div v-if="sgPrefs" class="sg-prefs">
                <label><input type="checkbox" :checked="sgPrefs.cardOnSend" @change="flipPref('cardOnSend')"> Put a page of what StoryGraph readers say at the front of books sent to the Kindle</label>
                <label><input type="checkbox" :checked="sgPrefs.autoSendUpNext" @change="flipPref('autoSendUpNext')"> When you finish a book, send the next Up Next book to the Kindle if it is plugged in</label>
              </div>
            </div>
            <details v-if="!storygraph.configured">
              <summary>Paste cookies instead</summary>
              <p class="k-muted">DevTools → Application → Cookies → app.thestorygraph.com → copy <code>cf_clearance</code> and <code>_storygraph_session</code> as <code>name=value; name=value</code>.</p>
              <form class="key" @submit.prevent="setStoryGraphCookies((keys.storygraph || '').trim())">
                <input v-model="keys.storygraph" type="text" autocomplete="off" class="k-input" aria-label="StoryGraph cookies" placeholder="cf_clearance=…; _storygraph_session=…">
                <KButton type="submit" :working="busy === 'storygraph'" :disabled="!keys.storygraph?.trim() || Boolean(busy)">{{ busy === 'storygraph' ? 'Saving' : 'Save cookies' }}</KButton>
              </form>
            </details>
          </template>
          <p v-if="problem.about === 'storygraph'" class="k-alarm" role="alert">{{ problem.text }}</p>
        </div>
      </section>

      <section aria-labelledby="set-usenet">
        <header><h2 id="set-usenet">Usenet</h2><p class="k-muted">A Deepbrid API key lets Kindred search NZBIndex and download EPUB/PDF posts through Deepbrid. Stored on this computer.</p></header>
        <div class="body">
          <p v-if="!usenet" class="k-muted">Reading the key.</p>
          <p v-else-if="usenet.error" class="k-alarm">{{ usenet.error }}</p>
          <div v-else-if="usenet.configured" class="key"><span>Deepbrid key saved</span><KButton variant="ghost" :disabled="Boolean(busy)" @click="setUsenetKey('')">Forget key</KButton></div>
          <form v-else class="key" @submit.prevent="setUsenetKey((keys.usenet || '').trim())">
            <input v-model="keys.usenet" type="password" autocomplete="off" class="k-input" aria-label="Deepbrid API key" placeholder="Paste the Deepbrid key">
            <KButton type="submit" :working="busy === 'usenet'" :disabled="!keys.usenet?.trim() || Boolean(busy)">{{ busy === 'usenet' ? 'Saving' : 'Save key' }}</KButton>
            <a href="https://www.deepbrid.com/account" target="_blank" rel="noreferrer">Get a key</a>
          </form>
          <p v-if="problem.about === 'usenet'" class="k-alarm" role="alert">{{ problem.text }}</p>
        </div>
      </section>

      <section aria-labelledby="set-look">
        <header><h2 id="set-look">Appearance</h2></header>
        <div class="body themes" role="radiogroup" aria-labelledby="set-look">
          <label v-for="[id, label] in THEMES" :key="id"><input v-model="theme" type="radio" name="theme" :value="id" @change="saveTheme(theme)">{{ label }}</label>
        </div>
      </section>

      <section v-if="settings.hidden.length" aria-labelledby="set-hidden">
        <header><h2 id="set-hidden">Hidden suggestions</h2><p class="k-muted">Books you asked Kindred not to suggest.</p></header>
        <div class="body">
          <details>
            <summary>{{ plural(settings.hidden.length, 'book') }}</summary>
            <ul><li v-for="book in settings.hidden" :key="book.title + book.authors"><span>{{ book.title }} <span class="k-muted">{{ book.authors.join(', ') }}</span></span><KButton variant="ghost" :disabled="Boolean(busy)" :aria-label="`Suggest ${book.title} again`" @click="unhide(book)">Suggest again</KButton></li></ul>
          </details>
          <p v-if="problem.about === 'hidden'" class="k-alarm" role="alert">{{ problem.text }}</p>
        </div>
      </section>

      <section aria-labelledby="set-files">
        <header><h2 id="set-files">Your files</h2><p class="k-muted">Pick any folder for your books, such as one in Documents or on another drive. The books on your shelf move with it.</p></header>
        <div class="body files">
          <h3>Books</h3>
          <p class="k-data">{{ settings.booksDir }}</p>
          <form class="key" @submit.prevent="chooseFolder">
            <input v-if="!settings.canPickFolder" v-model="folder" class="k-input" aria-label="Full path of the books folder" placeholder="Full path of the folder">
            <KButton type="submit" :working="busy === 'folder'" :disabled="Boolean(busy) || (!settings.canPickFolder && !folder.trim())">{{ busy === 'folder' ? 'Waiting for the folder' : settings.canPickFolder ? 'Choose folder' : 'Move books here' }}</KButton>
          </form>
          <p v-if="problem.about === 'folder'" class="k-alarm" role="alert">{{ problem.text }}</p>
          <p role="status">{{ moved }}</p>
          <h3>Everything else</h3>
          <p class="k-data">{{ settings.dataDir }}</p>
          <p class="k-muted">Covers, settings, keys and Kindle backups. These stay put.</p>
          <h3>Saved searches, details and covers</h3>
          <p class="k-muted">{{ settings.cacheBytes ? `${formatBytes(settings.cacheBytes)} kept so pages open quickly.` : 'Nothing saved yet.' }} Clearing this does not touch your books.</p>
          <KButton v-if="settings.cacheBytes" class="clear" :working="busy === 'cache'" :disabled="Boolean(busy)" @click="forget">{{ busy === 'cache' ? 'Clearing' : 'Clear' }}</KButton>
          <p v-if="problem.about === 'cache'" class="k-alarm" role="alert">{{ problem.text }}</p>
        </div>
      </section>
    </template>
  </main>
</template>

<style scoped>
.settings h1 { margin-bottom: 22px; }
section { display: flex; flex-wrap: wrap; gap: 16px 56px; padding: 24px 0 36px; border-top: 2px solid var(--k-ink); }
header { flex: 1 1 240px; display: flex; flex-direction: column; align-items: flex-start; gap: 8px; max-width: 340px; }
header .k-button { margin-top: 8px; }
section > ul, .body { flex: 999 1 460px; min-width: 0; }
li { display: grid; grid-template-columns: 1fr auto; align-items: center; gap: 4px 20px; padding: 12px 0; border-bottom: 1px solid var(--k-line); }
li:first-child { padding-top: 0; }
.switch { display: flex; align-items: center; gap: 14px; min-height: 44px; cursor: pointer; }
.switch > span { display: flex; flex-direction: column; }
input[type="checkbox"], input[type="radio"] { flex: none; width: 22px; height: 22px; margin: 0; accent-color: var(--k-ink); }
.state { font-size: 14px; text-align: right; }
.key, .key form { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 14px; }
li .key { grid-column: 1 / -1; padding-left: 36px; }
.key form { flex: 1; }
.key .k-input { flex: 1 1 200px; max-width: 360px; }
.key a { font-weight: 600; text-underline-offset: 4px; color: inherit; }
.problem { grid-column: 1 / -1; padding-left: 36px; }
.themes { display: flex; flex-wrap: wrap; gap: 4px 28px; }
.themes label { display: flex; align-items: center; gap: 10px; min-height: 44px; cursor: pointer; }
summary { min-height: 44px; line-height: 44px; font-weight: 600; cursor: pointer; }
.files { display: flex; flex-direction: column; gap: 8px; }
.files h3 { font-size: 16px; }
.files h3:not(:first-child) { margin-top: 16px; }
.clear { align-self: flex-start; }
.files p:empty { display: none; }
.k-data { overflow-wrap: anywhere; }
.sg-prefs { display: grid; gap: 8px; margin-top: 14px; font-size: 14px; }
.sg-prefs label { display: flex; align-items: flex-start; gap: 8px; }
.sg-prefs input { margin-top: 3px; accent-color: var(--k-ink); }
</style>
