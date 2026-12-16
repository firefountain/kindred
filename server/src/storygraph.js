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
