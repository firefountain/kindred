import fs from 'node:fs';
import path from 'node:path';
import { standardAbout } from '@kindred/tags';

/**
 * Kindred's own catalogue: every Hardcover book with at least a few readers (some
 * 185,000 at ten), with its tags, what is in it and its description, kept on this
 * computer, and a meaning index over them from a small local model
 * (bge-small-en-v1.5). A search in plain words finds books by what they are
 * about, not by the words they share, with no daily limit and nothing sent anywhere.
 *
 * It fills in the background, gently, so searches keep their share of
 * Hardcover's rate limit, resumes where it stopped, and once through, starts
 * again from the top every week for books that have newly found readers.
 *
 * Memory stays small however big it grows: the books stay on disk and are read
 * when found; in memory are only each book's place in the file, its meaning as
 * 384 small numbers, and an index of the words that describe it.
 */

const MODEL = 'Xenova/bge-small-en-v1.5';
const DIMS = 384;
const ROW = DIMS + 4; // a vector as 384 signed bytes, then its scale as a float
const QUERY = 'Represent this sentence for searching relevant passages: ';
const KEEP_DESCRIPTION = 1200;
const WEEK = 7 * 24 * 60 * 60 * 1000;
// Changes when what is indexed changes, so the index is rebuilt from the books kept.
const INDEX = `${MODEL}#3`;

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

/**
 * The text a book is known by in the index: subjects and description. Not the
 * title: "Little Women" is not about women who cannot give birth.
 */
export const indexText = book => [subjectsOf(book).join(', '), book.description].filter(Boolean).join('. ').slice(0, 1600);

// Words a search says that tell nothing apart.
const STOP = new Set(('a an the of and or but in on at to for from by with without about into over under than then that this these those ' +
  'is are was were be been being it its as so not no nor can could would should will just only also very more most much many some any ' +
  'book books novel novels story stories read reading where who whom which what when while there their them they she he her his ' +
  'want like something anything one ones kind sort type set theme themes featuring involving lot lots longer anymore ever never ' +
  'i me my find show give please good great new old').split(' '));
