import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { configureStoryGraph, readCookies, readSession, writeCookies, clearCookies, importStoryGraphFromBrowser } from '../src/storygraph.js';
import { cookieStores, decryptChromium, findSignIns, readCookieHeader } from '../src/browserCookies.js';

test('stores and clears StoryGraph cookies', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sg-'));
  configureStoryGraph(dir);
  assert.equal(readCookies(), '');
  writeCookies('cf_clearance=a; session=b');
  assert.equal(readCookies(), 'cf_clearance=a; session=b');
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'storygraph.json'), 'utf8')).cookies, 'cf_clearance=a; session=b');
  clearCookies();
  assert.equal(readCookies(), '');
});

test('keeps the user agent and how the cookies were saved', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sg-'));
  configureStoryGraph(dir);
  writeCookies('a=1', { userAgent: 'Real Chrome', via: 'browser' });
  const session = readSession();
  assert.equal(session.cookies, 'a=1');
  assert.equal(session.userAgent, 'Real Chrome');
  assert.equal(session.via, 'browser');
  assert.ok(session.savedAt);
});

// Encrypts the way Chromium does on Linux without a keyring ("peanuts", one round).
function chromiumValue(plain, host, version) {
  const key = crypto.pbkdf2Sync('peanuts', 'saltysalt', 1, 16, 'sha1');
  const cipher = crypto.createCipheriv('aes-128-cbc', key, Buffer.alloc(16, ' '));
  const body = version >= 24 ? Buffer.concat([crypto.createHash('sha256').update(host).digest(), Buffer.from(plain)]) : Buffer.from(plain);
  return Buffer.concat([Buffer.from('v10'), cipher.update(body), cipher.final()]);
}

function fakeChrome(root, profile, cookies, version = 24) {
  const folder = path.join(root, '.config', 'google-chrome', profile);
  fs.mkdirSync(folder, { recursive: true });
  const db = new DatabaseSync(path.join(folder, 'Cookies'));
  db.exec('create table meta (key text, value text); create table cookies (host_key text, name text, value text, encrypted_value blob, last_access_utc integer)');
  db.prepare('insert into meta values (?, ?)').run('version', String(version));
  for (const [host, name, value, used = 1] of cookies) {
    db.prepare('insert into cookies values (?, ?, ?, ?, ?)').run(host, name, '', chromiumValue(value, host, version), used);
  }
  db.close();
}

test('decrypts Chromium cookie values, old and new layouts', () => {
  for (const version of [18, 24]) {
    const value = chromiumValue('secret-value', 'app.thestorygraph.com', version);
    assert.equal(decryptChromium(value, 'peanuts', { iterations: 1, version }), 'secret-value');
  }
});

test('finds the browser profile signed in to StoryGraph and reads its cookies', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sg-home-'));
  fakeChrome(root, 'Default', [['.example.com', 'other', 'x']]);
  fakeChrome(root, 'Profile 2', [
    ['.app.thestorygraph.com', 'cf_clearance', 'abc', 5],
    ['app.thestorygraph.com', '_storygraph_session', 'def', 5],
    ['.example.com', 'other', 'x'],
  ]);
  const stores = cookieStores('linux', root);
  assert.equal(stores.length, 2);
  const found = await findSignIns('thestorygraph.com', '_storygraph_session', stores);
  assert.deepEqual(found.map(store => store.profile), ['Profile 2']);
  assert.equal(await readCookieHeader(found[0], 'thestorygraph.com', 'linux'), 'cf_clearance=abc; _storygraph_session=def');
});

test('saves the first browser sign-in StoryGraph accepts', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sg-'));
  configureStoryGraph(dir);
  const result = await importStoryGraphFromBrowser({
    findSignIns: async () => [{ browser: 'Chrome', profile: 'Profile 2', id: 'old' }, { browser: 'Brave', profile: 'Default', id: 'new' }],
    readCookieHeader: async store => `s=${store.id}`,
    browserUserAgent: async () => 'Real Chrome',
    check: async cookies => ({ ok: true, signedIn: cookies === 's=new' }),
  });
  assert.deepEqual(result, { found: true, saved: true, browser: 'Brave' });
  assert.equal(readSession().cookies, 's=new');
  assert.equal(readSession().via, 'Brave');
  assert.deepEqual(await importStoryGraphFromBrowser({ findSignIns: async () => [] }), { found: false });
});
