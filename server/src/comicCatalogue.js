import { plainText } from './enrichment.js';

const DAY = 24 * 60 * 60_000;
const list = value => (Array.isArray(value) ? value : []).filter(Boolean);
const simple = text => String(text || '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/&/g, ' and ').replace(/[^\p{L}\p{N}]+/gu, ' ').replace(/^(the|a|an|le|la|les|der|die|das|el) /, '').trim();
// "Herriman, George" and "George Herriman" are one person.
const person = name => simple(String(name).replace(/^the /i, '')).split(' ').sort().join(' ');

/** "Herriman, George - 1990 - Krazy Kat v03 (Digital).cbz" → its series, number, author and year. */
export function parseComicName(name = '') {
  let title = String(name).replace(/\.(cbr|cbz|epub)$/i, '').replace(/_/g, ' ');
  const year = Number(title.match(/\((?:[a-z]+\.? )?((?:19|20)\d\d)\b/i)?.[1]) || null;
  title = title.replace(/[([{][^)\]}]*[)\]}]/g, ' ').replace(/^comics\.\w+\.-\.\s*/i, '').replace(/\s+/g, ' ').trim();
  let author = '';
  const signed = title.match(/^([\p{L}'.-]+(?: [\p{L}'.-]+)?), ([\p{L}'. -]+?) - (?:(?:19|20)\d\d - )?(.+)$/u);
  if (signed) { author = `${signed[2]} ${signed[1]}`; title = signed[3]; }
  const volume = title.match(/^(.+?)[\s,.:-]*\b(v|vol(?:ume)?|book|t|tome|deel|band|bd)[\s.]*0*(\d{1,3})\b/i);
  const issue = !volume && title.match(/^(.+?)[\s,-]*(?:#\s*|\s)0*(\d{1,3})(?=\s|$)/);
  const dated = !volume && !issue && title.match(/^(.+?)[\s,-]+((?:19\d|20[0-2])\d)$/);
  return {
    title, author,
    year: year || Number(dated?.[2]) || null,
    series: (volume || issue || dated)?.[1] || title,
    number: volume ? Number(volume[3]) : issue ? Number(issue[2]) : null,
    // Volumes are cut differently in translation, so only an English one can be matched by number.
    volume: Boolean(volume && /^(v|vol|volume|book)$/i.test(volume[2])),
  };
}

/** What the catalogue safely says about one listing. Rather nothing than a guess. */
export function describeComic(name, records, known = []) {
  const comic = parseComicName(name);
  const wanted = new Set([simple(comic.series), simple(comic.title)]);
  const same = records.filter(record => wanted.has(record.series) || wanted.has(simple(record.title)));
  let authors = list(known);
  if (!authors.length && comic.author) authors = [comic.author];
  if (authors.length !== 1) {
    // Several works share a name: there are old and new comics called Little Nemo.
    // Titles that go on ("Little Nemo in Slumberland") vote too, and two in three must agree.
    const start = `${simple(comic.series)} `;
    const signed = same.length ? records.filter(record => record.authors.length && (same.includes(record) || record.series.startsWith(start))) : [];
    const votes = new Map();
    for (const record of signed) for (const author of new Set(record.authors.map(person))) votes.set(author, (votes.get(author) || 0) + 1);
    const [best] = [...votes].sort((a, b) => b[1] - a[1]);
    if (best && best[1] >= signed.length * 2 / 3) {
      // Long credits are listed by the alphabet; the author goes first.
      const listed = authors.find(author => person(author) === best[0]);
      if (listed) authors = [listed, ...authors.filter(author => author !== listed)];
      else if (!authors.length) authors = [signed.flatMap(record => record.authors).find(author => person(author) === best[0])];
    }
  }
  const people = new Set(authors.map(person));
  const book = same.find(record => record.coverUrl && record.authors.some(author => people.has(person(author)))
    && (comic.number != null ? comic.volume && record.number === comic.number : record.number == null && (!comic.year || Math.abs(comic.year - record.year) <= 1)));
  const mine = same.some(record => record.authors.some(author => people.has(person(author))));
  return {
    title: comic.title,
    authors: !known.length && book ? book.authors : authors,
    series: mine && comic.number != null ? comic.series : '',
    seriesIndex: mine ? comic.number : null,
    coverUrl: book?.coverUrl || '',
    description: book?.description || '',
    tags: book?.tags || [],
    source: book?.source || same[0]?.source || '',
  };
}

/** Comics by a name, from Apple Books and Open Library: two requests, kept for a month. */
export function createComicCatalogue({ sources = () => [], cache, fetchImpl = globalThis.fetch } = {}) {
  const ask = async url => {
    const response = await fetchImpl(url, { headers: { Accept: 'application/json', 'User-Agent': 'Kindred' }, signal: AbortSignal.timeout(6000) });
    if (!response.ok) throw new Error(`Status ${response.status}`);
    return response.json();
  };
  const from = {
    appleBooks: async term => ((await ask(`https://itunes.apple.com/search?${new URLSearchParams({ media: 'ebook', entity: 'ebook', country: 'us', limit: '200', term })}`)).results || [])
      .filter(book => list(book.genres).some(genre => /comic|manga|graphic/i.test(genre)))
      .map(book => ({
        title: book.trackName, authors: String(book.artistName || '').split(/\s*(?:,|&)\s*/).filter(Boolean), year: Number(String(book.releaseDate).slice(0, 4)) || null,
        coverUrl: (book.artworkUrl100 || '').replace(/\/\d+x\d+bb\./, '/900x1350bb.'), description: plainText(book.description || ''),
        tags: book.genres.filter(genre => genre !== 'Books'), source: 'Apple Books',
      })),
    openLibrary: async term => ((await ask(`https://openlibrary.org/search.json?${new URLSearchParams({ limit: '100', fields: 'title,author_name,cover_i,first_publish_year', q: `${term.replace(/[^\p{L}\p{N}]+/gu, ' ')} subject:comic*` })}`)).docs || [])
      .map(book => ({
        title: book.title, authors: list(book.author_name), year: book.first_publish_year || null,
        coverUrl: book.cover_i ? `https://covers.openlibrary.org/b/id/${book.cover_i}-L.jpg` : '', description: '', tags: [], source: 'Open Library',
      })),
  };

  async function find(name) {
    const term = String(name).trim();
    if (!simple(term)) return [];
    const on = new Set(sources().filter(source => source.enabled).map(source => source.id));
    const answers = await Promise.all(Object.keys(from).filter(id => on.has(id)).map(async id => {
      const key = JSON.stringify(['comics', id, simple(term)]);
      const kept = cache?.get(key);
      if (kept && Date.now() - kept.at < (kept.value.length ? 30 : 1) * DAY) return kept.value;
      try {
        const records = await from[id](term);
        cache?.set(key, records);
        return records;
      } catch { return kept?.value || []; } // no details is fine; the comic itself still shows
    }));
    return answers.flat().filter(record => record.title).map(record => {
      const { series, number } = parseComicName(record.title);
      return { ...record, series: simple(series), number };
    });
  }

  return {
    async describe(name, known) { return describeComic(name, await find(parseComicName(name).series), known); },
    /** Fills gaps in Store results with one lookup for the whole page. */
    async fill(query, results) {
      const gaps = results.filter(result => /^cb[rz]$/.test(result.format) && !(result.authors?.length && result.coverUrl));
      if (!gaps.length) return results;
      const records = await find(query);
      return results.map(result => {
        if (!gaps.includes(result)) return result;
        const details = describeComic(result.title, records, result.authors);
        return { ...result, authors: details.authors, coverUrl: result.coverUrl || details.coverUrl };
      });
    },
  };
}
