import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import express from 'express';
import { createCoverHandler, downloadCover, isPublicAddress } from '../src/coverCache.js';
import { createDiskCache } from '../src/diskCache.js';
import { createSettings } from '../src/settings.js';
import { createStoreRouter } from '../src/storeApi.js';

function folder(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kindred-cache-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
async function serve(t, app) {
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => server.close());
  return `http://127.0.0.1:${server.address().port}`;
}
const DAY = 24 * 60 * 60_000;
const age = (dir, days) => { for (const name of fs.readdirSync(dir)) fs.utimesSync(path.join(dir, name), new Date(), new Date(Date.now() - days * DAY)); };

test('the disk cache survives a restart, a damaged file and a full folder', t => {
  const dir = path.join(folder(t), 'things');
  createDiskCache(dir).set('a', { n: 1 });
  assert.deepEqual(createDiskCache(dir).get('a').value, { n: 1 });
  fs.writeFileSync(path.join(dir, fs.readdirSync(dir)[0]), '{oops');
  assert.equal(createDiskCache(dir).get('a'), null);
  age(dir, 1);
  const small = createDiskCache(dir, { maxBytes: 100 });
  small.write('big', Buffer.alloc(90)); // the first write prunes
  small.write('old', Buffer.alloc(90));
  createDiskCache(dir, { maxBytes: 100 }).write('new', Buffer.alloc(70));
  assert.ok(small.size() <= 100);
  small.clear();
  assert.equal(small.size(), 0);
});

test('covers are downloaded once, must be pictures, and never come from this network', async t => {
  let downloads = 0;
  let release;
  const slow = new Promise(resolve => { release = resolve; });
  const jpeg = Buffer.concat([Buffer.from('ffd8ffe0', 'hex'), Buffer.alloc(400)]);
  const app = express().get('/covers', createCoverHandler(createDiskCache(folder(t)), async url => { downloads += 1; if (url.includes('slow')) await slow; return url.includes('page') ? Buffer.from(`<html>${'x'.repeat(400)}`) : jpeg; }));
  const base = await serve(t, app);
  const get = url => fetch(`${base}/covers?url=${encodeURIComponent(url)}`);
  // Answers at once the first time, and has it the next.
  assert.deepEqual((await Promise.all([get('https://slow.test/a.jpg'), get('https://slow.test/a.jpg')])).map(answer => answer.status), [404, 404]);
  assert.equal(downloads, 1);
  release();
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal((await get('https://slow.test/a.jpg')).headers.get('content-type'), 'image/jpeg');
  assert.equal(downloads, 1);
  await get('https://x.test/page');
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal((await get('https://x.test/page')).status, 404);
  assert.equal((await get('nonsense')).status, 400);

  for (const address of ['127.0.0.1', '10.1.2.3', '192.168.1.1', '172.20.0.1', '169.254.169.254', '0.0.0.0', '::1', '::ffff:127.0.0.1', 'fe80::1', 'fd00::1', '2002:7f00:1::']) assert.equal(isPublicAddress(address), false, address);
  for (const address of ['1.1.1.1', '2606:4700::1111']) assert.equal(isPublicAddress(address), true, address);
  let reached = false;
  const inside = http.createServer((_req, res) => { reached = true; res.end('x'); }).listen(0);
  t.after(() => inside.close());
  const { port } = inside.address();
  for (const host of ['127.0.0.1', 'localhost', '[::1]', '2130706433']) await assert.rejects(downloadCover(`http://${host}:${port}/`), /Not a public address/);
  await assert.rejects(downloadCover('file:///etc/hosts'));
  assert.equal(reached, false);
});

test('Store searches are kept, refreshed on request, and stand in when the site is down', async t => {
  const dataDir = folder(t);
  let asked = 0;
  let down = false;
  let given;
  const results = [{ md5: 'a'.repeat(32), title: 'Dune', coverUrl: 'c' }];
  const provider = {
    search: async () => { asked += 1; if (down) throw new Error('down'); return { source: 'annas-archive', results }; },
    findCached: () => null,
    download: async (md5, result) => { given = result; return { buffer: Buffer.from('x'), md5, filename: 'a.epub' }; },
  };
  const store = { get: () => ({ items: [] }) };
  const local = { shelfId: 's', addBook: async () => ({ item: { id: 'x', title: 'Dune' } }) };
  const base = await serve(t, express().use(createStoreRouter({ dataDir, store, provider, local })));
  const search = async (extra = '') => (await fetch(`${base}/search?q=Dune${extra}`)).json();
  assert.equal((await search()).savedAt, undefined);
  assert.ok((await search()).savedAt);
  assert.equal(asked, 1);
  assert.equal((await search('&fresh=1')).savedAt, undefined);
  assert.equal(asked, 2);

  age(path.join(dataDir, 'cache', 'searches'), 30);
  down = true;
  assert.equal((await search()).stale, true);
  assert.equal((await fetch(`${base}/search?q=other`)).status, 502);

  // The provider has forgotten the result, as after a restart; its cover is still known.
  await fetch(`${base}/downloads`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ md5: 'a'.repeat(32) }) });
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(given.coverUrl, 'c');
});

test('a source that answered is not asked again, one that failed is', async t => {
  const settings = createSettings(folder(t), { env: {}, createService: options => ({ search: async () => options }) });
  const { remember } = await settings.metadata.search();
  let asked = 0;
  const ask = async () => { asked += 1; return [{ title: 'Dune' }]; };
  await assert.rejects(remember('wikidata', { title: 'Dune' }, async () => { throw new Error('429'); }));
  await remember('wikidata', { title: 'Dune' }, ask);
  assert.deepEqual(await remember('wikidata', { title: 'Dune' }, ask), [{ title: 'Dune' }]);
  assert.equal(asked, 1);
  await remember('appleBooks', { title: 'Dune' }, ask);
  assert.equal(asked, 2);
  assert.ok(settings.cacheBytes() > 0);
  settings.clearCaches();
  assert.equal(settings.cacheBytes(), 0);
});
