import { createMetadataService } from '@kindred/metadata-service';

// Bounded LRU: Map iteration order is insertion order, so re-inserting on a
// hit keeps recently used entries at the end and the oldest at the front.
const METADATA_CACHE_TTL_MS = 30 * 60_000;
const METADATA_CACHE_MAX = 500;
const metadataCache = new Map();

function cacheGet(key, now = Date.now()) {
  const cached = metadataCache.get(key);
  if (!cached) return undefined;
  metadataCache.delete(key);
  if (now - cached.at >= METADATA_CACHE_TTL_MS) return undefined;
  metadataCache.set(key, cached);
  return cached.value;
}

function cacheSet(key, value, now = Date.now()) {
  metadataCache.delete(key);
  metadataCache.set(key, { at: now, value });
  while (metadataCache.size > METADATA_CACHE_MAX) metadataCache.delete(metadataCache.keys().next().value);
}

export const __metadataCacheForTests = { get: cacheGet, set: cacheSet, size: () => metadataCache.size, clear: () => metadataCache.clear(), max: METADATA_CACHE_MAX };

// Map package provider ids to the human labels the UI already displays.
const PROVIDER_LABELS = {
  openLibrary: 'Open Library',
  googleBooks: 'Google Books',
  crossref: 'Crossref',
  libraryOfCongress: 'Library of Congress',
  isbnDb: 'ISBNdb',
};

function label(providerId) {
  return PROVIDER_LABELS[providerId] || providerId;
}

let serviceInstance = null;
function getService() {
  // The default registry wires OpenLibrary, Google Books, Crossref and Library
  // of Congress; ISBNdb joins only when ISBNDB_API_KEY is set.
  if (!serviceInstance) serviceInstance = createMetadataService();
  return serviceInstance;
}

export function plainText(value = '') {
  return String(value)
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+\n/g, '\n')
    .replace(/\n\s+/g, '\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

export function cleanLookupTitle(value = '') {
  const original = String(value)
    .replace(/\.[a-z0-9]{2,5}$/i, '')
    .replace(/_[0-9a-f]{8}-[0-9a-f-]{27,}$/i, '')
    .replace(/_B[0-9A-Z]{9}$/i, '')
    .replace(/\[[0-9.]+\]/g, ' ')
    .replace(/\([^)]*book\s*\d+[^)]*\)/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const chunks = original.split(/\s+-\s+/).map(x => x.trim()).filter(Boolean);
  const normalized = value => value.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const unique = [];
  for (const chunk of chunks) {
    const key = normalized(chunk);
    if (!key || unique.some(existing => normalized(existing) === key)) continue;
    unique.push(chunk);
  }
  if (unique.length > 1 && /^star wars\b/i.test(unique[0]) && unique.at(-1).length > 4) return unique.at(-1);
  return unique.join(' - ') || original;
}

export function itemLookup(itemOrQuery) {
  if (typeof itemOrQuery === 'string') return { title: cleanLookupTitle(itemOrQuery), author: '', isbn: '' };
  return {
    title: cleanLookupTitle(itemOrQuery?.title || ''),
    author: String(itemOrQuery?.authors?.[0] || '').trim(),
    isbn: String(itemOrQuery?.isbn || '').replace(/[^0-9X]/gi, ''),
  };
}

function normalizeMetadataText(value = '') {
  return String(value).toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, ' ').trim();
}

function metadataScore(item, match) {
  const wantedTitle = normalizeMetadataText(cleanLookupTitle(item.title));
  const foundTitle = normalizeMetadataText(match.title);
  if (!wantedTitle || !foundTitle) return 0;
  let score = wantedTitle === foundTitle ? 75 : 0;
  if (!score && (wantedTitle.includes(foundTitle) || foundTitle.includes(wantedTitle))) score = 52;
  const wantedWords = new Set(wantedTitle.split(' ').filter(word => word.length > 2));
  const foundWords = new Set(foundTitle.split(' ').filter(word => word.length > 2));
  const overlap = [...wantedWords].filter(word => foundWords.has(word)).length;
  score += Math.min(30, overlap * 5);
  const wantedAuthors = normalizeMetadataText((item.authors || []).join(' '));
  const foundAuthors = normalizeMetadataText((match.authors || []).join(' '));
  if (wantedAuthors && foundAuthors) {
    if (wantedAuthors === foundAuthors) score += 30;
    else if (wantedAuthors.includes(foundAuthors) || foundAuthors.includes(wantedAuthors)) score += 18;
  }
  if (item.isbn && match.isbn && item.isbn.replace(/\D/g, '') === match.isbn.replace(/\D/g, '')) score += 120;
  if (match.coverUrl) score += 3;
  return score;
}

