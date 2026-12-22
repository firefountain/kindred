// LibraryThing's Talpa: a search in plain words ("post-apocalyptic novels where
// women can no longer give birth") that understands what is asked, not just the
// words. Free use is 50 searches a day, one a second, with your own token.

const TALPA = 'https://www.librarything.com/api/talpa.php';

/** Talpa's answer as Kindred uses it: works, best first, with their ISBN-13s. */
export function readTalpa(body = {}) {
  if (body.error) {
    const { code, wording } = body.error;
    const error = new Error(code === 2 ? 'LibraryThing did not accept the token. Save it again in Settings.'
      : code === 101 ? 'Talpa’s 50 searches for today are used up; it is back tomorrow.'
        : code === 102 || code === 999 ? 'Talpa asks to slow down. Try again in a moment.' : `Talpa: ${wording || code}`);
    if ([101, 102, 999].includes(code)) error.code = 'busy';
    throw error;
  }
  const response = body.response || {};
  const stop = (response.warnings || []).find(warning => warning.stop);
  return {
    found: response.results || 0,
    remaining: Number(body.request?.developer?.remaining ?? NaN),
    warning: stop?.wording || '',
    works: stop ? [] : (response.resultlist || [])
      // Talpa finds music and films too; a work with no ISBN is not a book.
      .filter(entry => entry.isbns?.length && !/\[\d{4} film\]|\(audio|soundtrack/i.test(entry.title || ''))
      .map(entry => ({ workId: String(entry.work_id), rank: entry.rank, title: entry.title || '', isbns: entry.isbns, url: `https://www.librarything.com/work/${entry.work_id}` })),
  };
}

let last = 0;
export function createLibraryThingProvider({ token, fetchImpl = fetch, timeoutMs = 20000 } = {}) {
  const key = String(token || '').trim();
  return {
    async talpa(search, { limit = 30 } = {}) {
      if (!key) throw new Error('No LibraryThing token saved');
      // One a second, across every search.
      const wait = last + 1100 - Date.now();
      if (wait > 0) await new Promise(resolve => setTimeout(resolve, wait));
      last = Date.now();
      const url = `${TALPA}?search=${encodeURIComponent(search)}&limit=${Math.min(50, limit)}&token=${encodeURIComponent(key)}`;
      const response = await fetchImpl(url, { headers: { 'user-agent': 'Kindred (personal book manager)' }, signal: AbortSignal.timeout(timeoutMs) });
      if (response.status === 403 || response.status === 429) throw Object.assign(new Error('LibraryThing asks to slow down.'), { code: 'busy' });
      if (!response.ok) throw new Error(`LibraryThing answered ${response.status}`);
      return readTalpa(await response.json());
    },
  };
}
