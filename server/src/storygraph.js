import fs from 'node:fs';
import path from 'node:path';
import { createStoryGraphProvider, toMetadataCandidate } from '@kindred/provider-storygraph';
import { createDiskCache } from './diskCache.js';
import { browserUserAgent, findSignIns, openInBrowser, readCookieHeader } from './browserCookies.js';

let dataDir = null;
let similarCache = null;
const SIMILAR_TTL = 7 * 24 * 60 * 60 * 1000;

export function configureStoryGraph(dir) {
  dataDir = dir;
  similarCache = dir ? createDiskCache(path.join(dir, 'cache', 'storygraph'), { maxBytes: 5 * 1024 * 1024 }) : null;
}

function file() {
  return path.join(dataDir || '', 'storygraph.json');
}

/** { cookies, userAgent, via, savedAt }; empty strings when nothing is saved. */
export function readSession() {
  try {
    const saved = JSON.parse(fs.readFileSync(file(), 'utf8'));
    return { cookies: saved.cookies || '', userAgent: saved.userAgent || '', via: saved.via || 'paste', savedAt: saved.savedAt || null };
  } catch { return { cookies: '', userAgent: '', via: '', savedAt: null }; }
}

export const readCookies = () => readSession().cookies;

export function writeCookies(cookies, { userAgent = '', via = 'paste' } = {}) {
  if (!dataDir) throw new Error('StoryGraph is not configured');
  fs.writeFileSync(file(), JSON.stringify({ cookies, userAgent, via, savedAt: new Date().toISOString() }, null, 2), { mode: 0o600 });
  try { fs.chmodSync(file(), 0o600); } catch { /* best effort */ }
}

export function clearCookies() {
  try { fs.rmSync(file(), { force: true }); } catch { /* none */ }
}

/** A provider using the saved sign-in, or null without one. */
export function storyGraphProvider() {
  const { cookies, userAgent } = readSession();
  return cookies ? createStoryGraphProvider({ cookies, userAgent }) : null;
}

/** What Settings shows: saved or not, and with `check`, whether they still work. */
export async function storyGraphStatus({ check = false } = {}) {
  const { cookies, via, savedAt } = readSession();
  if (!cookies) return { configured: false };
  if (!check) return { configured: true, via, savedAt };
  return { configured: true, via, savedAt, ...await storyGraphProvider().check() };
}

/** Checks cookies the way the saved ones would be used. */
export function checkStoryGraphCookies(cookies, userAgent) {
  return createStoryGraphProvider({ cookies, userAgent }).check();
}

export async function storyGraphSearch(query) {
  const sg = storyGraphProvider();
  if (!sg) return [];
  try { return await sg.search(query); } catch { return []; }
}

/** StoryGraph's own "similar books" for one book, kept for a week. */
export async function storyGraphSimilar(id) {
  const sg = storyGraphProvider();
  if (!sg || !id) return [];
  const key = `similar:${id}`;
  const cached = similarCache?.get(key);
  if (cached && Date.now() - cached.at < SIMILAR_TTL) return cached.value;
  try {
    const books = await sg.similar(id);
    if (books.length) similarCache?.set(key, books);
    return books;
  } catch {
    return cached?.value || [];
  }
}

/**
 * Look up one book's page and shape it like the other metadata providers.
 * Returns [] when cookies are missing, on a challenge, or on a miss.
 */
export async function storyGraphCandidates(item) {
  const sg = storyGraphProvider();
  if (!sg) return [];
  const title = String(item?.title || '').trim();
  const author = String(item?.authors?.[0] || '').trim();
  const query = [title, author].filter(Boolean).join(' ');
  if (!query) return [];
  try {
    const candidate = toMetadataCandidate(await sg.lookup(query, title));
    return candidate ? [candidate] : [];
  } catch {
    return [];
  }
}

const SIGN_IN = 'https://app.thestorygraph.com/users/sign_in';
const BROWSER_APPS = ['Google Chrome', 'Brave Browser', 'Microsoft Edge', 'Arc', 'Firefox', 'Chromium'];

/**
 * Takes the StoryGraph sign-in from the reader's own browser: the most recently
 * used profile that has a StoryGraph session and passes Cloudflare signed in.
 */
