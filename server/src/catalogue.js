import fs from 'node:fs';
import path from 'node:path';
import { standardAbout } from '@kindred/tags';

/**
 * Kindred's own catalogue: Hardcover's most-read books, with their tags, what
 * is in them and their descriptions, kept on this computer, and a meaning index
 * over them from a small local model (bge-small-en-v1.5). A search in plain
 * words finds books by what they are about, not by the words they share, with
 * no daily limit and nothing sent anywhere.
 *
 * It fills in the background, one page of 25 books at a time and gently, so
 * searches keep their share of Hardcover's rate limit.
 */

const MODEL = 'Xenova/bge-small-en-v1.5';
// Changes when what is indexed changes, so the index is rebuilt from the books kept.
const INDEX = `${MODEL}#3`;
const DIMS = 384;
const QUERY = 'Represent this sentence for searching relevant passages: ';
const KEEP_DESCRIPTION = 1500;

/**
 * The text a book is known by in the index: genres, tags and description. Not the
 * title: "Little Women" is not about women who cannot give birth.
 */
export const indexText = book => [
  subjectsOf(book).join(', '),
  book.description,
].filter(Boolean).join('. ').slice(0, 1600);

/**
 * What a book is about, in standard names: its genres, and those of its tags that
 * name a subject. Reader labels such as "Character driven" or "Unloveable
 * Characters" say how readers felt, not what it is about, and would crowd it out.
 */
export function subjectsOf(book) {
  const names = [...(book.genres || []), ...(book.tags || [])]
    .flatMap(raw => standardAbout(raw).filter(found => typeof found === 'string'));
  return [...new Set(names)].slice(0, 12);
}

// Words a search says that tell nothing apart.
const STOP = new Set(('a an the of and or but in on at to for from by with without about into over under than then that this these those ' +
  'is are was were be been being it its as so not no nor can could would should will just only also very more most much many some any ' +
  'book books novel novels story stories read reading where who whom which what when while there their them they she he her his ' +
  'want like something anything one ones kind sort type set theme themes featuring involving lot lots longer anymore ever never ' +
  'i me my find show give please good great new old').split(' '));
