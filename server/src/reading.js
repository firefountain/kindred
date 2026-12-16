import fs from 'node:fs';
import path from 'node:path';
import { cleanLookupTitle } from '@kindred/metadata-service';

const WEEK = 7 * 86_400_000;
const FINISHED = 0.95; // notes and adverts at the back are rarely paged through
const day = time => new Date(time).toLocaleDateString('sv'); // 2026-12-12, in this computer's time zone
const lower = value => String(value || '').toLowerCase();
const simple = text => lower(text).normalize('NFKD').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const withoutExtension = name => lower(name).replace(/\.(sdr|epub|mobi|azw3?|pdf|kfx)$/, '');

function bookKey({ title, authors = [] }) {
  const author = String(authors[0] || '');
  const surname = simple(author.includes(',') ? author.split(',')[0] : author).split(' ').at(-1);
  return `${simple(cleanLookupTitle(title, authors).replace(/(.)[:;].*$/, '$1'))}|${surname}`;
}
// A Kindle item's own id changes between scans; its place on the device does not.
const recordId = (item, library) => (library.kind === 'local' ? `shelf:${item.id}` : `kindle:${withoutExtension(item.relativePath)}`);

/** How far along you are in each book, with a dated history, in reading.json. */
export function createReading(dataDir, { now = Date.now } = {}) {
  const file = path.join(dataDir, 'reading.json');
  function load() {
    if (!fs.existsSync(file)) return { since: null, books: {} };
    return JSON.parse(fs.readFileSync(file, 'utf8')); // a damaged history is reported, never overwritten
  }
  function save(data) {
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(data), { mode: 0o600 });
    fs.renameSync(`${file}.tmp`, file);
  }
  const about = ({ title, authors, coverUrl, type }) => ({ title, authors: authors || [], coverUrl: coverUrl || '', type });

  /** `found`: [{ path, ...readSidecars() }] from a scan; `library`: what that scan became. */
  function addScan(found = [], library) {
    if (!found.length) return;
    const data = load();
    const at = now();
    data.since ||= at;
    const items = new Map(library.items.map(item => [recordId(item, library), item]));
    for (const { path: place, percent, ms, words, lastReadAt, marks, times, positions } of found) {
      const id = `kindle:${withoutExtension(place)}`;
      const item = items.get(id);
      if (!item && !data.books[id]) continue; // a leftover folder, or something that is not a book
      const book = data.books[id] ||= { firstSeen: at, days: [], marks: [], history: [] };
      if (item) Object.assign(book, about(item));
      Object.assign(book, { lastReadAt: lastReadAt || book.lastReadAt, positions, marks, days: [...new Set([...book.days, ...times.map(day)])].sort() });
      const last = book.history.findLast(entry => entry.by === 'kindle');
      if (ms && (last?.ms !== ms || last?.percent !== percent)) book.history.push({ at, by: 'kindle', percent, ms, words, readAt: lastReadAt || at });
    }
    save(data);
  }

  /** Set by hand, for paper, phones, and books the Kindle keeps no time for. */
  function setPercent(item, library, percent, by = 'you') {
    const data = load();
    const id = recordId(item, library);
    const book = data.books[id] ||= { firstSeen: now(), days: [], marks: [], history: [] };
    Object.assign(book, about(item));
    book.history.push({ at: now(), by, percent });
    save(data);
  }

  function view(libraries) {
    const { since, books: records } = load();
    const items = libraries.flatMap(library => (library.items || []).map(item => ({ item, library, id: recordId(item, library) })));
    const current = new Map(items.map(entry => [entry.id, entry.item]));
    // The shelf's copy and the Kindle's copy are one book, also when their titles differ.
    const sentAs = new Map(items.filter(({ item }) => item.sync?.filename).map(({ id, item }) => [id, `kindle:${withoutExtension(item.sync.filename)}`]));
    const keyFor = (id, book) => bookKey(current.get(sentAs.get(id)) || current.get(id) || book);

    const groups = new Map();
    for (const [id, record] of Object.entries(records)) {
      const book = { ...record, ...(current.has(id) ? about(current.get(id)) : {}) };
      if (book.type && !['book', 'comic'].includes(book.type)) continue;
      const key = keyFor(id, book);
      groups.set(key, [...(groups.get(key) || []), book]);
    }

    const weeks = new Map();
    const days = {};
    const books = [...groups].map(([key, copies]) => {
      let ms = 0;
      let words = 0;
      for (const copy of copies) {
        for (const date of copy.days) days[date] ||= 0;
        for (const time of copy.marks) days[day(time)] = (days[day(time)] || 0) + 1;
        let before = { ms: 0, words: 0 };
        copy.history.filter(entry => entry.by === 'kindle').forEach((entry, index) => {
          // A smaller number means the Kindle started counting again.
          const base = entry.ms < before.ms ? { ms: 0, words: 0 } : before;
          ms += entry.ms - base.ms;
          words += Math.max(0, (entry.words || 0) - (base.words || 0));
          // Time from before the first scan has no date, so it is not put in a week.
          if (index || copy.firstSeen > since) {
            const week = Math.floor((now() - entry.readAt) / WEEK);
            weeks.set(week, (weeks.get(week) || 0) + entry.ms - base.ms);
          }
          before = entry;
        });
      }
      const history = copies.flatMap(copy => copy.history).filter(entry => entry.percent != null).sort((a, b) => a.at - b.at);
      const latest = history.at(-1);
      const percent = latest?.percent ?? null;
      const { title, authors, coverUrl } = copies.find(copy => copy.coverUrl) || copies[0];
      const done = percent >= FINISHED;
      // The last run of "finished", so reading it again later counts from then.
      const finish = done ? history[history.findLastIndex(entry => entry.percent < FINISHED) + 1] : null;
      return {
        key, title, authors, coverUrl, percent, ms, words, by: latest?.by || null,
        status: done ? 'finished' : percent > 0 ? 'reading' : 'new',
        // From your own pace in this book so far, once there is enough of it.
        msLeft: !done && latest?.by === 'kindle' && percent >= 0.03 ? ms * (1 - percent) / percent : null,
        lastReadAt: Math.max(...copies.map(copy => copy.lastReadAt || 0)) || latest?.at || null,
        finishedAt: finish ? finish.readAt || finish.at : null,
        highlights: copies.reduce((sum, copy) => sum + copy.marks.length, 0),
        itemIds: items.filter(({ id, item }) => keyFor(id, item) === key).map(({ item }) => item.id),
      };
    }).sort((a, b) => (b.lastReadAt || 0) - (a.lastReadAt || 0));

    const timed = books.filter(book => book.ms && book.words);
    const sum = (list, field) => list.reduce((total, book) => total + book[field], 0);
    return {
      since, books, days,
      ms: sum(books, 'ms'),
      highlights: sum(books, 'highlights'),
      wordsPerMinute: timed.length ? Math.round(sum(timed, 'words') / (sum(timed, 'ms') / 60_000)) : null,
      // Twelve weeks, oldest first, each ending on this weekday.
      weeks: Array.from({ length: 12 }, (_, index) => ({ from: now() - (12 - index) * WEEK + 86_400_000, ms: weeks.get(11 - index) || 0 })),
    };
  }
  return { addScan, setPercent, view };
}
