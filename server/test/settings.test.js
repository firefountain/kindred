import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import express from 'express';
import { createSettings, createSettingsRouter } from '../src/settings.js';

async function start(t, env = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kindred-settings-'));
  const built = [];
  const createService = options => {
    built.push(options);
    return { search: async () => ({ providers: [{ providerId: 'openLibrary', resultCount: 2, error: null }, { providerId: 'wikidata', resultCount: 0, error: { message: 'status 429' } }] }) };
  };
  const settings = createSettings(dataDir, { env, createService });
  const server = express().use(express.json()).use('/', createSettingsRouter(settings)).listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => { server.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });
  const call = async (method, url, body) => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}${url}`, { method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
    return { status: response.status, body: await response.json() };
  };
  return { settings, built, call };
}
const source = (reply, id) => reply.body.sources.find(entry => entry.id === id);

test('keys are stored privately, never sent back, and switch their source on', async t => {
  const { settings, built, call } = await start(t);
  assert.equal(source(await call('GET', '/'), 'googleBooks').enabled, false);

  const saved = await call('PATCH', '/', { keys: { googleBooks: 'secret-key-123' } });
  assert.equal(source(saved, 'googleBooks').enabled, true);
  assert.equal(JSON.stringify(saved.body).includes('secret-key-123'), false);
  if (process.platform !== 'win32') assert.equal(fs.statSync(settings.file).mode & 0o777, 0o600);

  await settings.metadata.search({});
  assert.equal(built.at(-1).googleBooks.apiKey, 'secret-key-123');
  assert.equal(built.at(-1).off.includes('googleBooks'), false);

  assert.equal(source(await call('PATCH', '/', { keys: { googleBooks: '' } }), 'googleBooks').hasKey, false);
});

test('switching a source off takes effect at the next lookup and clears remembered answers', async t => {
  const { settings, built, call } = await start(t);
  let cleared = 0;
  settings.metadata.onChange(() => { cleared += 1; });
  await settings.metadata.search({});
  assert.equal(built[0].off.includes('wikidata'), false);
  await call('PATCH', '/', { sources: { wikidata: false } });
  await settings.metadata.search({});
  assert.equal(built[1].off.includes('wikidata'), true);
  assert.equal(cleared, 1);
});

test('an environment key wins and is reported as such', async t => {
  const { built, settings, call } = await start(t, { GOOGLE_BOOKS_API_KEY: 'from-env' });
  await call('PATCH', '/', { keys: { googleBooks: 'saved' } });
  assert.equal(source(await call('GET', '/'), 'googleBooks').keyFromEnv, true);
  await settings.metadata.search({});
  assert.equal(built.at(-1).googleBooks.apiKey, 'from-env');
});

test('refuses unknown settings and leaves a damaged file alone', async t => {
  const { settings, call } = await start(t);
  for (const body of [{ sources: { nope: true } }, { sources: { wikidata: 'yes' } }, { keys: { wikidata: 'x' } }, { keys: { googleBooks: 'has space' } }, { keys: [] }]) {
    assert.equal((await call('PATCH', '/', body)).status, 400);
  }
  fs.writeFileSync(settings.file, '{broken');
  assert.equal((await call('PATCH', '/', { sources: { wikidata: false } })).status, 500);
  assert.equal(fs.readFileSync(settings.file, 'utf8'), '{broken');
});

test('check reports each source', async t => {
  const { call } = await start(t);
  assert.deepEqual((await call('POST', '/check')).body.results, [
    { id: 'openLibrary', ok: true, found: 2, error: '' }, { id: 'wikidata', ok: false, found: 0, error: 'status 429' },
  ]);
});

test('choosing a folder: cancel changes nothing, a choice is kept alongside the keys', async t => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kindred-settings-'));
  const settings = createSettings(dataDir, { env: {} });
  settings.update({ keys: { googleBooks: 'kept' } });
  const picks = ['', dataDir];
  const local = { booksDir: settings.booksDir, moveBooks: (folder, remember) => { remember(folder); return { moved: 0, missing: 0 }; } };
  const server = express().use(express.json()).use('/', createSettingsRouter(settings, { local, pickFolder: async () => picks.shift() })).listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => { server.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });
  const send = (method, url, body) => fetch(`http://127.0.0.1:${server.address().port}${url}`, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

  assert.equal((await (await send('POST', '/books-folder', {})).json()).cancelled, true);
  assert.equal(settings.booksDir(), '');
  assert.equal((await send('POST', '/books-folder', { path: 'relative' })).status, 400);
  await send('POST', '/books-folder', {});
  assert.equal(settings.booksDir(), dataDir);
  // Only the folder route, which moves the books, may change it.
  await send('PATCH', '/', { booksDir: '/elsewhere', sources: { wikidata: false } });
  assert.equal(settings.booksDir(), dataDir);
  assert.equal(settings.sources().find(source => source.id === 'googleBooks').hasKey, true);
});

test('hidden suggestions are kept, can come back, and leave the rest alone', async t => {
  const { settings, call } = await start(t);
  await call('PATCH', '/', { keys: { googleBooks: 'kept' } });
  const dune = { title: 'Dune', authors: ['Frank Herbert'] };
  await call('POST', '/hidden', { ...dune, hidden: true });
  await call('POST', '/hidden', { ...dune, hidden: true });
  const reply = await call('POST', '/hidden', { title: 'It', authors: ['Stephen King'], hidden: true });
  assert.deepEqual(reply.body.hidden.map(book => book.title), ['Dune', 'It']);
  assert.equal(source(reply, 'googleBooks').hasKey, true);
  await call('POST', '/hidden', { ...dune, hidden: false });
  assert.deepEqual(settings.hidden().map(book => book.title), ['It']);
  for (const body of [{}, { title: '', authors: [], hidden: true }, { title: 'X', authors: 'Y', hidden: true }, { title: 'X', authors: [] }]) assert.equal((await call('POST', '/hidden', body)).status, 400);
});
