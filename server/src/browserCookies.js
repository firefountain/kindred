import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

/**
 * Reads one site's cookies from the reader's own browser, so signing in to
 * StoryGraph happens in a normal browser window and Kindred only borrows the
 * result. Chromium browsers (Chrome, Brave, Edge, Arc, Chromium) encrypt
 * cookies with a key kept in the macOS Keychain, so macOS asks once before
 * Kindred may read it. Firefox keeps them unencrypted. Safari's store needs
 * Full Disk Access, so it is left out.
 */

const run = promisify(execFile);
const home = os.homedir();

// [name, profile folder, Keychain service, Keychain account, app bundle]
const MAC_CHROMIUM = [
  ['Chrome', 'Google/Chrome', 'Chrome Safe Storage', 'Chrome', 'Google Chrome'],
  ['Brave', 'BraveSoftware/Brave-Browser', 'Brave Safe Storage', 'Brave', 'Brave Browser'],
  ['Edge', 'Microsoft Edge', 'Microsoft Edge Safe Storage', 'Microsoft Edge', 'Microsoft Edge'],
  ['Arc', 'Arc/User Data', 'Arc Safe Storage', 'Arc', 'Arc'],
  ['Chromium', 'Chromium', 'Chromium Safe Storage', 'Chromium', 'Chromium'],
];
const LINUX_CHROMIUM = [
  ['Chrome', '.config/google-chrome'],
  ['Brave', '.config/BraveSoftware/Brave-Browser'],
  ['Edge', '.config/microsoft-edge'],
  ['Chromium', '.config/chromium'],
];

/** Every cookie store on this computer that Kindred knows how to read. */
export function cookieStores(platform = process.platform, root = home) {
  const stores = [];
  const profiles = folder => {
    try {
      return fs.readdirSync(folder)
        .filter(name => name === 'Default' || /^Profile \d+$/.test(name))
        .map(name => ({ profile: name, file: path.join(folder, name, 'Cookies') }))
        .filter(entry => fs.existsSync(entry.file));
    } catch { return []; }
  };
  if (platform === 'darwin') {
    for (const [browser, folder, service, account, app] of MAC_CHROMIUM) {
      for (const entry of profiles(path.join(root, 'Library', 'Application Support', folder))) {
        stores.push({ kind: 'chromium', browser, app, service, account, ...entry });
      }
    }
  } else if (platform === 'linux') {
    for (const [browser, folder] of LINUX_CHROMIUM) {
      for (const entry of profiles(path.join(root, folder))) stores.push({ kind: 'chromium', browser, ...entry });
    }
  }
  const firefox = platform === 'darwin' ? path.join(root, 'Library', 'Application Support', 'Firefox', 'Profiles')
    : platform === 'linux' ? path.join(root, '.mozilla', 'firefox') : null;
  if (firefox) {
    try {
      for (const name of fs.readdirSync(firefox)) {
        const file = path.join(firefox, name, 'cookies.sqlite');
        if (fs.existsSync(file)) stores.push({ kind: 'firefox', browser: 'Firefox', app: 'Firefox', profile: name.replace(/^[^.]+\./, ''), file });
      }
    } catch { /* no Firefox */ }
  }
  return stores;
}

/** Browsers hold their cookie file open, so read a copy. */
async function query(file, sql, params) {
  const { DatabaseSync } = await import('node:sqlite');
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'kindred-cookies-'));
  try {
    const copy = path.join(folder, 'cookies.db');
    fs.copyFileSync(file, copy);
    for (const suffix of ['-wal', '-shm']) if (fs.existsSync(file + suffix)) fs.copyFileSync(file + suffix, copy + suffix);
    const db = new DatabaseSync(copy, { readOnly: true });
    try {
      const rows = db.prepare(sql).all(...params);
      let version = 0;
      try { version = Number(db.prepare("select value from meta where key = 'version'").get()?.value) || 0; } catch { /* Firefox */ }
      return { rows, version };
    } finally { db.close(); }
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
}

/**
 * Chromium's "v10" cookies: AES-128-CBC with a key derived from a password
 * (the Keychain secret on macOS, "peanuts" on Linux without a keyring).
 * From cookie database version 24 the plain text starts with a 32-byte hash
 * of the host, which is dropped.
 */
