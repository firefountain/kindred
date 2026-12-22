import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { createDiskCache } from './diskCache.js';
import { createMetadataService } from '@kindred/metadata-service';

// Where book details may come from. `key` names the environment variable that
// can supply a key in place of one saved here.
const SOURCES = [
  { id: 'openLibrary', name: 'Open Library', about: 'Titles, authors, publishers, ISBNs and what to read next.', on: true },
  { id: 'appleBooks', name: 'Apple Books', about: 'Descriptions, genres and covers.', on: true },
  { id: 'wikidata', name: 'Wikidata', about: 'Series names and numbers.', on: true },
  { id: 'googleBooks', name: 'Google Books', about: 'A second opinion on most details. Needs a free key.', on: true, key: 'GOOGLE_BOOKS_API_KEY', keyUrl: 'https://developers.google.com/books/docs/v1/using#APIKey' },
  { id: 'isbnDb', name: 'ISBNdb', about: 'Publishers and ISBNs. Needs a paid key.', on: true, key: 'ISBNDB_API_KEY', keyUrl: 'https://isbndb.com' },
  { id: 'libraryOfCongress', name: 'Library of Congress', about: 'American library records. Often refuses requests.', on: false },
  { id: 'crossref', name: 'Crossref', about: 'Academic books and papers.', on: false },
  // Not used for book details: these add moods, topics and what's in a book.
  { id: 'hardcover', name: 'Hardcover', about: 'Moods, genres, tags and content warnings, and searching by them. Needs your free API key.', on: true, key: 'HARDCOVER_API_KEY', keyUrl: 'https://hardcover.app/account/api', extra: true },
  { id: 'libraryThing', name: 'LibraryThing Talpa', about: 'Search in plain words that understands what you mean, for Describe it in the Store. 50 searches a day. Needs your free LibraryThing token.', on: true, key: 'LIBRARYTHING_TOKEN', keyUrl: 'https://www.librarything.com/developer', extra: true },
  { id: 'doesTheDogDie', name: 'DoesTheDogDie', about: 'What readers say happens in a book: does the dog die, and hundreds more. Needs your free API key.', on: true, key: 'DDD_API_KEY', keyUrl: 'https://www.doesthedogdie.com/profile', extra: true },
];
const byId = new Map(SOURCES.map(source => [source.id, source]));
const DAY = 24 * 60 * 60_000;
const CHECK_BOOK = { title: 'Frankenstein', authors: ['Mary Shelley'] };

export function createSettings(dataDir, { env = process.env, createService = createMetadataService } = {}) {
  const file = path.join(dataDir, 'settings.json');
  const listeners = [];
  const cacheDir = path.join(dataDir, 'cache');
  const caches = {
    details: createDiskCache(path.join(cacheDir, 'details')),
    searches: createDiskCache(path.join(cacheDir, 'searches')),
    covers: createDiskCache(path.join(cacheDir, 'covers'), { maxBytes: 300 * 1024 * 1024 }),
  };
  // Each source's answer is kept on its own, so one that failed is asked again
  // while the others are not. "Not found" is only believed for a day.
  async function remember(id, query, ask) {
    const key = JSON.stringify([id, query]);
    const kept = caches.details.get(key);
    if (kept && Date.now() - kept.at < (kept.value.length ? 30 : 1) * DAY) return kept.value;
    const results = await ask();
    if (Array.isArray(results)) caches.details.set(key, results);
    return results;
  }
  let service = null;

  function read() {
    try {
      const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
      return { sources: saved.sources || {}, keys: saved.keys || {}, booksDir: saved.booksDir || '', hidden: saved.hidden || [] };
    } catch (error) {
      // A damaged file must not be mistaken for an empty one and written over.
      if (error.code !== 'ENOENT') throw new Error(`Settings could not be read from ${file}: ${error.message}`);
      return { sources: {}, keys: {}, booksDir: '', hidden: [] };
    }
  }
  const keyOf = (source, saved) => (source.key && (env[source.key] || saved.keys[source.id])) || '';

  // Never includes a key, only whether there is one.
  function sources() {
    const saved = read();
    return SOURCES.map(source => {
      const hasKey = Boolean(keyOf(source, saved));
      const on = saved.sources[source.id] ?? source.on;
      return {
        id: source.id, name: source.name, about: source.about, on,
        needsKey: Boolean(source.key), keyUrl: source.keyUrl || '', hasKey,
        keyFromEnv: Boolean(source.key && env[source.key]),
        enabled: on && (!source.key || hasKey),
      };
    });
  }

  function update(patch) {
    const saved = read();
    const next = { sources: { ...saved.sources, ...patch.sources }, keys: { ...saved.keys, ...patch.keys }, booksDir: patch.booksDir ?? saved.booksDir, hidden: patch.hidden ?? saved.hidden };
    for (const [id, key] of Object.entries(next.keys)) if (!key) delete next.keys[id];
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(next, null, 2), { mode: 0o600 });
    fs.renameSync(`${file}.tmp`, file);
    service = null;
    for (const listener of listeners) listener();
  }

  function current() {
    if (service) return service;
    const saved = read();
    const timeoutMs = Number(env.METADATA_TIMEOUT_MS) || 8000;
    const keyed = id => ({ apiKey: keyOf(byId.get(id), saved), timeoutMs });
    service = createService({
      remember,
      openLibrary: { application: env.OPEN_LIBRARY_APPLICATION || 'Kindred', contact: env.OPEN_LIBRARY_CONTACT || '', timeoutMs },
      googleBooks: keyed('googleBooks'),
      isbnDb: keyed('isbnDb'),
      off: sources().filter(source => !source.enabled && !byId.get(source.id).extra).map(source => source.id),
    });
    return service;
  }

  // Stands in for a metadata service, so a change takes effect at the next lookup.
  const metadata = {
    search: (...args) => current().search(...args),
    enrich: (...args) => current().enrich(...args),
    onChange: listener => listeners.push(listener),
  };

  async function check() {
    const { providers } = await metadata.search(CHECK_BOOK, { fresh: true });
    return providers.map(({ providerId, resultCount, error }) => ({ id: providerId, ok: !error, found: resultCount, error: error?.message || '' }));
  }

  // Books never to suggest again: read elsewhere, or not wanted.
  const hidden = () => read().hidden;
  function hide({ title, authors }, on) {
    const same = book => book.title === title && book.authors.join() === authors.join();
    update({ hidden: [...hidden().filter(book => !same(book)), ...(on ? [{ title, authors }] : [])] });
  }

  const cacheBytes = () => Object.values(caches).reduce((sum, cache) => sum + cache.size(), 0);
  function clearCaches() {
    for (const cache of Object.values(caches)) cache.clear();
    for (const listener of listeners) listener();
  }

  // The key for a source that is switched on, or ''. Hardcover's page shows the
  // token with "Bearer " in front; either way works here.
  function keyFor(id) {
    const source = byId.get(id);
    const saved = read();
    if (!source || !(saved.sources[id] ?? source.on)) return '';
    return keyOf(source, saved).replace(/^Bearer\s+/i, '');
  }

  return { keyFor, file, caches, cacheBytes, clearCaches, hidden, hide, booksDir: () => read().booksDir, sources, update, metadata, check };
}