/** The words of a text worth looking for, as stems: "births" and "birth" are the same word. */
export const searchWords = text => [...new Set((String(text || '').toLowerCase().match(/[a-z][a-z'-]+/g) || [])
  .filter(word => word.length > 2 && !STOP.has(word))
  .map(word => word.replace(/'s$/, '').replace(/(ies|es|s|ing|ed)$/, '').slice(0, 7))
  .filter(stem => stem.length > 2))];

/** A word stem as a 32-bit number (FNV-1a): the word index keeps numbers, not words. */
export function hashWord(stem) {
  let hash = 0x811c9dc5;
  for (let index = 0; index < stem.length; index += 1) hash = Math.imul(hash ^ stem.charCodeAt(index), 0x01000193);
  return hash >>> 0;
}

/** Puts a unit vector into `target` at `row` as signed bytes; returns the scale that turns them back. */
export function packVector(values, target, scales, row) {
  let most = 0;
  for (let index = 0; index < DIMS; index += 1) most = Math.max(most, Math.abs(values[index]));
  const scale = most / 127 || 1;
  for (let index = 0; index < DIMS; index += 1) target[row * DIMS + index] = Math.round(values[index] / scale);
  scales[row] = scale;
  return scale;
}

/** The `count` best matches for a query vector, by cosine, best first: [[row, score]]. */
export function nearest(vectors, scales, size, query, count) {
  const best = [];
  let floor = -Infinity;
  for (let row = 0; row < size; row += 1) {
    let sum = 0;
    const offset = row * DIMS;
    for (let index = 0; index < DIMS; index += 1) sum += vectors[offset + index] * query[index];
    const score = sum * scales[row];
    if (best.length < count) {
      best.push([row, score]);
      if (best.length === count) { best.sort((a, b) => a[1] - b[1]); floor = best[0][1]; }
    } else if (score > floor) {
      // Keep the list sorted, lowest first, by putting the new one in its place.
      let at = 1;
      while (at < best.length && best[at][1] < score) at += 1;
      best.splice(at, 0, [row, score]);
      best.shift();
      floor = best[0][1];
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

/** Waits for a promise, or gives up after `ms`: a request that never answers must not stop the catalogue. */
const within = (promise, ms, what) => Promise.race([
  promise,
  new Promise((_, reject) => { const timer = setTimeout(() => reject(Object.assign(new Error(`${what} did not answer`), { code: 'stalled' })), ms); timer.unref?.(); }),
]);
const AWAY = /fetch failed|network|ECONN|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|aborted|timeout/i;

export function createCatalogue({
  dir, hardcover, minReaders = 10, perPage = 25, gapMs = 1500, log = () => {}, now = Date.now,
  pause = ms => new Promise(resolve => { const timer = setTimeout(resolve, ms); timer.unref?.(); }),
  fetchTimeoutMs = 60_000, embedTimeoutMs = 120_000,
  makeEmbedder = async cacheDir => {
    const { pipeline, env } = await import('@huggingface/transformers');
    env.cacheDir = cacheDir;
    const run = await pipeline('feature-extraction', MODEL, { dtype: 'q8' });
    return async texts => (await run(texts, { pooling: 'cls', normalize: true })).tolist();
  },
}) {
  const folder = path.join(dir, 'catalogue');
  const files = {
    books: path.join(folder, 'books.jsonl'), vectors: path.join(folder, 'vectors8.bin'), meta: path.join(folder, 'meta.json'),
    oldVectors: path.join(folder, 'vectors.bin'),
  };
  const state = { running: false, phase: 'idle', error: '', at: null, progressAt: null, goal: 0 };
  // Where each book's line is in books.jsonl, so a found book is read from disk.
  let starts = new Float64Array(1024);
  let lengths = new Uint32Array(1024);
  let vectors = new Int8Array(1024 * DIMS);
  let scales = new Float32Array(1024);
  let size = 0; // books kept
  let indexed = 0; // of them, in the meaning index
  let fileBytes = 0;
  const ids = new Set();
  const texts = []; // index text of books not yet indexed, until they are
  // The words of each book, as numbers in one block: book `row` has words[wordStarts[row]] up to words[wordStarts[row + 1]].
  let words = new Uint32Array(64 * 1024);
  let wordStarts = new Uint32Array(1025);
  let wordCount = 0;
  let meta = { page: 0, model: INDEX, done: false, minReaders };
  let embedder = null;
  let generation = 0; // a fill that was given up on stops when it wakes
  let fd = null;

  function grow(count) {
    if (starts.length >= count) return;
    const room = Math.max(count, starts.length * 2);
    const more = (Type, old, width = 1) => { const next = new Type(room * width); next.set(old); return next; };
    starts = more(Float64Array, starts);
    const nextStarts = new Uint32Array(room + 1); nextStarts.set(wordStarts); wordStarts = nextStarts;
    lengths = more(Uint32Array, lengths);
    vectors = more(Int8Array, vectors, DIMS);
    scales = more(Float32Array, scales);
  }
  function remember(book, start, length) {
    grow(size + 1);
    starts[size] = start;
    lengths[size] = length;
    ids.add(book.id);
    const text = indexText(book);
    const stems = searchWords(text).slice(0, 160);
    if (wordCount + stems.length > words.length) { const next = new Uint32Array(Math.max(words.length * 2, wordCount + stems.length)); next.set(words); words = next; }
    for (const stem of stems) words[wordCount++] = hashWord(stem);
    wordStarts[size + 1] = wordCount;
    texts[size] = text;
    size += 1;
  }
  function readBook(row) {
    fd ??= fs.openSync(files.books, 'r');
    const buffer = Buffer.alloc(lengths[row]);
    fs.readSync(fd, buffer, 0, lengths[row], starts[row]);
    return JSON.parse(buffer.toString('utf8'));
  }
  const rowBytes = row => {
    const out = Buffer.alloc(ROW);
    Buffer.from(vectors.buffer, row * DIMS, DIMS).copy(out, 0);
    out.writeFloatLE(scales[row], DIMS);
    return out;
  };
  const saveMeta = () => fs.writeFileSync(files.meta, JSON.stringify(meta));

  function load() {
    fs.mkdirSync(folder, { recursive: true });
    try { meta = { ...meta, ...JSON.parse(fs.readFileSync(files.meta, 'utf8')) }; } catch { /* new catalogue */ }
    // Read in pieces: the file grows to hundreds of megabytes.
    if (fs.existsSync(files.books)) {
      const handle = fs.openSync(files.books, 'r');
      const chunk = Buffer.alloc(8 * 1024 * 1024);
      let carry = Buffer.alloc(0);
      let position = 0;
      let good = 0; // bytes of whole, readable lines
      reading: for (;;) {
        const read = fs.readSync(handle, chunk, 0, chunk.length, position);
        if (!read) break;
        const data = Buffer.concat([carry, chunk.subarray(0, read)]);
        const base = position - carry.length;
        let from = 0;
        for (let at = data.indexOf(10); at !== -1; at = data.indexOf(10, from)) {
          let book;
          try { book = JSON.parse(data.toString('utf8', from, at)); } catch { break reading; }
          remember(book, base + from, at - from);
          from = at + 1;
          good = base + from;
        }
        carry = Buffer.from(data.subarray(from));
        position += read;
      }
      fs.closeSync(handle);
      fileBytes = good;
      // A stop part-way through a write leaves a broken end: cut it off.
      if (fs.statSync(files.books).size !== fileBytes) fs.truncateSync(files.books, fileBytes);
    }
    if (meta.model !== INDEX) {
      // Another model's, or another kind of text's, vectors mean nothing here.
      meta.model = INDEX;
      fs.rmSync(files.vectors, { force: true });
      fs.rmSync(files.oldVectors, { force: true });
    }
    if (fs.existsSync(files.vectors)) {
      const raw = fs.readFileSync(files.vectors);
      indexed = Math.min(size, Math.floor(raw.length / ROW));
      for (let row = 0; row < indexed; row += 1) {
        const offset = row * ROW;
        vectors.set(new Int8Array(raw.buffer, raw.byteOffset + offset, DIMS), row * DIMS);
        scales[row] = raw.readFloatLE(offset + DIMS);
      }
      // Rows past the books kept, or a part row, would shift every row added after them.
      if (raw.length !== indexed * ROW) fs.truncateSync(files.vectors, indexed * ROW);
    } else if (fs.existsSync(files.oldVectors)) {
      // The first catalogue kept full-size vectors: the same meaning in four times the room.
      const raw = fs.readFileSync(files.oldVectors);
      indexed = Math.min(size, Math.floor(raw.length / (DIMS * 4)));
      const values = new Float32Array(DIMS);
      const out = [];
      for (let row = 0; row < indexed; row += 1) {
        for (let index = 0; index < DIMS; index += 1) values[index] = raw.readFloatLE((row * DIMS + index) * 4);
        packVector(values, vectors, scales, row);
        out.push(rowBytes(row));
      }
      fs.writeFileSync(files.vectors, Buffer.concat(out));
      fs.rmSync(files.oldVectors, { force: true });
    }
    for (let row = 0; row < indexed; row += 1) texts[row] = undefined;
    saveMeta();
  }
  load();

  async function getEmbedder() {
    embedder ||= await makeEmbedder(path.join(dir, 'models'));
    return embedder;
  }

  /** Turns the books not yet in the index into vectors, 8 at a time: bigger batches are no faster and take far more memory. */
  async function indexRest(mine) {
    while (indexed < size && mine === generation) {
      const embed = await getEmbedder();
      const count = Math.min(8, size - indexed);
      let rows;
      try {
        rows = await within(embed(texts.slice(indexed, indexed + count)), embedTimeoutMs, 'The meaning model');
      } catch (error) {
        embedder = null; // a model that hangs is started afresh
        throw error;
      }
      if (mine !== generation) return;
      const out = [];
      rows.forEach((values, index) => {
        const row = indexed + index;
        packVector(values, vectors, scales, row);
        out.push(rowBytes(row));
        texts[row] = undefined;
      });
      fs.appendFileSync(files.vectors, Buffer.concat(out));
      indexed += count;
      state.progressAt = now();
      // Let requests in between batches.
      await new Promise(resolve => setImmediate(resolve));
    }
  }

  /**
   * Fills the catalogue with every book with at least `minReaders` readers, most
   * read first, and indexes them as it goes. Once through, it starts again from
   * the top a week later for books that have found their readers since.
   */
  async function build() {
    if (state.running) return status();
    const hc = hardcover();
    if (!hc) return status();
    generation += 1;
    const mine = generation;
    if (meta.done && meta.at && now() - meta.at > WEEK) Object.assign(meta, { page: 0, done: false });
    if (meta.minReaders !== minReaders) Object.assign(meta, { minReaders, done: false });
    Object.assign(state, { running: true, error: '', phase: 'filling', progressAt: now() });
    try {
      await indexRest(mine);
      let waits = 0;
      while (!meta.done && mine === generation) {
        let answer;
        try {
          answer = await within(hc.discover({ minReaders }, { page: meta.page + 1, perPage }), fetchTimeoutMs, 'Hardcover');
          waits = 0;
        } catch (error) {
          if (error.code !== 'busy' && error.code !== 'stalled' && !AWAY.test(error.message)) throw error;
          // Hardcover asked to slow down or did not answer, or the network is away (the computer slept): rest, then on.
          waits += 1;
          state.phase = 'waiting';
          state.progressAt = now();
          await pause(Math.min(10, waits) * 60_000);
          if (mine !== generation) return status();
          state.phase = 'filling';
          continue;
        }
        if (mine !== generation) return status();
        if (answer.found) state.goal = answer.found;
        const fresh = answer.books.filter(book => !ids.has(book.id)).map(slim);
        if (fresh.length) {
          const lines = fresh.map(book => JSON.stringify(book));
          fs.appendFileSync(files.books, lines.map(line => `${line}\n`).join(''));
          fresh.forEach((book, index) => {
            const length = Buffer.byteLength(lines[index]);
            remember(book, fileBytes, length);
            fileBytes += length + 1;
          });
        }
        meta.page += 1;
        if (answer.books.length < perPage) Object.assign(meta, { done: true, at: now() });
        saveMeta();
        state.progressAt = now();
        state.phase = 'indexing';
        await indexRest(mine);
        state.phase = 'filling';
        await pause(gapMs);
      }
      await indexRest(mine);
      if (mine === generation) state.phase = meta.done ? 'ready' : 'paused';
    } catch (error) {
      if (mine === generation) Object.assign(state, { error: error.message, phase: 'paused' });
      log(`Catalogue: ${error.message}`);
    } finally {
      if (mine === generation) Object.assign(state, { running: false, at: now() });
    }
    return status();
  }

  /**
   * Starts the fill if it is not running, and gives up on one that has made no
   * progress for `ms`, starting again where it stopped. The old one, if it ever
   * wakes, sees it was replaced and stops.
   */
  function revive(ms = 10 * 60_000) {
    if (state.running && now() - (state.progressAt || 0) > ms) {
      log('Catalogue: no progress for a while; starting the fill again.');
      generation += 1;
      embedder = null;
      state.running = false;
    }
    if (!state.running) return build();
    return Promise.resolve(status());
  }

  /**
   * Books closest to a sentence: [{ book, similarity, match }]. Meaning and words
   * are blended by rank: the model finds books that say it differently, the words
   * catch an exact idea the model blurs ("give birth"), rare words counting most.
   * `match` is 1 for the best book and falls from there.
   */
  async function search(text, { count = 150 } = {}) {
    if (!indexed || !String(text || '').trim()) return [];
    const embed = await getEmbedder();
    const [query] = await within(embed([QUERY + String(text).trim()]), 30_000, 'The meaning model');
    const byMeaning = nearest(vectors, scales, indexed, query, Math.min(Math.max(count, 300), indexed));
    // Which books have which of the asked words; a word few books have counts most.
    const asked = [...new Set(searchWords(text).map(hashWord))].slice(0, 30); // one bit each
    const found = new Map(); // row → bit per asked word
    const seen = new Array(asked.length).fill(0);
    if (asked.length) {
      for (let row = 0; row < indexed; row += 1) {
        let bits = 0;
        for (let at = wordStarts[row]; at < wordStarts[row + 1]; at += 1) {
          const index = asked.indexOf(words[at]);
          if (index !== -1) bits |= 1 << index;
        }
        if (bits) {
          found.set(row, bits);
          for (let index = 0; index < asked.length; index += 1) if (bits & (1 << index)) seen[index] += 1;
        }
      }
    }
    const weights = seen.map(count => (count ? Math.log(1 + indexed / count) : 0));
    const byWords = [...found].map(([row, bits]) => [row, weights.reduce((sum, weight, index) => sum + (bits & (1 << index) ? weight : 0), 0)])
      .sort((a, b) => b[1] - a[1]).slice(0, 300);
    const fused = new Map();
    const similarity = new Map(byMeaning);
    byMeaning.forEach(([row], rank) => fused.set(row, 1 / (60 + rank)));
    byWords.forEach(([row], rank) => fused.set(row, (fused.get(row) || 0) + 1 / (60 + rank)));
    let best = 0;
    for (const value of fused.values()) best = Math.max(best, value);
    return [...fused].sort((a, b) => b[1] - a[1]).slice(0, count)
      .map(([row, score]) => ({ book: readBook(row), similarity: similarity.get(row) ?? 0, match: score / best }));
  }

  const status = () => ({
    running: state.running, phase: state.phase, error: state.error, at: state.at,
    books: size, indexed, goal: Math.max(state.goal, size), minReaders, done: Boolean(meta.done), model: 'bge-small-en-v1.5',
  });
  const stop = () => { generation += 1; state.running = false; };
  return { build, revive, search, status, stop, ready: () => indexed > 0 };
}
