import { isAudioEdition, normalizeIsbn, normalizeMetadata, toIsbn13 } from '@kindred/metadata-core';
import { defineMetadataPlugin } from '@kindred/plugin-core';

export { createLibraryRecommender, createRecommender } from './recommend.js';

const DEFAULT_BASE_URL = 'https://openlibrary.org';
const DEFAULT_COVERS_URL = 'https://covers.openlibrary.org';

const SEARCH_FIELDS = [
  'key',
  'title',
  'subtitle',
  'author_name',
  'author_key',
  'first_publish_year',
  'publisher',
  'language',
  'isbn',
  'subject',
  'cover_i',
  'edition_key',
].join(',');

// A work lists the publishers and languages of every edition ever printed, so
// a value from it is only usable when there is no choice to make.
function only(value) {
  const values = cleanArray(value);
  return values.length === 1 ? values[0] : '';
}

function cleanArray(value) {
  return [...new Set(
    (Array.isArray(value) ? value : value ? [value] : [])
      .map(item => String(item).trim())
      .filter(Boolean),
  )];
}

// Open Library reports MARC 21 language codes (ISO 639-2/B); Kindred uses
// ISO 639-1 where one exists.
const MARC_LANGUAGES = {
  eng: 'en', fre: 'fr', fra: 'fr', ger: 'de', deu: 'de', spa: 'es', por: 'pt',
  ita: 'it', jpn: 'ja', chi: 'zh', zho: 'zh', rus: 'ru', dut: 'nl', nld: 'nl',
  swe: 'sv', nor: 'no', nob: 'nb', nno: 'nn', dan: 'da', fin: 'fi', ice: 'is',
  isl: 'is', pol: 'pl', cze: 'cs', ces: 'cs', slo: 'sk', slk: 'sk', hun: 'hu',
  rum: 'ro', ron: 'ro', gre: 'el', ell: 'el', tur: 'tr', ara: 'ar', heb: 'he',
  per: 'fa', fas: 'fa', hin: 'hi', kor: 'ko', vie: 'vi', tha: 'th', ind: 'id',
  may: 'ms', msa: 'ms', ukr: 'uk', bul: 'bg', hrv: 'hr', srp: 'sr', slv: 'sl',
  cat: 'ca', glg: 'gl', baq: 'eu', eus: 'eu', wel: 'cy', cym: 'cy', gle: 'ga',
  lat: 'la', est: 'et', lav: 'lv', lit: 'lt', afr: 'af', ben: 'bn', urd: 'ur',
  tam: 'ta', esp: 'eo', epo: 'eo',
};

export function mapMarcLanguage(value) {
  const code = String(value ?? '').trim().toLowerCase();
  return MARC_LANGUAGES[code] || code;
}

// Prefer the ISBN that was searched for (in whichever form Open Library lists
// it); otherwise the first valid ISBN-13, then the first valid ISBN-10.
export function pickIsbn(values, queriedIsbn = '') {
  const valid = cleanArray(values).map(normalizeIsbn).filter(Boolean);
  const queried = normalizeIsbn(queriedIsbn);
  if (queried) {
    const wanted = toIsbn13(queried);
    const match = valid.find(value => value === queried)
      || valid.find(value => toIsbn13(value) === wanted);
    if (match) return match;
  }
  return valid.find(value => value.length === 13)
    || valid.find(value => value.length === 10)
    || '';
}