// The Mac's own folder window. Resolves to '' when the person cancels.
function askForFolder(prompt) {
  return new Promise((resolve, reject) => {
    execFile('osascript', ['-e', 'on run argv', '-e', 'activate', '-e', 'POSIX path of (choose folder with prompt (item 1 of argv))', '-e', 'end run', prompt], (error, stdout, stderr) => {
      if (!error) return resolve(stdout.trim());
      return stderr.includes('-128') ? resolve('') : reject(new Error('The folder window could not be opened.'));
    });
  });
}

const isPlain = value => value && typeof value === 'object' && !Array.isArray(value);

// Returns a message when the request is not one Kindred understands.
function problemWith(body) {
  if (!isPlain(body)) return 'Settings must be an object';
  for (const part of ['sources', 'keys']) if (part in body && !isPlain(body[part])) return `${part} must be an object`;
  for (const [id, on] of Object.entries(body.sources || {})) if (!byId.has(id) || typeof on !== 'boolean') return `Unknown source setting: ${id}`;
  for (const [id, key] of Object.entries(body.keys || {})) {
    if (!byId.get(id)?.key) return `${id} does not take a key`;
    if (typeof key !== 'string' || !/^[\x21-\x7e]{0,4000}$/.test(key.replace(/^Bearer\s+/i, ''))) return 'That key has spaces or characters a key cannot have';
  }
  return '';
}

export function createSettingsRouter(settings, { local, pickFolder = process.platform === 'darwin' ? askForFolder : null } = {}) {
  const router = express.Router();
  let picking = false;
  const view = () => ({
    sources: settings.sources(),
    dataDir: path.dirname(settings.file),
    hidden: settings.hidden(),
    cacheBytes: settings.cacheBytes(),
    booksDir: local?.booksDir() || '',
    canPickFolder: Boolean(pickFolder),
  });
  const answer = handler => async (req, res) => {
    try { return await handler(req, res); } catch (error) { return res.status(500).json({ error: error.message }); }
  };
  router.get('/', answer((_req, res) => res.json(view())));
  router.patch('/', answer((req, res) => {
    const problem = problemWith(req.body);
    if (problem) return res.status(400).json({ error: problem });
    settings.update({ sources: req.body.sources, keys: req.body.keys });
    return res.json(view());
  }));
  // Without a path this opens the folder window on the computer Kindred runs on.
  router.post('/books-folder', answer(async (req, res) => {
    let folder = String(req.body?.path || '').trim();
    if (!folder && pickFolder) {
      if (picking) return res.status(409).json({ error: 'The folder window is already open. It may be behind this one.' });
      picking = true;
      try { folder = await pickFolder('Choose where Kindred keeps your books. The books on your shelf move there too.'); } finally { picking = false; }
      if (!folder) return res.json({ ...view(), cancelled: true });
    }
    if (!path.isAbsolute(folder)) return res.status(400).json({ error: 'Give the full path of the folder' });
    const result = local.moveBooks(path.resolve(folder), booksDir => settings.update({ booksDir }));
    return res.json({ ...view(), ...result });
  }));
  router.post('/hidden', answer((req, res) => {
    const { title, authors, hidden } = req.body || {};
    const isText = value => typeof value === 'string' && value.length > 0 && value.length <= 500;
    if (!isText(title) || !Array.isArray(authors) || authors.length > 10 || !authors.every(isText) || typeof hidden !== 'boolean') return res.status(400).json({ error: 'Which book to hide is not clear' });
    settings.hide({ title, authors }, hidden);
    return res.json(view());
  }));
  router.delete('/cache', answer((_req, res) => {
    settings.clearCaches();
    return res.json(view());
  }));
  router.post('/check', answer(async (_req, res) => res.json({ results: await settings.check() })));
  return router;
}
