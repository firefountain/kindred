import fs from 'node:fs';
import path from 'node:path';
import { createStoryGraphProvider, toMetadataCandidate } from '@kindred/provider-storygraph';

let dataDir = null;

export function configureStoryGraph(dir) {
  dataDir = dir;
}

function file() {
  return path.join(dataDir || '', 'storygraph.json');
}

export function readCookies() {
  try { return JSON.parse(fs.readFileSync(file(), 'utf8')).cookies || ''; }
  catch { return ''; }
}

export function writeCookies(cookies) {
  if (!dataDir) throw new Error('StoryGraph is not configured');
  fs.writeFileSync(file(), JSON.stringify({ cookies }, null, 2), { mode: 0o600 });
  try { fs.chmodSync(file(), 0o600); } catch { /* best effort */ }
}

export function clearCookies() {
  try { fs.rmSync(file(), { force: true }); } catch { /* none */ }
}

export async function storyGraphSearch(query) {
  const cookies = readCookies();
  if (!cookies) return [];
  const provider = createStoryGraphProvider({ cookies });
  try { return await provider.search(query); } catch { return []; }
}

/** Books for a set of moods, with covers read from their pages. */
export async function storyGraphSimilar(moods = []) {
  const cookies = readCookies();
  if (!cookies || !moods.length) return [];
  const provider = createStoryGraphProvider({ cookies });
  try {
    const hits = (await provider.search(moods.slice(0, 3).join(' '))).slice(0, 4);
    const books = await Promise.all(hits.map(hit => provider.book(hit.id).then(book => ({ ...book, id: hit.id })).catch(() => null)));
    return books.filter(Boolean);
  } catch { return []; }
}

/**
 * Look up one book's public page and shape it like the other metadata
 * providers. Returns [] when cookies are missing, on a challenge, or on a miss.
 */
export async function storyGraphCandidates(item) {
  const cookies = readCookies();
  if (!cookies) return [];
  const title = String(item?.title || '').trim();
  const author = String(item?.authors?.[0] || '').trim();
  const query = [title, author].filter(Boolean).join(' ');
  if (!query) return [];
  const provider = createStoryGraphProvider({ cookies });
  try {
    const found = await provider.lookup(query);
    const candidate = toMetadataCandidate(found);
    return candidate ? [candidate] : [];
  } catch {
    return [];
  }
}
