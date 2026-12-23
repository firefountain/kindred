import express from 'express';
import multer from 'multer';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import AdmZip from 'adm-zip';
import { XMLParser } from 'fast-xml-parser';
import { scanKindleMtp, syncCalibreMetadataToKindle, uploadBookToKindle, deleteBookFromKindle, safeUploadFilename } from './kindleMtp.js';
import { createLibraryStore, isSafeId } from './libraryStore.js';
import { createSecurityMiddleware, securityConfig } from './security.js';
import { createMetadataRouter } from './metadataApi.js';
import { createStoreRouter, fetchImage } from './storeApi.js';
import { createKindleConverter } from './kindleFormat.js';
import { createLocalStore } from './localStore.js';
import { configureStoryGraph, readStoryGraphPrefs, storyGraphProvider } from './storygraph.js';
import { escapeXml } from '@kindred/epub-core';
import { createStoryGraphShelf } from './storygraphShelf.js';
import { createMoreSources, createMoreSourcesRouter } from './moreSources.js';
import { createCatalogue } from './catalogue.js';
import { createHardcoverProvider } from '@kindred/provider-hardcover';
import { createDiskCache } from './diskCache.js';
import { createStoryGraphRouter } from './storygraphApi.js';
import { createComicCatalogue } from './comicCatalogue.js';
import { COMIC_EXTENSIONS } from './comicFile.js';
import { expandBookUploads, ARCHIVE_EXTENSIONS } from './archiveIntake.js';
import { prepareReviewedBook, matchReviewedMetadata } from './importPreparation.js';
import { plainText, enrichLibraryItem, searchMetadataForItem, useMetadataService } from './enrichment.js';
import { createLibraryRecommender, createRecommender } from '@kindred/metadata-service';
import { createCoverHandler } from './coverCache.js';
import { createReading } from './reading.js';
import { createSettings, createSettingsRouter } from './settings.js';

const PORT = Number(process.env.PORT || 4311);
const ROOT = path.resolve(process.cwd(), '..');

function defaultDataDir() {
  if (process.env.KINDRED_DATA_DIR) return path.resolve(process.env.KINDRED_DATA_DIR);
  if (process.platform === 'darwin') return path.join(os.homedir(), 'Library', 'Application Support', 'Kindred');
  if (process.platform === 'win32') return path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'Kindred');
  return path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share'), 'kindred');
}

const LEGACY_DATA_DIR = path.join(ROOT, 'data');
const SUPPORTED = new Set(['.epub', '.mobi', '.azw', '.azw3', '.pdf', '.kfx', ...COMIC_EXTENSIONS]);
// Stream uploads to disk rather than buffering up to 20 x 250MB in memory.
// Books are read back from these temp files one at a time at processing time.
const UPLOAD_TMP_DIR = path.join(os.tmpdir(), 'kindred-uploads');
fs.mkdirSync(UPLOAD_TMP_DIR, { recursive: true });
const upload = multer({ dest: UPLOAD_TMP_DIR, limits: { fileSize: 1024 * 1024 * 1024, files: 20 } });

function uploadBytesOf(file) {
  return file.buffer ?? fs.readFileSync(file.path);
}

function cleanupUploads(files = []) {
  for (const file of files || []) {
    if (file?.path) fs.rm(file.path, { force: true }, () => {});
  }
}

// Remove multer's temp files however the handler ends: success, early return,
// thrown error or a client that hung up mid-request.
function withUploadCleanup(handler) {
  return async (req, res, next) => {
    try {
      return await handler(req, res, next);
    } finally {
      cleanupUploads(req.files);
    }
  };
}

const JOB_RETENTION_MS = 60 * 60_000;
const MAX_JOBS = 200;

function pruneJobs(jobs, now = Date.now()) {
  for (const [id, job] of jobs) {
    if (job.finishedAt && now - Date.parse(job.finishedAt) > JOB_RETENTION_MS) jobs.delete(id);
  }
  if (jobs.size <= MAX_JOBS) return;
  // Map iteration is insertion order: drop the oldest finished jobs first.
  for (const [id, job] of jobs) {
    if (jobs.size <= MAX_JOBS) break;
    if (job.finishedAt) jobs.delete(id);
  }
}

// Fields enrichLibraryItem() may fill in.
const ENRICHED_FIELDS = ['authors', 'isbn', 'publisher', 'language', 'description', 'coverUrl', 'tags', 'series', 'seriesIndex', 'storygraph', 'storygraphId', 'storygraphUrl'];

