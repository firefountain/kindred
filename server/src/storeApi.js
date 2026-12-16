import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { createAnnasProvider } from '@kindred/provider-annas-archive';
import { createPublicationsProvider } from '@kindred/provider-publications';
import { readConfig, writeConfig, readSession, createTelegramClient, scanChannels, downloadPdf, normalizeChannel } from '@kindred/source-telegram';
import { createUsenetProvider } from '@kindred/provider-usenet';
import { writeCookies, clearCookies, storyGraphSearch, storyGraphStatus, importStoryGraphFromBrowser, openStoryGraphSignIn } from './storygraph.js';
import { createDiskCache } from './diskCache.js';
import { createLocalStore } from './localStore.js';
import { COMIC_EXTENSIONS } from './comicFile.js';
import { createKindleConverter } from './kindleFormat.js';
import { uploadBookToKindle } from './kindleMtp.js';

const MAX_COVER_BYTES = 8 * 1024 * 1024;
const DAY = 24 * 60 * 60_000;
const JOB_TTL_MS = 24 * 60 * 60_000;

function readSettings(dataDir) {
  try { return JSON.parse(fs.readFileSync(path.join(dataDir, 'annas.json'), 'utf8')); }
  catch { return {}; }
}

function writeSettings(dataDir, settings) {
  const file = path.join(dataDir, 'annas.json');
  fs.writeFileSync(file, JSON.stringify(settings, null, 2), { mode: 0o600 });
  try { fs.chmodSync(file, 0o600); } catch { /* best effort */ }
}

export async function fetchImage(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(12_000) });
  if (!response.ok) throw new Error(`Cover returned ${response.status}`);
  const type = response.headers.get('content-type') || '';
  if (type && !/^image\//i.test(type)) throw new Error(`Cover is ${type}`);
  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.byteLength > MAX_COVER_BYTES) throw new Error('Cover is too large');
  return buffer;
}

function publicJob(job) {
  const { id, status, md5, title, source, error, itemId, createdAt } = job;
  return { id, status, md5, title, source, error, itemId, createdAt };
}