export function decryptChromium(value, password, { iterations = 1003, version = 0 } = {}) {
  const bytes = Buffer.from(value);
  const prefix = bytes.subarray(0, 3).toString();
  if (prefix !== 'v10' && prefix !== 'v11') return bytes.toString('utf8');
  const key = crypto.pbkdf2Sync(password, 'saltysalt', iterations, 16, 'sha1');
  const decipher = crypto.createDecipheriv('aes-128-cbc', key, Buffer.alloc(16, ' '));
  let plain = Buffer.concat([decipher.update(bytes.subarray(3)), decipher.final()]);
  if (version >= 24) plain = plain.subarray(32);
  return plain.toString('utf8');
}

async function chromiumPassword(store, platform) {
  if (platform === 'linux') return { password: 'peanuts', iterations: 1 };
  try {
    const { stdout } = await run('security', ['find-generic-password', '-w', '-s', store.service, '-a', store.account], { timeout: 60_000 });
    return { password: stdout.trim(), iterations: 1003 };
  } catch {
    throw new Error(`macOS did not let Kindred read ${store.browser}'s cookie key. Choose Allow (or Always Allow) when it asks.`);
  }
}

/** A user agent like the browser's own, so Cloudflare sees the same browser. */
export async function browserUserAgent(store, platform = process.platform) {
  if (platform !== 'darwin' || !store.app) return '';
  try {
    const plist = path.join('/Applications', `${store.app}.app`, 'Contents', 'Info.plist');
    const { stdout } = await run('plutil', ['-extract', 'CFBundleShortVersionString', 'raw', plist]);
    const major = Number(stdout.trim().split('.')[0]);
    if (!major) return '';
    if (store.kind === 'firefox') return `Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:${major}.0) Gecko/20100101 Firefox/${major}.0`;
    // Brave and Arc report their Chromium version, not their own; Chrome's is near enough there.
    if (store.browser !== 'Chrome' && store.browser !== 'Edge') return '';
    return `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36${store.browser === 'Edge' ? ` Edg/${major}.0.0.0` : ''}`;
  } catch { return ''; }
}

const sameSite = domain => `%${domain}`;

/**
 * Finds the browser profiles that hold a cookie named `required` for `domain`,
 * most recently used first, without decrypting anything.
 */
export async function findSignIns(domain, required, stores = cookieStores()) {
  const found = [];
  for (const store of stores) {
    try {
      const { rows } = store.kind === 'firefox'
        ? await query(store.file, 'select name, lastAccessed as used from moz_cookies where host like ?', [sameSite(domain)])
        : await query(store.file, 'select name, last_access_utc as used from cookies where host_key like ?', [sameSite(domain)]);
      const hit = rows.find(row => row.name === required);
      if (hit) found.push({ ...store, used: Number(hit.used) || 0 });
    } catch { /* locked or unreadable: skip */ }
  }
  // Firefox counts microseconds since 1970, Chromium since 1601.
  const since1970 = store => (store.kind === 'firefox' ? store.used : store.used - 11_644_473_600_000_000);
  return found.sort((left, right) => since1970(right) - since1970(left));
}

/** "name=value; name=value" for `domain` from one store. */
export async function readCookieHeader(store, domain, platform = process.platform) {
  if (store.kind === 'firefox') {
    const { rows } = await query(store.file, 'select name, value from moz_cookies where host like ?', [sameSite(domain)]);
    return rows.map(row => `${row.name}=${row.value}`).join('; ');
  }
  const { rows, version } = await query(store.file, 'select name, value, encrypted_value from cookies where host_key like ?', [sameSite(domain)]);
  const secret = await chromiumPassword(store, platform);
  return rows.map(row => {
    const value = row.value || (row.encrypted_value?.length ? decryptChromium(row.encrypted_value, secret.password, { iterations: secret.iterations, version }) : '');
    return `${row.name}=${value}`;
  }).join('; ');
}

/** Opens a page in the reader's browser, the way clicking a link would. */
export function openInBrowser(url, app = '', platform = process.platform) {
  if (platform === 'darwin') return run('open', app ? ['-a', app, url] : [url]);
  if (platform === 'win32') return run('cmd', ['/c', 'start', '', url]);
  return run('xdg-open', [url]);
}