export async function importStoryGraphFromBrowser(deps = {}) {
  const find = deps.findSignIns || findSignIns;
  const read = deps.readCookieHeader || readCookieHeader;
  const userAgentFor = deps.browserUserAgent || browserUserAgent;
  const check = deps.check || checkStoryGraphCookies;
  const signIns = await find('thestorygraph.com', '_storygraph_session');
  if (!signIns.length) return { found: false };
  let problem = '';
  for (const store of signIns) {
    const name = `${store.browser}${store.profile && store.profile !== 'Default' ? ` (${store.profile})` : ''}`;
    const cookies = await read(store, 'thestorygraph.com');
    const userAgent = await userAgentFor(store);
    const result = await check(cookies, userAgent);
    if (result.ok && result.signedIn) {
      writeCookies(cookies, { userAgent, via: name });
      return { found: true, saved: true, browser: name };
    }
    problem ||= result.ok ? `${name} is signed out of StoryGraph.` : `StoryGraph turned away ${name}'s cookies.`;
  }
  return { found: true, saved: false, error: `${problem} Sign in there, then try again.` };
}

/** Opens StoryGraph's sign-in page in a browser Kindred can read afterwards. */
export async function openStoryGraphSignIn(deps = {}) {
  const exists = deps.exists || fs.existsSync;
  const open = deps.open || openInBrowser;
  const app = process.platform === 'darwin' ? BROWSER_APPS.find(name => exists(`/Applications/${name}.app`)) || '' : '';
  await open(SIGN_IN, app);
  return { opened: app || 'your browser' };
}

/**
 * The StoryGraph book that best fits a Store search, in short: for showing
 * moods, pace and rating beside the results. Kept for a week per search.
 */
export async function storyGraphPeek(query) {
  const sg = storyGraphProvider();
  const q = String(query || '').trim();
  if (!sg || !q) return null;
  const key = `peek3:${q.toLowerCase()}`;
  const cached = similarCache?.get(key);
  if (cached && Date.now() - cached.at < SIMILAR_TTL) return cached.value;
  try {
    const [hit] = await sg.search(q);
    if (!hit) { similarCache?.set(key, null); return null; }
    const book = await sg.book(hit.id);
    const moods = Object.entries(book.insights?.moods || {}).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([mood, percent]) => ({ mood, percent }));
    const pace = book.insights?.pace ? Object.entries(book.insights.pace).sort((a, b) => b[1] - a[1])[0][0] : book.pace;
    const value = {
      id: book.id, url: book.url, title: book.title, authors: book.authors, coverUrl: book.coverUrl,
      rating: book.rating, reviews: book.insights?.reviews || null, pages: book.pages, series: book.series, seriesIndex: book.seriesIndex,
      tags: (book.tags || []).filter(tag => !/^(non-?)?fiction$/i.test(tag)), moods, pace,
      warnings: (book.insights?.warnings?.graphic || []).slice(0, 5).map(warning => warning.name),
      lot: (book.insights?.warnings?.graphic || []).map(warning => warning.name),
      some: (book.insights?.warnings?.moderate || []).map(warning => warning.name).filter(name => !(book.insights?.warnings?.graphic || []).some(warning => warning.name === name)),
    };
    similarCache?.set(key, value);
    return value;
  } catch { return cached?.value || null; }
}

/** Kindred's own StoryGraph choices, kept apart from the sign-in. */
const prefsFile = () => path.join(dataDir || '', 'storygraph-prefs.json');
const PREF_DEFAULTS = { autoSendUpNext: true, cardOnSend: true };
export function readStoryGraphPrefs() {
  try { return { ...PREF_DEFAULTS, ...JSON.parse(fs.readFileSync(prefsFile(), 'utf8')) }; }
  catch { return { ...PREF_DEFAULTS }; }
}
export function writeStoryGraphPrefs(patch = {}) {
  const next = { ...readStoryGraphPrefs(), ...Object.fromEntries(Object.entries(patch).filter(([key]) => key in PREF_DEFAULTS)) };
  fs.writeFileSync(prefsFile(), JSON.stringify(next, null, 2));
  return next;
}