export function createStoreRouter(options = {}) {
  const dataDir = options.dataDir;
  const store = options.store;
  if (!dataDir || !store) throw new Error('dataDir and store are required');

  const local = options.local || createLocalStore(store, { dataDir, fetchImage });
  const publications = options.publications || createPublicationsProvider();
  const usenetJobs = new Map();
  let usenetProvider = null;
  let usenetKey = null;
  const lock = options.lock || (task => task());
  const upload = options.upload || uploadBookToKindle;
  const toKindle = options.toKindle || createKindleConverter(dataDir, { fetchImage });
  const comics = options.comics || { fill: async (_query, results) => results };
  const jobs = new Map();
  const onStoryGraph = options.onStoryGraph || (() => {});
  const onShelfChange = options.onShelfChange || (() => {});
  const searches = options.searches || createDiskCache(path.join(dataDir, 'cache', 'searches'));
  let provider = null;
  let providerKey = null;

  function settings() { return readSettings(dataDir); }

  function getProvider() {
    if (options.provider) return options.provider;
    const configured = process.env.KINDRED_ANNAS_KEY || settings().key || '';
    if (provider && configured === providerKey) return provider;
    providerKey = configured;
    provider = createAnnasProvider({ dataDir, key: configured });
    return provider;
  }

  function pruneJobs() {
    const cutoff = Date.now() - JOB_TTL_MS;
    for (const [id, job] of jobs.entries()) {
      if (Date.parse(job.createdAt) < cutoff) jobs.delete(id);
    }
  }

  const router = express.Router();
  router.use(express.json({ limit: '256kb' }));

  router.get('/status', async (_req, res) => {
    try {
      const status = await getProvider().status();
      const shelf = store.get(local.shelfId);
      return res.json({ ...status, keyConfigured: Boolean(process.env.KINDRED_ANNAS_KEY || settings().key), shelfItems: shelf?.items?.length || 0 });
    } catch (error) {
      return res.status(502).json({ error: error.message });
    }
  });

  router.put('/key', async (req, res) => {
    const key = String(req.body?.key || '').trim();
    if (!key) return res.status(400).json({ error: 'A secret key is required' });
    writeSettings(dataDir, { ...settings(), key });
    provider = null;
    providerKey = null;
    try {
      const instance = getProvider();
      await instance.login();
      return res.json({ ...(await instance.status()), keyConfigured: true });
    } catch (error) {
      return res.status(401).json({ error: error.message, keyConfigured: true });
    }
  });

  router.delete('/key', (_req, res) => {
    writeSettings(dataDir, { ...settings(), key: '' });
    provider = null;
    providerKey = null;
    return res.json({ keyConfigured: false });
  });

  router.get('/search', async (req, res) => {
    const query = String(req.query.q || '').trim();
    if (!query) return res.status(400).json({ error: 'q is required' });
    const page = Math.max(1, Number(req.query.page) || 1);
    const kind = ['books', 'comics'].includes(req.query.kind) ? req.query.kind : 'all';
    const key = `${query.toLowerCase().replace(/\s+/g, ' ')}:${page}:${kind}:4`; // raise the number when results change shape, so saved ones are asked again
    const kept = searches.get(key);
    const saved = kept && { ...kept.value, savedAt: new Date(kept.at).toISOString() };
    const fresh = req.query.fresh === '1';
    // The backup source knows fewer books, so its answer is not kept as long.
    const detailed = async found => ({ ...found, results: await comics.fill(query, found.results || []) });
    const lifetime = kept?.value.source === 'annas-archive' ? 7 * DAY : DAY;
    if (saved && !fresh && Date.now() - kept.at < lifetime) return res.json(await detailed(saved));
    try {
      const result = await getProvider().search(query, { page, fresh, kind });
      if (result.results?.length) searches.set(key, result);
      return res.json(await detailed(result));
    } catch (error) {
      // An old answer is better than none while the site is down.
      return saved ? res.json({ ...await detailed(saved), stale: true }) : res.status(502).json({ error: error.message });
    }
  });

  router.get('/media/:file', (req, res) => {
    const file = path.basename(String(req.params.file));
    for (const directory of [path.join(dataDir, 'covers'), path.join(dataDir, 'local-books')]) {
      const candidate = path.join(directory, file);
      if (fs.existsSync(candidate)) return res.sendFile(candidate);
    }
    return res.status(404).json({ error: 'Not found' });
  });

  router.post('/downloads', (req, res) => {
    const instance = getProvider();

    const md5 = String(req.body?.md5 || '').trim().toLowerCase();
    if (!/^[a-f0-9]{32}$/.test(md5)) return res.status(400).json({ error: 'A valid md5 is required' });

    pruneJobs();
    const id = `dl_${crypto.randomUUID()}`;
    const job = {
      id,
      status: 'queued',
      md5,
      title: String(req.body?.title || ''),
      source: req.body?.source || '',
      createdAt: new Date().toISOString(),
    };
    jobs.set(id, job);
    res.status(202).json({ download: publicJob(job) });

    setImmediate(async () => {
      job.status = 'downloading';
      try {
        const cached = instance.findCached(md5) || searches.values().flatMap(value => value.results || []).find(result => result.md5 === md5) || null;
        const downloaded = await instance.download(md5, cached);
        const result = await local.addBook({
          buffer: downloaded.buffer,
          md5: downloaded.md5,
          fileName: downloaded.filename,
          type: COMIC_EXTENSIONS.has(path.extname(downloaded.filename).toLowerCase()) ? 'comic' : 'book',
          sourceUrl: cached?.sourceUrl || '',
          searchResult: cached,
        });
        job.status = 'done';
        onShelfChange();
        job.itemId = result.item.id;
        job.duplicate = result.duplicate;
        job.title = result.item.title || job.title;
      } catch (error) {
        job.status = 'failed';
        job.error = error.message;
      }
    });
  });

  router.get('/downloads', (_req, res) => {
    pruneJobs();
    return res.json({ downloads: [...jobs.values()].map(publicJob).reverse() });
  });

  function deepbridKey() {
    if (process.env.DEEPBIRD_API_KEY) return process.env.DEEPBIRD_API_KEY;
    try { return JSON.parse(fs.readFileSync(path.join(dataDir, 'deepbrid.json'), 'utf8')).key || ''; }
    catch { return ''; }
  }

  function getUsenet() {
    const configured = deepbridKey();
    if (usenetProvider && configured === usenetKey) return usenetProvider;
    usenetKey = configured;
    usenetProvider = createUsenetProvider({ key: configured });
    return usenetProvider;
  }

  function writeDeepbridKey(key) {
    const file = path.join(dataDir, 'deepbrid.json');
    fs.writeFileSync(file, JSON.stringify({ key }, null, 2), { mode: 0o600 });
    try { fs.chmodSync(file, 0o600); } catch { /* best effort */ }
  }

  router.get('/storygraph/status', async (req, res) => {
    res.json(await storyGraphStatus({ check: req.query.check === '1' }));
  });

  router.put('/storygraph/cookies', (req, res) => {
    const cookies = String(req.body?.cookies || '').trim();
    if (!cookies) return res.status(400).json({ error: 'Paste the cookie header value' });
    writeCookies(cookies);
    onStoryGraph();
    return res.json({ configured: true, via: 'paste' });
  });

  router.delete('/storygraph/cookies', (_req, res) => {
    clearCookies();
    return res.json({ configured: false });
  });

  // The reader signs in in their own browser; Kindred then reads that browser's cookies.
  router.post('/storygraph/open-sign-in', async (_req, res) => {
    try { return res.json(await openStoryGraphSignIn()); }
    catch (error) { return res.status(500).json({ error: `Could not open a browser: ${error.message}` }); }
  });
  router.post('/storygraph/import', async (_req, res) => {
    try {
      const result = await importStoryGraphFromBrowser();
      if (result.saved) onStoryGraph();
      return res.json({ ...result, ...(result.saved ? await storyGraphStatus({ check: true }) : {}) });
    } catch (error) { return res.status(500).json({ error: error.message }); }
  });

  router.get('/storygraph/search', async (req, res) => {
    const q = String(req.query.q || '').trim();
    if (!q) return res.status(400).json({ error: 'q is required' });
    return res.json({ results: await storyGraphSearch(q) });
  });

  router.get('/usenet/status', (_req, res) => res.json({ configured: Boolean(deepbridKey()) }));

  router.put('/usenet/key', (req, res) => {
    const key = String(req.body?.key || '').trim();
    if (!key) return res.status(400).json({ error: 'A Deepbrid API key is required' });
    writeDeepbridKey(key);
    usenetProvider = null;
    usenetKey = null;
    return res.json({ configured: true });
  });

  router.delete('/usenet/key', (_req, res) => {
    try { fs.rmSync(path.join(dataDir, 'deepbrid.json'), { force: true }); } catch { /* none */ }
    usenetProvider = null;
    usenetKey = null;
    return res.json({ configured: false });
  });

  router.get('/usenet/search', async (req, res) => {
    const query = String(req.query.q || '').trim();
    if (!query) return res.status(400).json({ error: 'q is required' });
    try {
      const result = await getUsenet().search(query, { kind: req.query.kind === 'periodicals' ? 'periodicals' : 'books' });
      return res.json(result);
    } catch (error) {
      return res.status(502).json({ error: error.message });
    }
  });

  router.post('/usenet/downloads', (req, res) => {
    const provider = getUsenet();
    if (!usenetKey) return res.status(400).json({ error: 'Set a Deepbrid key first' });
    const nzbUrl = String(req.body?.nzbUrl || '');
    const name = String(req.body?.name || '');
    if (!/^https?:\/\//.test(nzbUrl)) return res.status(400).json({ error: 'A valid nzbUrl is required' });
    const id = `us_${crypto.randomUUID()}`;
    const job = { id, status: 'downloading', name, createdAt: new Date().toISOString() };
    usenetJobs.set(id, job);
    res.status(202).json({ download: job });

    setImmediate(async () => {
      try {
        const prepared = await provider.prepare(nzbUrl);
        job.title = prepared.files[0]?.filename || name;
        const file = await provider.download(prepared.files[0]);
        const result = await local.addBook({
          buffer: file.buffer,
          md5: file.md5,
          fileName: file.fileName,
          type: 'book',
          format: file.format,
          tags: ['usenet'],
        });
        job.status = 'done';
        onShelfChange();
        job.itemId = result.item.id;
        job.duplicate = result.duplicate;
      } catch (error) {
        job.status = 'failed';
        job.error = error.message;
      }
    });
  });

  router.get('/usenet/downloads', (_req, res) => res.json({ downloads: [...usenetJobs.values()].reverse() }));

  function telegramStatus() {
    const config = readConfig(dataDir);
    return { configured: Boolean(config.apiId && config.apiHash && readSession(dataDir)), channels: config.channels || [], terms: config.terms || [] };
  }

  async function withTelegram(task) {
    const config = readConfig(dataDir);
    const session = readSession(dataDir);
    if (!config.apiId || !config.apiHash || !session) {
      const error = new Error('Run telegram:login first');
      error.code = 'telegram-not-configured';
      throw error;
    }
    const client = createTelegramClient({ dataDir, apiId: config.apiId, apiHash: config.apiHash });
    await client.connect();
    try { return await task(client, config); }
    finally { await client.disconnect().catch(() => undefined); }
  }

  router.get('/telegram/status', (_req, res) => res.json(telegramStatus()));

  router.put('/telegram/channels', (req, res) => {
    const channels = [...new Set((req.body?.channels || []).map(normalizeChannel).filter(Boolean))];
    const config = readConfig(dataDir);
    writeConfig(dataDir, { ...config, channels });
    return res.json(telegramStatus());
  });

  router.post('/telegram/scan', async (req, res) => {
    try {
      const result = await withTelegram((client, config) =>
        scanChannels(client, config, { sinceDays: Number(req.body?.sinceDays) || 2 }));
      return res.json({
        found: result.found.map(({ message, ...rest }) => rest),
        errors: result.errors,
      });
    } catch (error) {
      return res.status(error.code === 'telegram-not-configured' ? 400 : 502).json({ error: error.message });
    }
  });

  router.post('/telegram/import', async (req, res) => {
    const channel = normalizeChannel(req.body?.channel);
    const messageId = Number(req.body?.messageId);
    if (!channel || !messageId) return res.status(400).json({ error: 'channel and messageId are required' });
    try {
      const result = await withTelegram(async client => {
        const messages = await client.getMessages(channel, { ids: [messageId] });
        const message = messages?.[0];
        if (!message) throw new Error('Message not found');
        const pdf = await downloadPdf(client, { message, name: req.body?.name });
        return local.addBook({
          buffer: pdf.buffer,
          md5: pdf.md5,
          fileName: pdf.fileName,
          type: 'periodical',
          format: 'PDF',
          tags: ['news', `telegram:${channel}`],
        });
      });
      return res.status(201).json({ item: result.item, duplicate: result.duplicate });
    } catch (error) {
      return res.status(502).json({ error: error.message });
    }
  });

  router.get('/publications', (_req, res) => {
    return res.json({ publications: publications.list(), print: publications.listPrint() });
  });

  router.post('/publications/print/:id/build', async (req, res) => {
    try {
      const edition = await publications.buildPrint(req.params.id, { date: req.body?.date, maxPages: req.body?.maxPages });
      const md5 = crypto.createHash('md5').update(edition.buffer).digest('hex');
      const result = await local.addBook({
        buffer: edition.buffer,
        md5,
        fileName: edition.fileName,
        type: 'periodical',
        format: 'PDF',
        title: edition.title,
        language: edition.language,
        publisher: edition.title.split(' — ')[0],
        tags: ['news', 'print edition'],
        cover: edition.cover,
      });
      return res.status(201).json({ item: result.item, duplicate: result.duplicate, edition: { title: edition.title, count: edition.count } });
    } catch (error) {
      return res.status(502).json({ error: error.message });
    }
  });

  router.post('/publications/:id/build', async (req, res) => {
    try {
      const edition = await publications.build(req.params.id, { limit: req.body?.limit });
      const md5 = crypto.createHash('md5').update(edition.buffer).digest('hex');
      const publication = publications.list().find(item => item.id === edition.publication);
      const result = await local.addBook({
        buffer: edition.buffer,
        md5,
        fileName: edition.fileName,
        type: 'periodical',
        language: publication?.language || 'pt-PT',
        publisher: publication?.name || '',
        tags: ['news', publication?.name].filter(Boolean),
      });
      return res.status(201).json({ item: result.item, duplicate: result.duplicate, edition: { title: edition.title, count: edition.count } });
    } catch (error) {
      return res.status(502).json({ error: error.message });
    }
  });

  router.delete('/items/:id', (req, res) => {
    const item = local.removeBook(req.params.id);
    if (!item) return res.status(404).json({ error: 'Local book not found' });
    return res.json({ removed: true, id: item.id });
  });

  router.post('/items/:id/send', async (req, res) => {
    const found = local.readBookFile(req.params.id);
    if (!found) return res.status(404).json({ error: 'Local book not found' });
    try {
      const file = await toKindle({ fileName: found.item.fileName, bytes: found.buffer, item: found.item });
      const result = await lock(() => upload({ filename: file.filename, bytes: new Uint8Array(file.bytes) }));
      const item = store.updateItem(local.shelfId, found.item.id, {
        sync: { status: 'sent', at: new Date().toISOString(), verified: Boolean(result.verified), filename: result.filename },
      });
      return res.json({ result, item });
    } catch (error) {
      return res.status(500).json({ error: error.message });
    }
  });

  return router;
}