function dedupeMetadata(items) {
  const map = new Map();
  for (const item of items) {
    const key = item.isbn?.replace(/\D/g, '') || `${normalizeMetadataText(item.title)}:${normalizeMetadataText((item.authors || [])[0])}`;
    const previous = map.get(key);
    if (!previous || (!previous.coverUrl && item.coverUrl) || (!previous.description && item.description)) map.set(key, item);
  }
  return [...map.values()];
}

// Adapt a metadata-service candidate to the flat shape the v1 UI/store consume.
function toV1Match(candidate) {
  const metadata = candidate.metadata || {};
  return {
    source: label(candidate.providerId),
    sourceId: candidate.id || '',
    title: metadata.title || '',
    subtitle: metadata.subtitle || '',
    authors: metadata.authors || [],
    publisher: metadata.publisher || '',
    description: metadata.description || '',
    isbn: metadata.isbn || '',
    language: metadata.language || '',
    tags: metadata.tags || [],
    coverUrl: metadata.cover?.url || '',
  };
}

export async function searchMetadataForItem(item) {
  const lookup = itemLookup(item);
  if (!lookup.title && !lookup.isbn) return { items: [], errors: [], providers: [] };

  const cacheKey = JSON.stringify(lookup);
  const cached = cacheGet(cacheKey);
  if (cached) return cached;

  const search = await getService().search({
    title: lookup.title,
    authors: item?.authors,
    isbn: lookup.isbn,
    language: item?.language,
  });

  const errors = (search.errors || []).map(error => `${label(error.providerId)}: ${error.message || 'lookup failed'}`);
  const found = (search.candidates || []).map(toV1Match);
  const ranked = dedupeMetadata(found)
    .map(match => ({ ...match, score: metadataScore(item, match) }))
    .filter(match => match.score >= 25)
    .sort((a, b) => b.score - a.score);

  const value = {
    items: ranked,
    errors,
    providers: (search.providers || []).map(provider => label(provider.providerId)),
    query: lookup,
  };
  cacheSet(cacheKey, value);
  return value;
}

export async function enrichLibraryItem(item) {
  if (item.type !== 'book') return item;
  const result = await searchMetadataForItem(item);
  const candidates = result.items.filter(match => match.score >= 55).slice(0, 8);
  if (!candidates.length) return item;

  const has = key => {
    const value = item[key];
    return Array.isArray(value) ? value.length > 0 : value !== '' && value != null && value !== 0;
  };
  const first = key => candidates.find(candidate => {
    const value = candidate[key];
    return Array.isArray(value) ? value.length : Boolean(value);
  });
  const next = { ...item, metadataSource: { ...(item.metadataSource || {}) } };
  for (const key of ['authors', 'isbn', 'publisher', 'language', 'description', 'coverUrl']) {
    if (has(key)) continue;
    const candidate = first(key);
    if (!candidate) continue;
    next[key] = candidate[key];
    next.metadataSource[key] = candidate.source;
  }
  if (!has('tags')) {
    const tags = [...new Set(candidates.flatMap(candidate => candidate.tags || []).map(tag => String(tag).trim()).filter(Boolean))].slice(0, 30);
    if (tags.length) {
      next.tags = tags;
      next.metadataSource.tags = candidates.find(candidate => candidate.tags?.length)?.source || 'metadata providers';
    }
  }
  next.metadataMatch = {
    sources: [...new Set(candidates.map(candidate => candidate.source))],
    bestScore: candidates[0].score,
  };
  return next;
}