/** The words of a search worth looking for, as stems: "births" and "birth" are the same word. */
export const searchWords = text => [...new Set(String(text || '').toLowerCase().match(/[a-z][a-z'-]+/g) || [])]
  .filter(word => word.length > 2 && !STOP.has(word))
  .map(word => word.replace(/'s$/, '').replace(/(ies|es|s|ing|ed)$/, '').slice(0, 7))
  .filter(stem => stem.length > 2);

/** The `count` best matches for a query vector, by cosine (vectors are normalised). */
export function nearest(vectors, size, query, count) {
  const best = [];
  for (let row = 0; row < size; row += 1) {
    let score = 0;
    const offset = row * DIMS;
    for (let index = 0; index < DIMS; index += 1) score += vectors[offset + index] * query[index];
    if (best.length < count) { best.push([row, score]); if (best.length === count) best.sort((a, b) => a[1] - b[1]); }
    else if (score > best[0][1]) {
      best[0] = [row, score];
      best.sort((a, b) => a[1] - b[1]);
    }
  }
  return best.sort((a, b) => b[1] - a[1]);
}

const slim = book => ({
  id: book.id, slug: book.slug, url: book.url, title: book.title, authors: book.authors, year: book.year, pages: book.pages,
  rating: book.rating, ratingsCount: book.ratingsCount, readers: book.readers, moods: book.moods, warnings: book.warnings,
  genres: book.genres, tags: book.tags, isbns: (book.isbns || []).slice(0, 8), coverUrl: book.coverUrl, series: book.series,
  description: String(book.description || '').slice(0, KEEP_DESCRIPTION),
});

export function createCatalogue({
  dir, hardcover, target = 40_000, perPage = 25, gapMs = 1500, log = () => {}, now = Date.now,
  pause = ms => new Promise(resolve => setTimeout(resolve, ms)),
  makeEmbedder = async cacheDir => {
    const { pipeline, env } = await import('@huggingface/transformers');
    env.cacheDir = cacheDir;
    const run = await pipeline('feature-extraction', MODEL, { dtype: 'q8' });
    return async texts => (await run(texts, { pooling: 'cls', normalize: true })).tolist();
  },
}) {
  const folder = path.join(dir, 'catalogue');
  const files = { books: path.join(folder, 'books.jsonl'), vectors: path.join(folder, 'vectors.bin'), meta: path.join(folder, 'meta.json') };
  const state = { running: false, phase: 'idle', books: 0, indexed: 0, target, error: '', at: null };
  let books = [];
  let ids = new Set();
  let lower = []; // each book's index text, lowercased, for the word score
  let vectors = new Float32Array(0);
  let indexed = 0;
  let meta = { page: 0, model: INDEX, done: false };
  let embedder = null;
  let stopping = false;

  function load() {
    fs.mkdirSync(folder, { recursive: true });
    try { meta = { ...meta, ...JSON.parse(fs.readFileSync(files.meta, 'utf8')) }; } catch { /* new catalogue */ }
    try {
      // A stop part-way through a write leaves at most one broken line, at the end.
      books = [];
      for (const line of fs.readFileSync(files.books, 'utf8').split('\n').filter(Boolean)) {
        try { books.push(JSON.parse(line)); } catch { break; }
      }
      fs.writeFileSync(files.books, books.map(book => JSON.stringify(book)).join('\n') + (books.length ? '\n' : ''));
    } catch { books = []; }
    ids = new Set(books.map(book => book.id));
    lower = books.map(book => indexText(book).toLowerCase());
    try {
      const raw = fs.readFileSync(files.vectors);
      indexed = Math.min(books.length, Math.floor(raw.length / (DIMS * 4)));
      // Rows past the last whole one, or past the books kept, would shift every row added after them.
      if (raw.length !== indexed * DIMS * 4) fs.truncateSync(files.vectors, indexed * DIMS * 4);
      vectors = new Float32Array(Math.max(books.length, 1024) * DIMS);
      vectors.set(new Float32Array(raw.buffer, raw.byteOffset, indexed * DIMS));
    } catch { indexed = 0; vectors = new Float32Array(Math.max(books.length, 1024) * DIMS); }
    // A different model's vectors mean nothing to this one.
    if (meta.model !== INDEX) { indexed = 0; meta.model = INDEX; fs.rmSync(files.vectors, { force: true }); fs.writeFileSync(files.meta, JSON.stringify(meta)); }
    Object.assign(state, { books: books.length, indexed });
  }
  load();

  const saveMeta = () => fs.writeFileSync(files.meta, JSON.stringify(meta));
  function grow(size) {
    if (vectors.length >= size * DIMS) return;
    const next = new Float32Array(Math.max(size, vectors.length / DIMS * 2) * DIMS);
    next.set(vectors);
    vectors = next;
  }
  async function embedder_() {
    embedder ||= await makeEmbedder(path.join(dir, 'models'));
    return embedder;
  }

  /** Turns the books not yet in the index into vectors, 32 at a time. */
  async function indexRest() {
    if (indexed >= books.length) return;
    const embed = await embedder_();
    grow(books.length);
    while (indexed < books.length && !stopping) {
      const batch = books.slice(indexed, indexed + 32);
      const rows = await embed(batch.map(indexText));
      rows.forEach((row, index) => vectors.set(row, (indexed + index) * DIMS));
      fs.appendFileSync(files.vectors, Buffer.from(new Float32Array(rows.flat()).buffer));
      indexed += batch.length;
      state.indexed = indexed;
      // Let requests in between batches.
      await new Promise(resolve => setImmediate(resolve));
    }
  }

  /** Fills the catalogue up to `target` books, most-read first, and indexes them as it goes. */
  async function build() {
    if (state.running) return status();
    const hc = hardcover();
    if (!hc) return status();
    Object.assign(state, { running: true, error: '', phase: 'filling' });
    stopping = false;
    try {
      while (!meta.done && books.length < target && !stopping) {
        let answer;
        try {
          answer = await hc.discover({}, { page: meta.page + 1, perPage });
        } catch (error) {
          if (error.code !== 'busy') throw error;
          // Hardcover asked to slow down: a minute's rest, then on.
          await pause(60_000);
          continue;
        }
        const fresh = answer.books.filter(book => !ids.has(book.id)).map(slim);
        if (fresh.length) fs.appendFileSync(files.books, fresh.map(book => JSON.stringify(book)).join('\n') + '\n');
        for (const book of fresh) { books.push(book); ids.add(book.id); lower.push(indexText(book).toLowerCase()); }
        meta.page += 1;
        if (answer.books.length < perPage) meta.done = true;
        saveMeta();
        state.books = books.length;
        state.phase = 'indexing';
        await indexRest();
        state.phase = 'filling';
        await pause(gapMs);
      }
      state.phase = 'indexing';
      await indexRest();
      state.phase = books.length >= target || meta.done ? 'ready' : 'paused';
      meta.at = now();
      saveMeta();
    } catch (error) {
      state.error = error.message;
      state.phase = 'paused';
      log(`Catalogue: ${error.message}`);
    } finally {
      state.running = false;
      state.at = now();
    }
    return status();
  }

  /**
   * Books closest to a sentence: [{ book, similarity, match }]. Meaning and words
   * are blended by rank: the model finds books that say it differently, the words
   * catch an exact idea the model blurs ("give birth"), rare words counting most.
   * `match` is 1 for the best book and falls from there.
   */
  async function search(text, { count = 150 } = {}) {
    if (!indexed || !String(text || '').trim()) return [];
    const embed = await embedder_();
    const [query] = await embed([QUERY + String(text).trim()]);
    const byMeaning = nearest(vectors, indexed, query, Math.min(Math.max(count, 300), indexed));
    const stems = searchWords(text);
    const rare = stems.map(stem => {
      let seen = 0;
      for (let row = 0; row < indexed; row += 1) if (lower[row].includes(stem)) seen += 1;
      return { stem, weight: seen ? Math.log(1 + indexed / seen) : 0 };
    }).filter(({ weight }) => weight > 0);
    const byWords = [];
    if (rare.length) {
      for (let row = 0; row < indexed; row += 1) {
        let score = 0;
        for (const { stem, weight } of rare) if (lower[row].includes(stem)) score += weight;
        if (score) byWords.push([row, score]);
      }
      byWords.sort((a, b) => b[1] - a[1]);
    }
    const fused = new Map();
    const similarity = new Map(byMeaning.map(([row, value]) => [row, value]));
    byMeaning.forEach(([row], rank) => fused.set(row, 1 / (60 + rank)));
    byWords.slice(0, 300).forEach(([row], rank) => fused.set(row, (fused.get(row) || 0) + 1 / (60 + rank)));
    const best = Math.max(...fused.values());
    return [...fused].sort((a, b) => b[1] - a[1]).slice(0, count)
      .map(([row, score]) => ({ book: books[row], similarity: similarity.get(row) ?? 0, match: score / best }));
  }

  /** Every book the catalogue has for these ISBNs. */
  function byIsbns(isbns = []) {
    const wanted = new Set(isbns.map(String));
    return books.filter(book => book.isbns?.some(isbn => wanted.has(isbn)));
  }

  const status = () => ({ ...state, books: books.length, indexed, target, model: 'bge-small-en-v1.5' });
  const stop = () => { stopping = true; };
  return { build, search, byIsbns, status, stop, ready: () => indexed > 0 };
}