export function createApp(options = {}) {
  const DATA_DIR = options.dataDir ? path.resolve(options.dataDir) : defaultDataDir();
  const kindle = { scanKindleMtp, syncCalibreMetadataToKindle, uploadBookToKindle, deleteBookFromKindle, ...(options.kindle || {}) };
  const enrichment = { enrichLibraryItem, searchMetadataForItem, ...(options.enrichment || {}) };
  const security = options.security || securityConfig(options.env || process.env);
  configureStoryGraph(DATA_DIR);
  const app = express();
  app.use(...createSecurityMiddleware(security));
  app.use(express.json({ limit: '2mb' }));
  fs.mkdirSync(DATA_DIR, { recursive: true });

  function migrateLegacyState() {
    if (path.resolve(DATA_DIR) === path.resolve(LEGACY_DATA_DIR)) return;
    const files = ['kindred-state.json', 'library.json'];
    for (const name of files) {
      const source = path.join(LEGACY_DATA_DIR, name);
      const target = path.join(DATA_DIR, name);
      if (!fs.existsSync(target) && fs.existsSync(source)) {
        fs.copyFileSync(source, target);
        console.log(`Migrated legacy Kindred state: ${source} -> ${target}`);
      }
    }
    const legacyBackups = path.join(LEGACY_DATA_DIR, 'backups');
    const targetBackups = path.join(DATA_DIR, 'backups');
    if (!fs.existsSync(targetBackups) && fs.existsSync(legacyBackups)) {
      fs.cpSync(legacyBackups, targetBackups, { recursive: true });
    }
  }

  if (options.migrateLegacy ?? !options.dataDir) migrateLegacyState();
  const store = createLibraryStore(DATA_DIR);
  const settings = options.settings || createSettings(DATA_DIR);
  useMetadataService(settings.metadata);
  const recommend = options.recommend || createRecommender({ cacheFile: path.join(DATA_DIR, 'recommendations.json') });
  const forYou = createLibraryRecommender(recommend);
  // Hidden suggestions are left out the same way as books already here.
  const ownedBooks = () => [...Object.values(store.read().libraries).flatMap(library => library.items || []), ...settings.hidden()];
  const canRecommend = () => settings.sources().find(source => source.id === 'openLibrary').enabled;
  const reading = createReading(DATA_DIR);
  // StoryGraph runs in the background: soon after a change, and every half hour.
  // When a book is finished, the next Up Next book goes to the Kindle, if it is plugged in.
  const sendNextUpNext = async () => {
    if (!readStoryGraphPrefs().autoSendUpNext) return;
    const next = storygraph.upNext().find(({ item }) => !item.sync?.filename);
    if (!next) return;
    try { await sendShelfItem(next.libraryId, next.item.id); console.log(`Up Next: sent “${next.item.title}” to the Kindle.`); }
    catch (error) { console.warn(`Up Next: “${next.item.title}” was not sent: ${error.message}`); }
  };
  const storyGraphPages = createDiskCache(path.join(DATA_DIR, 'cache', 'storygraph-pages'), { maxBytes: 10 * 1024 * 1024 });
  const storygraph = options.storygraph || createStoryGraphShelf({
    store, reading, provider: storyGraphProvider, owned: ownedBooks, log: message => console.warn(message),
    cache: storyGraphPages,
    onFinished: () => { setTimeout(sendNextUpNext, 0); },
  });
  // Hardcover and DoesTheDogDie run after StoryGraph, and soon after a key is saved.
  // Kindred's own catalogue of Hardcover's most-read books, searched by meaning on this computer.
  const catalogue = options.catalogue || createCatalogue({
    dir: DATA_DIR, log: message => console.warn(message),
    hardcover: () => { const key = settings.keyFor('hardcover'); return key ? createHardcoverProvider({ token: key }) : null; },
  });
  const moreSources = options.moreSources || createMoreSources({
    store, reading, catalogue, onFinished: () => { setTimeout(sendNextUpNext, 0); },
    // StoryGraph joins plain-word searches when they say a mood, pace or one of its genres.
    searchStoryGraph: async parsed => {
      if (!storyGraphProvider()) return [];
      const genres = parsed.about.length ? (await storyGraphProvider().genres().catch(() => [])).filter(genre => parsed.about.some(name => name.toLowerCase() === String(genre).toLowerCase())) : [];
      if (!parsed.moods.length && !parsed.paces.length && !genres.length) return [];
      return storygraph.discover({ moods: parsed.moods, paces: parsed.paces, genres, length: parsed.length }, { cache: storyGraphPages });
    },
    keyFor: id => settings.keyFor(id), log: message => console.warn(message), taste: () => storygraph.taste(),
    cache: createDiskCache(path.join(DATA_DIR, 'cache', 'more-sources'), { maxBytes: 10 * 1024 * 1024 }),
  });
  // The catalogue fills on its own, soon after start and after a key is saved; it resumes where it stopped.
  const buildCatalogue = delay => { const timer = setTimeout(() => catalogue.revive().catch(() => {}), delay); timer.unref?.(); };
  if (!options.catalogue && !options.dataDir) {
    buildCatalogue(20_000);
    // Every few minutes: start it again if it stopped, or if it got stuck (after the computer slept, say).
    const keepGoing = setInterval(() => catalogue.revive().catch(() => {}), 5 * 60_000);
    keepGoing.unref?.();
  }
  let moreTimer = null;
  settings.metadata.onChange(() => {
    if (!options.catalogue) buildCatalogue(5000);
    clearTimeout(moreTimer);
    moreTimer = setTimeout(() => moreSources.fill().then(() => moreSources.sync()).catch(error => console.warn(`Hardcover/DoesTheDogDie: ${error.message}`)), 3000);
    moreTimer.unref?.();
  });
  let storyGraphTimer = null;
  let storyGraphOn = false;
  const storyGraphSoon = (delay = 60_000) => {
    if (!storyGraphOn) return;
    clearTimeout(storyGraphTimer);
    storyGraphTimer = setTimeout(() => {
      storygraph.fill().then(() => storygraph.sync()).then(() => storygraph.fromYourAuthors()).catch(error => console.warn(`StoryGraph: ${error.message}`))
        .then(() => moreSources.fill()).then(() => moreSources.sync()).catch(error => console.warn(`Hardcover/DoesTheDogDie: ${error.message}`))
        .finally(() => { storyGraphTimer = setTimeout(() => storyGraphSoon(0), 30 * 60_000); storyGraphTimer.unref?.(); });
    }, delay);
    storyGraphTimer.unref?.();
  };
  const startStoryGraph = () => { storyGraphOn = true; storyGraphSoon(15_000); };
  function saveScan(result) {
    const library = store.saveScan(result);
    try { reading.addScan(result.reading, library); storyGraphSoon(); }
    catch (error) { console.warn(`Reading progress was not saved: ${error.message}`); }
    return describeFromShelf(library);
  }
  // A file name says little. A book sent from the shelf shows the shelf's
  // details on the Kindle page, except where something better was saved there.
  function describeFromShelf(library) {
    const sent = new Map(local.items().filter(item => item.sync?.filename).map(item => [item.sync.filename.toLowerCase(), item]));
    for (const item of library.items) {
      const shelf = sent.get(String(item.fileName || '').toLowerCase());
      if (!shelf) continue;
      const fields = ['type', 'title', 'subtitle', ...ENRICHED_FIELDS]
        .filter(key => shelf[key] != null && /^(|missing|device filename|Your shelf)$/.test(item.metadataSource?.[key] || ''));
      store.updateItem(library.id, item.id, {
        ...Object.fromEntries(fields.map(key => [key, shelf[key]])),
        metadataSource: Object.fromEntries(fields.map(key => [key, 'Your shelf'])),
      });
    }
    return store.get(library.id);
  }
  const comics = options.comics || createComicCatalogue({ sources: settings.sources, cache: settings.caches?.details });
  const local = options.local || createLocalStore(store, { describeComic: comics.describe, dataDir: DATA_DIR, booksDir: settings.booksDir, fetchImage: options.fetchImage || fetchImage });
  local.ensureShelf();
  const toKindle = options.toKindle || createKindleConverter(DATA_DIR, { fetchImage: options.fetchImage || fetchImage });
  const jobs = new Map();

  // Ids become object keys in the state file; refuse anything else up front.
  for (const param of ['libraryId', 'itemId', 'jobId']) {
    app.param(param, (req, res, next, value) => (isSafeId(value) ? next() : res.status(400).json({ error: `Invalid ${param}` })));
  }

  let mtpScanPromise = null;
  let mtpProgress = { phase: 'idle', current: 0, total: 0 };

  // The Kindle's MTP stack only tolerates one USB session at a time; two
  // concurrent operations collide on the interface ("Unable to claim the Kindle
  // USB interface"). Serialize every device operation through one chain so a
  // scan, an upload and a metadata sync can never overlap.
  let mtpChain = Promise.resolve();
  function withMtpLock(task) {
    const result = mtpChain.then(() => task());
    mtpChain = result.then(() => {}, () => {});
    return result;
  }

  function text(value) {
    if (value == null) return '';
    if (typeof value === 'string' || typeof value === 'number') return String(value);
    if (Array.isArray(value)) return text(value[0]);
    return text(value['#text'] ?? value._ ?? '');
  }

  function epubMetadataFromZip(zip) {
    try {
      const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@_' });
      const container = parser.parse(zip.readAsText('META-INF/container.xml'));
      const rootfile = container?.container?.rootfiles?.rootfile;
      const opfPath = Array.isArray(rootfile) ? rootfile[0]?.['@_full-path'] : rootfile?.['@_full-path'];
      if (!opfPath) return {};
      const opf = parser.parse(zip.readAsText(opfPath));
      const metadata = opf?.package?.metadata ?? {};
      const identifiers = Array.isArray(metadata['dc:identifier']) ? metadata['dc:identifier'] : [metadata['dc:identifier']].filter(Boolean);
      const isbn = identifiers.map(text).find(v => /^(97[89])?\d{9}[\dX]$/i.test(v.replace(/[-\s]/g, '')))?.replace(/[-\s]/g, '') ?? '';
      return {
        title: text(metadata['dc:title']),
        authors: (Array.isArray(metadata['dc:creator']) ? metadata['dc:creator'] : [metadata['dc:creator']]).filter(Boolean).map(text),
        publisher: text(metadata['dc:publisher']),
        language: text(metadata['dc:language']),
        description: text(metadata['dc:description']),
        isbn
      };
    } catch { return {}; }
  }

  function epubMetadataBuffer(buffer) {
    try { return epubMetadataFromZip(new AdmZip(buffer)); } catch { return {}; }
  }

  function inferFromFilename(filePath) {
    const base = path.basename(filePath, path.extname(filePath)).replaceAll('_', ' ').trim();
    const parts = base.split(/\s+-\s+/);
    return parts.length > 1 ? { authors: [parts[0]], title: parts.slice(1).join(' - ') } : { title: base, authors: [] };
  }

  function libraryPayload(library, connected = false) {
    if (!library) return { library: null, device: { connected: false }, items: [], books: [] };
    const items = library.items || [];
    return {
      library: { ...library, items: undefined, itemCount: items.length },
      device: { ...(library.device || {}), connected },
      items,
      books: items.filter(item => item.type === 'book'),
    };
  }

  function activeLibraryId() {
    return store.read().activeLibraryId || '';
  }

  function findItem(libraryId, itemId) {
    return store.get(libraryId)?.items?.find(item => item.id === itemId) || null;
  }

  function allowedPatch(body = {}) {
    const allowed = ['type','title','subtitle','authors','rightToLeft','isbn','asin','publisher','language','description','coverUrl','series','seriesIndex','tags','collections','storygraph','storygraphId','storygraphUrl','metadataSource','metadataMatch'];
    return Object.fromEntries(allowed.filter(key => key in body).map(key => [key, body[key]]));
  }

  // Enrichment awaits network lookups; the item may be edited meanwhile. Re-read
  // it right before writing and apply only the fields enrichment filled whose
  // value is still what enrichment started from, labelled with their provider.
  function applyEnrichment(libraryId, before, enriched) {
    const current = findItem(libraryId, before.id);
    if (!current) return { item: null, changed: false };
    const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
    const patch = {};
    const sources = {};
    for (const key of ENRICHED_FIELDS) {
      if (same(enriched[key], before[key])) continue; // enrichment did not fill it
      if (!same(current[key], before[key])) continue; // changed since; keep the newer value
      patch[key] = enriched[key];
      sources[key] = enriched.metadataSource?.[key] || 'metadata providers';
    }
    if (!Object.keys(patch).length) return { item: current, changed: false };
    if (enriched.metadataMatch) patch.metadataMatch = enriched.metadataMatch;
    patch.metadataSource = sources;
    return { item: store.updateItem(libraryId, before.id, patch), changed: true };
  }

  async function runEnrichmentJob(jobId, libraryId) {
    const library = store.get(libraryId);
    if (!library) throw new Error('Library not found');
    const candidates = (library.items || []).filter(item => item.type === 'book');
    const job = jobs.get(jobId);
    job.status = 'running';
    job.total = candidates.length;
    for (let index = 0; index < candidates.length; index += 1) {
      const item = findItem(libraryId, candidates[index].id);
      if (!item) continue;
      job.current = index;
      job.itemId = item.id;
      job.title = item.title;
      try {
        const enriched = await enrichment.enrichLibraryItem(item);
        if (applyEnrichment(libraryId, item, enriched).changed) job.updated += 1;
      } catch (error) {
        job.errors.push(`${item.title}: ${error.message}`);
      }
    }
    job.current = candidates.length;
    job.status = 'done';
    job.finishedAt = new Date().toISOString();
  }


  function parseCsvRows(input = '') {
    const rows = [];
    let row = [];
    let field = '';
    let quoted = false;
    const text = String(input).replace(/^\uFEFF/, '');
    for (let i = 0; i < text.length; i += 1) {
      const char = text[i];
      if (quoted) {
        if (char === '"' && text[i + 1] === '"') { field += '"'; i += 1; }
        else if (char === '"') quoted = false;
        else field += char;
      } else if (char === '"') quoted = true;
      else if (char === ',') { row.push(field); field = ''; }
      else if (char === '\n') { row.push(field.replace(/\r$/, '')); rows.push(row); row = []; field = ''; }
      else field += char;
    }
    if (field.length || row.length) { row.push(field.replace(/\r$/, '')); rows.push(row); }
    const headers = (rows.shift() || []).map(value => value.trim());
    return rows.filter(values => values.some(Boolean)).map(values => Object.fromEntries(headers.map((header, index) => [header, values[index] || ''])));
  }

  function cleanGoodreadsIsbn(value = '') {
    return String(value).replace(/^="|"$/g, '').replace(/[^0-9X]/gi, '').toUpperCase();
  }

  function normalizedBookKey(title = '', author = '') {
    const normalize = value => String(value).toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, ' ').trim();
    return `${normalize(title)}:${normalize(author)}`;
  }

  function importGoodreadsCsv(library, csv) {
    const rows = parseCsvRows(csv);
    if (!rows.length || !('Title' in rows[0])) throw new Error('This does not look like a Goodreads library export CSV.');
    const items = [...(library.items || [])];
    const byIsbn = new Map();
    const byBook = new Map();
    for (const item of items) {
      if (item.isbn) byIsbn.set(cleanGoodreadsIsbn(item.isbn), item);
      byBook.set(normalizedBookKey(item.title, item.authors?.[0]), item);
    }
    let matched = 0;
    let unmatched = 0;
    let updated = 0;
    const unmatchedRows = [];
    for (const row of rows) {
      const isbn13 = cleanGoodreadsIsbn(row.ISBN13);
      const isbn10 = cleanGoodreadsIsbn(row.ISBN);
      const key = normalizedBookKey(row.Title, row.Author);
      const item = (isbn13 && byIsbn.get(isbn13)) || (isbn10 && byIsbn.get(isbn10)) || byBook.get(key);
      if (!item) { unmatched += 1; unmatchedRows.push({ title: row.Title, author: row.Author, isbn: isbn13 || isbn10 }); continue; }
      matched += 1;
      const shelves = String(row.Bookshelves || '').split(',').map(value => value.trim()).filter(Boolean);
      const exclusiveShelf = String(row['Exclusive Shelf'] || '').trim();
      const tags = [...new Set([...(item.tags || []), ...shelves])];
      const collections = [...new Set([...(item.collections || []), ...(exclusiveShelf ? [exclusiveShelf] : [])])];
      const goodreads = {
        bookId: String(row['Book Id'] || ''),
        rating: Number(row['My Rating'] || 0) || null,
        averageRating: Number(row['Average Rating'] || 0) || null,
        review: String(row['My Review'] || ''),
        privateNotes: String(row['Private Notes'] || ''),
        dateRead: String(row['Date Read'] || ''),
        dateAdded: String(row['Date Added'] || ''),
        exclusiveShelf,
        shelves,
        readCount: Number(row['Read Count'] || 0) || 0,
        ownedCopies: Number(row['Owned Copies'] || 0) || 0,
        importedAt: new Date().toISOString(),
      };
      Object.assign(item, {
        title: item.title || row.Title || '',
        authors: item.authors?.length ? item.authors : [row.Author].filter(Boolean),
        isbn: item.isbn || isbn13 || isbn10,
        publisher: item.publisher || row.Publisher || '',
        tags,
        collections,
        goodreads,
        metadataSource: { ...(item.metadataSource || {}), goodreads: 'Goodreads export', tags: shelves.length ? 'Goodreads export' : item.metadataSource?.tags },
        updatedAt: new Date().toISOString(),
      });
      updated += 1;
    }
    return { items, summary: { totalRows: rows.length, matched, updated, unmatched, unmatchedRows: unmatchedRows.slice(0, 50) } };
  }

  // API v1. The Vue app is deliberately just one client of this API.
  app.get('/api/v1/health', (_req, res) => res.json({ ok: true, apiVersion: 1 }));
  app.get('/api/v1/providers', (_req, res) => res.json({
    providers: [
      ...settings.sources(),
      { id: 'goodreads-export', name: 'Goodreads Library Export', free: true, enabled: true, mode: 'csv-import' },
    ],
  }));

  app.get('/api/v1/status', (_req, res) => {
    const state = store.read();
    res.json({
      dataDir: DATA_DIR,
      stateFile: store.stateFile,
      activeLibraryId: state.activeLibraryId,
      libraryCount: Object.keys(state.libraries || {}).length,
      persistent: true,
      storage: 'json-state',
    });
  });

  app.get('/api/v1/libraries', (_req, res) => {
    const state = store.read();
    res.json({ activeLibraryId: state.activeLibraryId, libraries: store.list() });
  });

  app.get('/api/v1/libraries/:libraryId', (req, res) => {
    const library = store.get(req.params.libraryId);
    if (!library) return res.status(404).json({ error: 'Library not found' });
    return res.json(libraryPayload(library, false));
  });

  app.post('/api/v1/libraries/:libraryId/open', (req, res) => {
    const library = store.setActive(req.params.libraryId);
    if (!library) return res.status(404).json({ error: 'Library not found' });
    return res.json(libraryPayload(library, false));
  });

  app.patch('/api/v1/libraries/:libraryId', (req, res) => {
    const library = store.rename(req.params.libraryId, req.body?.name);
    if (!library) return res.status(404).json({ error: 'Library not found' });
    return res.json({ library: { ...library, items: undefined, itemCount: library.items?.length || 0 } });
  });

  app.get('/api/v1/libraries/:libraryId/items', (req, res) => {
    const library = store.get(req.params.libraryId);
    if (!library) return res.status(404).json({ error: 'Library not found' });
    const type = req.query.type ? String(req.query.type) : '';
    const query = String(req.query.q || '').toLowerCase().trim();
    let items = library.items || [];
    if (type) items = items.filter(item => item.type === type);
    if (query) items = items.filter(item => [item.title, ...(item.authors || []), ...(item.tags || []), item.series, item.isbn, item.asin].join(' ').toLowerCase().includes(query));
    return res.json({ libraryId: library.id, items, total: items.length });
  });

  function nothingWrittenReason(preview) {
    return preview.skippedEntries
      ? `Nothing was written: 0 catalogue entries matched with changes; ${preview.skippedEntries} items were skipped.`
      : 'Nothing was written: the Kindle catalogue already contains the same metadata.';
  }

  // Preview and write in one lock slot, reading the library inside it so the
  // write uses the state current when the device became free. A non-dry-run
  // sync returns its preview unchanged (and writes nothing) when there are no
  // catalogue changes.
  function syncInOneLockSlot(libraryId) {
    return withMtpLock(async () => {
      const library = store.get(libraryId);
      if (!library) throw new Error('Library not found');
      return kindle.syncCalibreMetadataToKindle({
        library,
        dryRun: false,
        backupDir: path.join(DATA_DIR, 'backups', libraryId),
      });
    });
  }

  app.put('/api/v1/libraries/:libraryId/items/:itemId', async (req, res) => {
    const item = store.updateItem(req.params.libraryId, req.params.itemId, allowedPatch(req.body));
    if (!item) return res.status(404).json({ error: 'Library item not found' });

    // Save means save. Persist locally first, then mirror the catalogue entry to
    // the connected Kindle and verify the exact metadata by reading it back.
    // A disconnected Kindle never causes the local edit to be lost.
    const library = store.get(req.params.libraryId);
    const shouldSync = req.query.sync !== 'false' && req.body?.syncToKindle !== false && library?.kind !== 'local';
    if (!shouldSync || item.type !== 'book') return res.json({ item, sync: { attempted: false } });

    try {
      const result = await syncInOneLockSlot(req.params.libraryId);
      if (!result.written) {
        // The local save succeeded; the Kindle simply had nothing to change.
        return res.json({
          item,
          sync: { attempted: true, written: false, verified: false, reason: nothingWrittenReason(result), preview: result },
        });
      }
      store.updateLibrary(req.params.libraryId, {
        sync: {
          lastSyncedAt: new Date().toISOString(),
          target: 'metadata.calibre',
          verified: Boolean(result.verified),
          verifiedEntries: result.verifiedEntries || 0,
          sha256: result.writtenSha256 || '',
          changedEntries: result.changedEntries,
          backupPath: result.backupPath || '',
        },
      });
      return res.json({ item: store.get(req.params.libraryId)?.items?.find(value => value.id === item.id) || item, sync: { attempted: true, ...result } });
    } catch (error) {
      return res.status(207).json({
        item,
        sync: { attempted: true, written: false, verified: false, error: error.message },
        warning: `Metadata was saved locally, but Kindle catalogue sync failed: ${error.message}`,
      });
    }
  });

  const readingView = () => reading.view(Object.values(store.read().libraries));
  app.get('/api/v1/reading', (_req, res) => {
    try { return res.json(readingView()); }
    catch (error) { return res.status(500).json({ error: `Your reading history could not be read. ${error.message}` }); }
  });
  app.put('/api/v1/libraries/:libraryId/items/:itemId/reading', (req, res) => {
    const item = findItem(req.params.libraryId, req.params.itemId);
    if (!item) return res.status(404).json({ error: 'Library item not found' });
    const percent = req.body?.percent;
    if (typeof percent !== 'number' || !(percent >= 0 && percent <= 1)) return res.status(400).json({ error: 'percent must be between 0 and 1' });
    try {
      reading.setPercent(item, store.get(req.params.libraryId), percent);
      return res.json(readingView());
    } catch (error) { return res.status(500).json({ error: `Your progress was not saved. ${error.message}` }); }
  });

  app.get('/api/v1/libraries/:libraryId/items/:itemId/recommendations', async (req, res) => {
    const item = findItem(req.params.libraryId, req.params.itemId);
    if (!item) return res.status(404).json({ error: 'Library item not found' });
    if (!canRecommend()) return res.json({ off: true });
    try {
      return res.json(await recommend(item, ownedBooks()));
    } catch (error) {
      return res.status(502).json({ error: error.message });
    }
  });

  // Answers at once with what is known; `start` looks up the rest in the background.
  app.post('/api/v1/recommendations', async (req, res) => {
    if (!canRecommend()) return res.json({ off: true });
    try { return res.json(await forYou(ownedBooks(), { start: req.body?.start === true })); }
    catch (error) { return res.status(500).json({ error: error.message }); }
  });

  app.post('/api/v1/libraries/:libraryId/items/:itemId/enrich', async (req, res) => {
    const item = findItem(req.params.libraryId, req.params.itemId);
    if (!item) return res.status(404).json({ error: 'Library item not found' });
    try {
      const enriched = await enrichment.enrichLibraryItem(item);
      const applied = applyEnrichment(req.params.libraryId, item, enriched);
      if (!applied.item) return res.status(404).json({ error: 'Library item not found' });
      return res.json({ item: applied.item });
    } catch (error) {
      return res.status(500).json({ error: error.message });
    }
  });


  app.post('/api/v1/libraries/:libraryId/imports/goodreads', (req, res) => {
    const library = store.get(req.params.libraryId);
    if (!library) return res.status(404).json({ error: 'Library not found' });
    const csv = req.body?.csv;
    if (!csv) return res.status(400).json({ error: 'Goodreads CSV content is required' });
    try {
      const result = importGoodreadsCsv(library, csv);
      const updated = store.updateLibrary(req.params.libraryId, {
        items: result.items,
        imports: {
          ...(library.imports || {}),
          goodreads: { ...result.summary, importedAt: new Date().toISOString() },
        },
      });
      return res.json({ summary: result.summary, library: libraryPayload(updated, false) });
    } catch (error) {
      return res.status(400).json({ error: error.message });
    }
  });

  app.post('/api/v1/libraries/:libraryId/enrichment-jobs', (req, res) => {
    if (!store.get(req.params.libraryId)) return res.status(404).json({ error: 'Library not found' });
    pruneJobs(jobs);
    const id = `job_${crypto.randomUUID()}`;
    const job = { id, type: 'fill-missing-metadata', libraryId: req.params.libraryId, status: 'queued', current: 0, total: 0, updated: 0, errors: [], createdAt: new Date().toISOString() };
    jobs.set(id, job);
    // Enrichment only ever fills missing fields, so `onlyMissing` needs no branch.
    setImmediate(() => runEnrichmentJob(id, req.params.libraryId).catch(error => {
      job.status = 'failed'; job.error = error.message; job.finishedAt = new Date().toISOString();
    }));
    return res.status(202).json({ job });
  });

  app.get('/api/v1/jobs/:jobId', (req, res) => {
    const job = jobs.get(req.params.jobId);
    if (!job) return res.status(404).json({ error: 'Job not found' });
    return res.json({ job });
  });


  app.post('/api/v1/libraries/:libraryId/sync-preview', async (req, res) => {
    const library = store.get(req.params.libraryId);
    if (!library) return res.status(404).json({ error: 'Library not found' });
    try {
      const preview = await withMtpLock(() => kindle.syncCalibreMetadataToKindle({ library: store.get(req.params.libraryId) || library, dryRun: true }));
      return res.json({ preview });
    } catch (error) {
      return res.status(500).json({ error: error.message });
    }
  });

  app.post('/api/v1/libraries/:libraryId/sync', async (req, res) => {
    const library = store.get(req.params.libraryId);
    if (!library) return res.status(404).json({ error: 'Library not found' });
    try {
      const result = await syncInOneLockSlot(req.params.libraryId);
      if (!result.written) {
        return res.status(409).json({ error: nothingWrittenReason(result), preview: result });
      }
      const updated = store.updateLibrary(req.params.libraryId, {
        sync: {
          lastSyncedAt: new Date().toISOString(),
          target: 'metadata.calibre',
          verified: Boolean(result.verified),
          sha256: result.writtenSha256 || '',
          affectsKindleDisplay: false,
          changedEntries: result.changedEntries,
          backupPath: result.backupPath || '',
        },
      });
      return res.json({ result, library: updated ? { ...updated, items: undefined, itemCount: updated.items?.length || 0 } : null });
    } catch (error) {
      return res.status(500).json({ error: error.message });
    }
  });


  app.post('/api/v1/libraries/:libraryId/books/inspect', upload.array('books', 20), withUploadCleanup(async (req, res) => {
    const library = store.get(req.params.libraryId);
    if (!library) return res.status(404).json({ error: 'Library not found' });
    const files = req.files || [];
    if (!files.length) return res.status(400).json({ error: 'Select at least one book file' });
    const invalid = files.filter(file => !SUPPORTED.has(path.extname(file.originalname).toLowerCase()));
    if (invalid.length) return res.status(400).json({ error: `Unsupported format: ${invalid.map(file => file.originalname).join(', ')}` });

    const drafts = [];
    for (const file of files) {
      const extension = path.extname(file.originalname).toLowerCase();
      const embedded = extension === '.epub' ? epubMetadataBuffer(uploadBytesOf(file)) : {};
      const inferred = inferFromFilename(file.originalname);
      const base = {
        clientId: crypto.randomUUID(),
        fileName: file.originalname,
        size: file.size,
        format: extension.slice(1).toUpperCase(),
        title: embedded.title || inferred.title,
        authors: embedded.authors?.length ? embedded.authors : inferred.authors,
        isbn: embedded.isbn || '',
        publisher: embedded.publisher || '',
        language: embedded.language || '',
        description: plainText(embedded.description || ''),
        coverUrl: '', series: '', seriesIndex: null, tags: [], collections: [], type: 'book',
        metadataSource: {
          title: embedded.title ? 'embedded EPUB' : 'filename',
          authors: embedded.authors?.length ? 'embedded EPUB' : 'filename',
          isbn: embedded.isbn ? 'embedded EPUB' : '',
        },
      };
      let enriched = base;
      try { enriched = await enrichment.enrichLibraryItem(base); }
      catch (error) { enriched = { ...base, inspectionWarning: error.message }; }
      drafts.push(enriched);
    }
    return res.json({ drafts });
  }));

  app.post('/api/v1/libraries/:libraryId/books', upload.array('books', 20), withUploadCleanup(async (req, res) => {
    const library = store.get(req.params.libraryId);
    if (!library) return res.status(404).json({ error: 'Library not found' });
    const files = req.files || [];
    if (!files.length) return res.status(400).json({ error: 'Select at least one book file' });

    const uploadable = new Set([...SUPPORTED, ...ARCHIVE_EXTENSIONS]);
    const invalid = files.filter(file => !uploadable.has(path.extname(file.originalname).toLowerCase()));
    if (invalid.length) return res.status(400).json({ error: `Unsupported format: ${invalid.map(file => file.originalname).join(', ')}` });

    let reviewedMetadata = [];
    try { reviewedMetadata = JSON.parse(req.body?.metadata || '[]'); }
    catch { return res.status(400).json({ error: 'Invalid reviewed metadata payload' }); }
    if (!Array.isArray(reviewedMetadata) || reviewedMetadata.some(entry => !entry || typeof entry !== 'object' || Array.isArray(entry))) {
      return res.status(400).json({ error: 'Reviewed metadata must be an array of objects' });
    }
    // The Kindle stores the sanitised filename, so key reviews by both forms.
    const reviewedByName = new Map();
    for (const entry of reviewedMetadata) {
      const name = String(entry.fileName || '');
      if (!name) continue;
      reviewedByName.set(name.toLowerCase(), entry);
      const uploadedName = safeUploadFilename(name).toLowerCase();
      if (!reviewedByName.has(uploadedName)) reviewedByName.set(uploadedName, entry);
    }

    // Expand any archives into individual books and drop duplicates before upload.
    let discovered;
    try { discovered = expandBookUploads(files); }
    catch (error) { return res.status(400).json({ error: error.message }); }
    if (!discovered.books.length) return res.status(400).json({ error: 'No supported books were found in the upload.' });

    // Pair each discovered book with its reviewed metadata (by content hash or origin).
    const paired = matchReviewedMetadata(discovered.books, reviewedMetadata);

    const added = [];
    const errors = [];
    for (const { book, review } of paired) {
      let prepared;
      try {
        // Write the reviewed metadata back into the EPUB and verify before upload.
        prepared = prepareReviewedBook(book, review || {});
      } catch (error) {
        // Writeback failed: fall back to the original bytes so the upload still succeeds, marked unverified.
        prepared = { ...book, uploadBuffer: book.load(), writeback: { attempted: true, verified: false, reason: error.message } };
      }
      try {
        const file = await toKindle({ fileName: prepared.fileName, bytes: prepared.uploadBuffer, item: { ...prepared.writeback?.metadata, ...review } });
        const result = await withMtpLock(() => kindle.uploadBookToKindle({ filename: file.filename, bytes: new Uint8Array(file.bytes) }));
        added.push({ ...result, fileName: prepared.fileName, archiveName: book.archiveName, writeback: prepared.writeback });
        // The review paired with this exact book wins over a filename lookup.
        if (review && result?.filename) reviewedByName.set(String(result.filename).toLowerCase(), review);
      } catch (error) {
        errors.push({ filename: book.fileName, archiveName: book.archiveName, error: error.message });
      }
    }

    let refreshed = null;
    if (added.length) {
      // Reconcile the catalogue with a post-upload scan. A scan failure (the
      // normal MTP flakiness) must not drop the response: report partial success.
      try {
        const result = await withMtpLock(() => kindle.scanKindleMtp({ onProgress: progress => { mtpProgress = progress; } }));
        refreshed = saveScan(result);
        for (const item of refreshed.items || []) {
          const reviewed = reviewedByName.get(String(item.fileName || '').toLowerCase());
          if (reviewed) store.updateItem(refreshed.id, item.id, allowedPatch(reviewed));
        }
        refreshed = store.get(refreshed.id);
      } catch (error) {
        errors.push({ filename: '(post-upload scan)', error: error.message });
      }
    }

    const payload = {
      added,
      errors,
      summary: discovered.summary,
      library: refreshed ? libraryPayload(refreshed, true) : libraryPayload(library, true),
    };
    if (errors.length && !added.length) {
      const first = errors[0]?.error || 'unknown error';
      return res.status(422).json({
        error: `None of the ${errors.length} book${errors.length === 1 ? '' : 's'} could be added to the Kindle: ${first}`,
        ...payload,
      });
    }
    return res.status(201).json(payload);
  }));

  // Local shelf intake: files are enriched and stored locally, never uploaded.
  app.post('/api/v1/libraries/:libraryId/books/local', upload.array('books', 20), withUploadCleanup(async (req, res) => {
    const library = store.get(req.params.libraryId);
    if (!library) return res.status(404).json({ error: 'Library not found' });
    if (library.kind !== 'local') return res.status(400).json({ error: 'Library is not a local shelf' });
    const files = req.files || [];
    if (!files.length) return res.status(400).json({ error: 'Select at least one book file' });

    const uploadable = new Set([...SUPPORTED, ...ARCHIVE_EXTENSIONS]);
    const invalid = files.filter(file => !uploadable.has(path.extname(file.originalname).toLowerCase()));
    if (invalid.length) return res.status(400).json({ error: `Unsupported format: ${invalid.map(file => file.originalname).join(', ')}` });

    let discovered;
    try { discovered = expandBookUploads(files); }
    catch (error) { return res.status(400).json({ error: error.message }); }
    if (!discovered.books.length) return res.status(400).json({ error: 'No supported books were found in the upload.' });

    const added = [];
    const errors = [];
    for (const book of discovered.books) {
      try {
        const extension = path.extname(book.fileName).toLowerCase();
        const type = COMIC_EXTENSIONS.has(extension) ? 'comic' : 'book';
        if (type === 'book' && extension !== '.epub') throw new Error('Only EPUB books and CBZ or CBR comics can be added to the shelf');
        // Loading inside the try keeps one unreadable archive entry from failing the whole batch.
        const bytes = book.load ? book.load() : book.buffer;
        const md5 = crypto.createHash('md5').update(bytes).digest('hex');
        const result = await local.addBook({ buffer: bytes, md5, fileName: book.fileName, type, source: 'upload' });
        added.push(result.item);
      } catch (error) {
        errors.push({ fileName: book.fileName, archiveName: book.archiveName, error: error.message });
      }
    }
    if (errors.length && !added.length) return res.status(422).json({ error: `None of the books could be added: ${errors[0].error}`, errors });
    if (added.length) storyGraphSoon(5000);
    return res.status(201).json({ added, errors, library: libraryPayload(store.get(library.id), false) });
  }));

  // Re-scans the Kindle so the Kindle view reflects a send or a removal.
  // Runs inside the caller's MTP lock slot; failure is reported, not thrown.
  async function rescanKindle() {
    try {
      const result = await kindle.scanKindleMtp({ onProgress: progress => { mtpProgress = progress; } });
      return { library: saveScan(result), error: '' };
    } catch (error) {
      return { library: null, error: error.message };
    }
  }

  // Move out: copy a shelf book onto the Kindle. The shelf keeps its copy.
  // The first page of a Kindle copy: what StoryGraph readers say about the book.
  function cardPage(book, card) {
    if (!card || (!card.moods.length && !card.line && !card.lot.length)) return null;
    const x = escapeXml;
    const parts = [
      `<h1>${x(book.title)}</h1>`,
      `<p class="s">${x([(book.authors || []).join(', '), card.series].filter(Boolean).join(' · '))}</p>`,
      card.line && `<p>${x(card.line)}</p><p class="s">Written by SGAI, StoryGraph's own AI.</p>`,
      (card.moods.length || card.pace) && `<p class="k">Mood</p><p>${x([...card.moods, card.pace && `${card.pace}-paced`].filter(Boolean).join(', '))}</p>`,
      card.lot.length && `<p class="k">A lot of</p><p>${x(card.lot.join(', '))}</p>`,
      card.some.length && `<p class="k">Some</p><p>${x(card.some.join(', '))}</p>`,
      `<p class="s k">From StoryGraph readers${card.rating ? ` · ${x(card.rating.toFixed(2))} stars` : ''}</p>`,
    ];
    return { title: 'About this book', body: parts.filter(Boolean).join('\n') };
  }

  // Copies a shelf book onto the Kindle. The shelf keeps its copy.
  async function sendShelfItem(libraryId, itemId) {
    const library = store.get(libraryId);
    const refuse = (status, message) => Object.assign(new Error(message), { status });
    if (!library) throw refuse(404, 'Library not found');
    if (library.kind !== 'local') throw refuse(400, 'Only shelf books can be sent to the Kindle');
    if (library.id !== local.shelfId) throw refuse(400, 'Book files are only kept for the main shelf');
    const found = local.readBookFile(itemId);
    if (!found) throw refuse(404, 'The book file is missing from the shelf');
    // Converted before the USB lock: it can take a while for a big book.
    const frontPage = readStoryGraphPrefs().cardOnSend ? await storygraph.cardFor(found.item).then(card => cardPage(found.item, card)).catch(() => null) : null;
    const file = await toKindle({ fileName: found.item.fileName || `${found.item.id}.epub`, bytes: found.buffer, item: found.item, frontPage });
    const { result, item, rescan } = await withMtpLock(async () => {
      const uploaded = await kindle.uploadBookToKindle({ filename: file.filename, bytes: new Uint8Array(file.bytes) });
      // Marked before the scan, so the scan can tell which shelf book this is.
      const marked = store.updateItem(library.id, found.item.id, {
        sync: { status: 'sent', at: new Date().toISOString(), verified: Boolean(uploaded.verified), filename: uploaded.filename },
      });
      return { result: uploaded, item: marked, rescan: await rescanKindle() };
    });
    return {
      result,
      item,
      kindle: rescan.library ? libraryPayload(rescan.library, true) : null,
      warning: rescan.error ? `Sent, but the Kindle list could not be refreshed: ${rescan.error}` : '',
    };
  }

  // Move out: copy a shelf book onto the Kindle.
  app.post('/api/v1/libraries/:libraryId/items/:itemId/send', async (req, res) => {
    try { return res.json(await sendShelfItem(req.params.libraryId, req.params.itemId)); }
    catch (error) { return res.status(error.status || 500).json({ error: error.message }); }
  });


  // Remove a book file from the Kindle. The shelf (if it has the book) is untouched.
  app.delete('/api/v1/libraries/:libraryId/items/:itemId/device', async (req, res) => {
    const library = store.get(req.params.libraryId);
    if (!library) return res.status(404).json({ error: 'Library not found' });
    if (library.kind === 'local') return res.status(400).json({ error: 'Shelf books are not on the Kindle; open the Kindle view to remove a book from the device' });
    const item = (library.items || []).find(value => value.id === req.params.itemId);
    if (!item) return res.status(404).json({ error: 'Library item not found' });
    try {
      const result = await withMtpLock(() => kindle.deleteBookFromKindle({
        handle: item.mtpHandle, fileName: item.fileName, relativePath: item.relativePath,
      }));
      const current = store.get(library.id);
      const updated = store.updateLibrary(library.id, { items: (current?.items || []).filter(value => value.id !== item.id) });
      // Clear the "On Kindle" mark on the shelf copy sent under this file name.
      for (const shelfItem of local.items()) {
        if (shelfItem.sync?.status === 'sent' && String(shelfItem.sync.filename || '').toLowerCase() === String(item.fileName || '').toLowerCase()) {
          store.updateItem(local.shelfId, shelfItem.id, { sync: { status: 'local' } });
        }
      }
      return res.json({ result, kindle: libraryPayload(updated || store.get(library.id), false) });
    } catch (error) {
      if (error.code === 'NOT_FOUND') {
        const current = store.get(library.id);
        const updated = store.updateLibrary(library.id, { items: (current?.items || []).filter(value => value.id !== item.id) });
        return res.status(404).json({ error: error.message, kindle: libraryPayload(updated, false) });
      }
      return res.status(500).json({ error: error.message });
    }
  });

  app.post('/api/v1/devices/kindle/scan', async (_req, res) => {
    if (mtpScanPromise) return res.status(409).json({ error: 'A Kindle scan is already running', progress: mtpProgress });
    mtpScanPromise = withMtpLock(() => kindle.scanKindleMtp({ onProgress: progress => { mtpProgress = progress; } }));
    try {
      const result = await mtpScanPromise;
      const library = saveScan(result);
      mtpProgress = { phase: 'done', current: result.items.length, total: result.items.length };
      return res.json(libraryPayload(library, true));
    } catch (error) {
      mtpProgress = { phase: 'error', current: 0, total: 0, error: error.message };
      return res.status(500).json({ error: error.message });
    } finally {
      mtpScanPromise = null;
    }
  });

  app.get('/api/v1/devices/kindle/scan/status', (_req, res) => res.json({ scanning: Boolean(mtpScanPromise), progress: mtpProgress }));
  app.post('/api/v1/metadata/search', async (req, res) => {
    const item = req.body || {};
    if (!item.title && !item.isbn) return res.status(400).json({ error: 'Title or ISBN is required' });
    try { return res.json(await enrichment.searchMetadataForItem(item)); }
    catch (error) { return res.status(500).json({ error: error.message, items: [] }); }
  });

  // Share the single library store with the v2 router so v1 and v2 writes don't
  // race on two separate in-memory instances over the same JSON file.
  app.use('/api/v2/metadata', createMetadataRouter({ store, service: settings.metadata }));
  app.use('/api/v1/settings', createSettingsRouter(settings, { local }));
  app.get('/api/v1/covers', createCoverHandler(settings.caches.covers));
  app.use('/api/v1/store', createStoreRouter({ dataDir: DATA_DIR, store, local, comics, searches: settings.caches.searches, lock: withMtpLock, upload: kindle.uploadBookToKindle, toKindle, onStoryGraph: () => storyGraphSoon(2000), onShelfChange: () => storyGraphSoon() }));
  app.get('/api/v1/sources/catalogue', (request, response) => response.json(catalogue.status()));
  app.use('/api/v1/sources', createMoreSourcesRouter({ sources: moreSources }));
  app.use('/api/v1/storygraph', createStoryGraphRouter({ shelf: storygraph, store, cache: createDiskCache(path.join(DATA_DIR, 'cache', 'storygraph-browse'), { maxBytes: 5 * 1024 * 1024 }) }));

  return { app, store, jobs, dataDir: DATA_DIR, security, withMtpLock, startStoryGraph };
}

function isMainModule() {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMainModule()) {
  const { app, store, security, startStoryGraph } = createApp();
  startStoryGraph();
  const server = app.listen(PORT, security.host, () => {
    const state = store.read();
    const shownHost = security.host.includes(':') ? `[${security.host}]` : security.host;
    console.log(`Kindred API listening at http://${shownHost}:${PORT}`);
    console.log(`Allowed browser origins: ${[...security.allowedOrigins].join(', ')}`);
    if (security.apiToken) console.log('API token required (KINDRED_API_TOKEN is set).');
    console.log(`Kindred persistent state: ${store.stateFile}`);
    console.log(`Remembered libraries: ${Object.keys(state.libraries || {}).length}; active: ${state.activeLibraryId || 'none'}`);
  });
  server.on('error', error => {
    console.error(`Kindred API failed to listen on ${security.host}:${PORT}: ${error.message}`);
    process.exitCode = 1;
  });
}