const editionIsbns = edition => [...(edition.isbn_13 || []), ...(edition.isbn_10 || [])];
const editionLanguage = edition => mapMarcLanguage(String(edition.languages?.[0]?.key || '').replace('/languages/', ''));
const plainTitle = value => String(value || '').toLowerCase().replace(/^(the|a|an) /, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

function sharesAuthor(document, authors) {
  const words = names => new Set(names.join(' ').toLowerCase().match(/\p{L}{3,}/gu) || []);
  const wanted = words(authors);
  const found = words(cleanArray(document.author_name));
  return !wanted.size || !found.size || [...wanted].some(word => found.has(word));
}

/**
 * The one edition whose details describe the reader's book: the edition with
 * the queried ISBN, unless that is an audiobook, then the best-described text
 * edition in the same language.
 */
export function pickEdition(editions = [], query = {}, workTitle = '') {
  const wanted = toIsbn13(query.isbn);
  const isAudio = edition => isAudioEdition({ format: edition.physical_format, publisher: (edition.publishers || []).join(' ') });
  const exact = wanted ? editions.find(edition => editionIsbns(edition).some(isbn => toIsbn13(isbn) === wanted)) : null;
  if (exact && !isAudio(exact)) return exact;

  const titles = [plainTitle(query.title), plainTitle(workTitle)].filter(Boolean);
  const sameTitle = edition => titles.includes(plainTitle(edition.title));
  const readable = editions.filter(edition => !isAudio(edition)
    && !/large (print|type)/i.test(`${edition.physical_format} ${(edition.publishers || []).join(' ')}`));
  const common = new Map();
  for (const edition of readable.filter(sameTitle)) {
    const code = editionLanguage(edition);
    if (code) common.set(code, (common.get(code) || 0) + 1);
  }
  const language = (exact && editionLanguage(exact))
    || mapMarcLanguage(String(query.language || '').split(/[-_]/)[0])
    || [...common].sort((a, b) => b[1] - a[1])[0]?.[0] || '';

  const score = edition => (editionLanguage(edition) && editionLanguage(edition) === language ? 4 : 0)
    + (sameTitle(edition) ? 4 : 0)
    + (edition.isbn_13?.length ? 2 : 0)
    + (edition.publishers?.length ? 2 : 0)
    + (edition.covers?.[0] > 0 ? 1 : 0)
    + (/e-?book|electronic/i.test(edition.physical_format || '') ? 1 : 0);
  return readable
    .filter(edition => !language || !editionLanguage(edition) || editionLanguage(edition) === language)
    .sort((a, b) => score(b) - score(a))[0] || null;
}

// Open Library descriptions are Markdown with source links and "see also" lists.
export function cleanDescription(value) {
  const text = String(typeof value === 'object' ? value?.value ?? '' : value ?? '')
    .split(/\r?\n\s*-{4,}/)[0]
    .replace(/\(?\[(source|[^\]]*)\]\s*(?:\[\d+\]|\([^)]*\))\)?/gi, (match, label) => (/^source$/i.test(label) ? '' : label))
    .replace(/^\s*\[\d+\]:.*$/gm, '')
    .replace(/\*+|_{2,}/g, '')
    .trim();
  return text.length < 40 ? '' : text;
}

function normalizeKey(value) {
  const key = String(value || '').trim();
  if (!key) return '';
  return key.startsWith('/') ? key : `/works/${key}`;
}

function coverFromId(coverId, coversUrl) {
  if (!(coverId > 0)) return null;

  return {
    url: `${coversUrl}/b/id/${coverId}-L.jpg?default=false`,
    sourceUrl: `${coversUrl}/b/id/${coverId}.json`,
    coverId,
    size: 'large',
  };
}

export function mapOpenLibraryDocument(document, options = {}) {
  const coversUrl = options.coversUrl || DEFAULT_COVERS_URL;
  const isbn = cleanArray(document.isbn);
  const { edition = null, description = '' } = options;
  const chosenIsbn = pickIsbn(edition ? editionIsbns(edition) : isbn, options.queryIsbn);
  const workKey = normalizeKey(document.key);
  const editionKeys = edition?.key ? [edition.key.replace('/books/', '')] : cleanArray(document.edition_key);

  const metadata = normalizeMetadata({
    title: document.title,
    subtitle: document.subtitle,
    authors: cleanArray(document.author_name),
    publisher: edition ? edition.publishers?.[0] : only(document.publisher),
    language: edition ? editionLanguage(edition) : mapMarcLanguage(only(document.language)),
    description: cleanDescription(description),
    isbn: chosenIsbn,
    tags: cleanArray(document.subject),
    identifiers: {
      openLibraryWork: workKey.replace('/works/', ''),
      openLibraryEdition: editionKeys[0] || '',
      ...(chosenIsbn ? { isbn: chosenIsbn } : {}),
    },
    cover: coverFromId(edition?.covers?.[0], coversUrl) || coverFromId(document.cover_i, coversUrl),
  });

  return {
    id: workKey || editionKeys[0] || metadata.isbn || metadata.title,
    providerId: 'openLibrary',
    confidence: calculateConfidence(document),
    sameWorkIsbn: options.queryIsbn && (options.sameWork || isbn.some(value => toIsbn13(value) === toIsbn13(options.queryIsbn))) ? options.queryIsbn : '',
    metadata,
    evidence: {
      title: workKey ? [`Open Library work ${workKey}`] : [],
      isbn: isbn.length ? [`Open Library returned ${isbn.length} ISBN value(s)`] : [],
      cover: document.cover_i ? [`Open Library cover ${document.cover_i}`] : [],
    },
    raw: document,
  };
}

export function calculateConfidence(document) {
  let score = 0.45;

  if (document.key) score += 0.1;
  if (document.title) score += 0.1;
  if (cleanArray(document.author_name).length) score += 0.1;
  if (cleanArray(document.isbn).length) score += 0.15;
  if (document.cover_i) score += 0.05;
  if (cleanArray(document.publisher).length) score += 0.025;
  if (cleanArray(document.language).length) score += 0.025;

  return Math.min(1, Number(score.toFixed(3)));
}

