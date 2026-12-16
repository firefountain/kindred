import { cleanLookupTitle, createMetadataService, plainText, toIsbn13 } from '@kindred/metadata-service';

// Bounded LRU: Map iteration order is insertion order, so re-inserting on a
// hit keeps recently used entries at the end and the oldest at the front.
const METADATA_CACHE_TTL_MS = 30 * 60_000;
const METADATA_CACHE_MAX = 500;
import { storyGraphCandidates } from './storygraph.js';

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
  appleBooks: 'Apple Books',
  wikidata: 'Wikidata',
};

function label(providerId) {
  return PROVIDER_LABELS[providerId] || providerId;
}

let serviceInstance = null;
// The app swaps in the service built from its settings; on its own this module
// falls back to every default source. Remembered answers go with the old service.
export function useMetadataService(service) {
  serviceInstance = service;
  metadataCache.clear();
  service.onChange?.(() => metadataCache.clear());
}
function getService() {
  if (!serviceInstance) serviceInstance = createMetadataService();
  return serviceInstance;
}

export { cleanLookupTitle, plainText };

export function itemLookup(itemOrQuery) {
  if (typeof itemOrQuery === 'string') return { title: cleanLookupTitle(itemOrQuery), author: '', isbn: '' };
  return {
    title: cleanLookupTitle(itemOrQuery?.title || '', itemOrQuery?.authors || []),
    author: String(itemOrQuery?.authors?.[0] || '').trim(),
    isbn: String(itemOrQuery?.isbn || '').replace(/[^0-9X]/gi, ''),
  };
}

function normalizeMetadataText(value = '') {
  return String(value).toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, ' ').trim();
}

function metadataScore(item, match) {
  const wantedTitle = normalizeMetadataText(itemLookup(item).title);
  const foundTitle = normalizeMetadataText(match.title);
  if (!wantedTitle || !foundTitle) return 0;
  let score = wantedTitle === foundTitle ? 75 : 0;
  if (!score && (wantedTitle.includes(foundTitle) || foundTitle.includes(wantedTitle))) score = 52;
  const wantedWords = new Set(wantedTitle.split(' ').filter(word => word.length > 2));
  const foundWords = new Set(foundTitle.split(' ').filter(word => word.length > 2));
  const overlap = [...wantedWords].filter(word => foundWords.has(word)).length;
  score += Math.min(30, overlap * 5);
  // Sorted, so "Haldeman, Joe" and "Joe Haldeman" are the same person.
  const names = authors => normalizeMetadataText((authors || []).join(' ')).split(' ').sort().join(' ');
  const wantedAuthors = names(item.authors);
  const foundAuthors = names(match.authors);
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
    const key = item.isbn?.replace(/\D/g, '') || `${item.source}:${normalizeMetadataText(item.title)}:${normalizeMetadataText((item.authors || [])[0])}`;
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
    series: metadata.series || '',
    seriesIndex: metadata.seriesIndex ?? null,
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
  const storygraph = await storyGraphCandidates(item).catch(() => []);
  const found = [...(search.candidates || []).map(toV1Match), ...storygraph];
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
  if (!['book', 'comic'].includes(item.type)) return item;
  const result = await searchMetadataForItem(item);
  const candidates = result.items.filter(match => match.score >= 55).slice(0, 8);
  if (!candidates.length) return item;

  const has = key => {
    const value = item[key];
    return Array.isArray(value) ? value.length > 0 : value !== '' && value != null && value !== 0;
  };
  const filled = key => candidate => (Array.isArray(candidate[key]) ? candidate[key].length : Boolean(candidate[key]));
  // Apple's blurbs and genres are the publisher's own; other sources are the fallback.
  const first = key => (['description', 'tags'].includes(key) && candidates.find(candidate => candidate.source === 'Apple Books' && filled(key)(candidate)))
    || candidates.find(filled(key));
  const next = { ...item, metadataSource: { ...(item.metadataSource || {}) } };
  // Publisher, language and ISBN describe one edition, so they all come from one
  // record: the edition the book already names, or the best match.
  const isbn = toIsbn13(item.isbn);
  const edition = isbn
    ? candidates.find(candidate => toIsbn13(candidate.isbn) === isbn)
    : candidates.find(candidate => candidate.isbn) || candidates[0];
  for (const key of ['authors', 'isbn', 'publisher', 'language', 'description', 'coverUrl', 'tags']) {
    if (has(key)) continue;
    const candidate = ['isbn', 'publisher', 'language'].includes(key) ? (edition?.[key] ? edition : null) : first(key);
    if (!candidate) continue;
    next[key] = candidate[key];
    next.metadataSource[key] = candidate.source;
  }
  // A series and its number only make sense together.
  const series = !has('series') && first('series');
  if (series) {
    next.series = series.series;
    next.seriesIndex = series.seriesIndex;
    next.metadataSource.series = next.metadataSource.seriesIndex = series.source;
  }
  const insight = candidates.find(candidate => candidate.storygraph);
  if (insight) {
    next.storygraph = insight.storygraph;
    next.storygraphId = insight.storygraphId || '';
    next.storygraphUrl = insight.storygraphUrl || '';
    next.metadataSource.storygraph = insight.source;
  }
  next.metadataMatch = {
    sources: [...new Set(candidates.map(candidate => candidate.source))],
    bestScore: candidates[0].score,
  };
  return next;
}