export function buildOpenLibrarySearchUrl(query = {}, options = {}) {
  const baseUrl = options.baseUrl || DEFAULT_BASE_URL;
  const limit = Math.max(1, Math.min(Number(options.limit) || 10, 50));
  const url = new URL('/search.json', baseUrl);

  const isbn = String(query.isbn || '').replace(/[^0-9X]/gi, '');
  const title = String(query.title || '').trim();
  const authors = cleanArray(query.authors || query.author);
  const author = authors[0] || '';

  if (isbn) {
    url.searchParams.set('isbn', isbn);
  } else {
    if (title) url.searchParams.set('title', title);
    if (author) url.searchParams.set('author', author);

    if (!title && !author && query.q) {
      url.searchParams.set('q', String(query.q).trim());
    }
  }

  url.searchParams.set('fields', SEARCH_FIELDS);
  url.searchParams.set('limit', String(limit));

  if (query.language) {
    url.searchParams.set('lang', String(query.language).slice(0, 2).toLowerCase());
  }

  return url;
}

function createHeaders(options) {
  const application = String(options.application || 'Kindred').trim();
  const contact = String(options.contact || '').trim();
  const identity = contact
    ? `${application} (${contact})`
    : application;

  return {
    Accept: 'application/json',
    'User-Agent': identity,
    ...(contact ? { email: contact } : {}),
  };
}

export function createOpenLibraryPlugin(options = {}) {
  const transport = options.fetch || globalThis.fetch;

  if (typeof transport !== 'function') {
    throw new TypeError('Open Library provider requires fetch().');
  }

  // Details are a bonus: if either request fails the search result still stands.
  async function loadDetails(document, query, signal) {
    const workKey = normalizeKey(document.key);
    if (!workKey.startsWith('/works/')) return {};
    const get = async path => {
      try {
        const response = await transport(new URL(path, options.baseUrl || DEFAULT_BASE_URL), { headers: createHeaders(options), signal });
        return response.ok ? await response.json() : {};
      } catch { return {}; }
    };
    // ponytail: first 200 editions only; page through if a classic picks badly.
    const [work, editions] = await Promise.all([get(`${workKey}.json`), get(`${workKey}/editions.json?limit=200`)]);
    return { description: work.description, edition: pickEdition(editions.entries, query, document.title) };
  }

  async function search(query, context = {}) {
    const controller = new AbortController();
    const timeoutMs = Number(context.timeoutMs || options.timeoutMs) || 8000;
    const timeout = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const find = async terms => {
        const response = await transport(buildOpenLibrarySearchUrl(terms, options), {
          headers: createHeaders(options),
          signal: controller.signal,
        });
        if (!response.ok) {
          throw new Error(`Open Library request failed with status ${response.status}.`);
        }
        return (await response.json()).docs || [];
      };

      let docs = await find(query);
      let sameWork = false;
      const authors = cleanArray(query?.authors || query?.author);
      // An ISBN can be unknown, or filed under the wrong book. Then the title and
      // author decide, and only an exact match of both will do.
      if (query?.isbn && query.title && authors.length && !docs.some(document => sharesAuthor(document, authors))) {
        docs = (await find({ ...query, isbn: '' }))
          .filter(document => plainTitle(document.title) === plainTitle(query.title) && sharesAuthor(document, authors));
        sameWork = true;
      }
      // Only the book being looked for is worth two more requests.
      const best = docs.find(document => plainTitle(document.title) === plainTitle(query?.title)) || docs[0];
      const details = best ? await loadDetails(best, query, controller.signal) : {};

      return docs
        .map(document => mapOpenLibraryDocument(document, {
          ...options, queryIsbn: query?.isbn, sameWork, ...(document === best ? details : {}),
        }))
        .filter(result => result.metadata.title);
    } catch (error) {
      if (error.name === 'AbortError') {
        throw new Error(`Open Library request timed out after ${timeoutMs}ms.`);
      }
      throw error;
    } finally {
      clearTimeout(timeout);
    }
  }

  async function enrich(book, context = {}) {
    const metadata = book.metadata || book;
    const results = await search({
      title: metadata.title,
      authors: metadata.authors,
      isbn: metadata.isbn,
      language: metadata.language,
    }, {
      ...context,
      timeoutMs: context.timeoutMs || options.timeoutMs,
    });

    return results[0] || null;
  }

  return defineMetadataPlugin({
    id: 'openLibrary',
    priority: Number(options.priority) || 700,
    search,
    enrich,
  });
}
