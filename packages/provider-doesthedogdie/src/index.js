// DoesTheDogDie (doesthedogdie.com): readers answer yes or no to hundreds of
// questions about a book ("does the dog die", "is someone kidnapped"), with
// your own API key.

const BASE = 'https://www.doesthedogdie.com';
const BOOK = 14; // its item type for books

const simple = text => String(text || '').toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const sentence = text => { const value = String(text || '').trim(); return value.charAt(0).toUpperCase() + value.slice(1); };

/** The search result that is this book: a book with the same title, the most answered first. */
export function pickBook(items = [], { title, year = null } = {}) {
  const full = simple(title);
  const short = simple(String(title || '').split(/[:(]/)[0]);
  const books = items.filter(item => (item.ItemTypeId ?? item.itemTypeId ?? item.itemType?.id) === BOOK);
  const same = books.filter(item => [simple(item.name), simple(item.cleanName)].some(name => name === full || name === short));
  const near = year ? same.filter(item => Math.abs(Number(item.releaseYear) - Number(year)) <= 1) : [];
  return [...(near.length ? near : same)].sort((left, right) => (right.numRatings || 0) - (left.numRatings || 0))[0] || null;
}

/**
 * What readers said, from a media page: `yes` topics more readers said are in
 * the book than not, `no` topics more said are not.
 */
export function readAnswers(media = {}) {
  const yes = [];
  const no = [];
  for (const stat of media.topicItemStats || []) {
    const topic = stat.topic || {};
    const yesVotes = stat.yesSum || 0;
    const noVotes = stat.noSum || 0;
    if (!yesVotes && !noVotes) continue;
    const entry = { id: topic.id, yes: yesVotes, no: noVotes, category: topic.TopicCategory?.name || '', spoiler: Boolean(topic.isSpoiler) };
    if (yesVotes > noVotes) yes.push({ ...entry, name: sentence(topic.name) });
    else if (noVotes > yesVotes) no.push({ ...entry, name: sentence(topic.notName || `not ${topic.name}`) });
  }
  const byVotes = (left, right) => (right.yes + right.no) - (left.yes + left.no);
  return { yes: yes.sort(byVotes), no: no.sort(byVotes) };
}

export function createDoesTheDogDieProvider({ apiKey, fetchImpl = fetch, timeoutMs = 15000 } = {}) {
  const key = String(apiKey || '').trim();
  async function get(path) {
    if (!key) throw new Error('No DoesTheDogDie key saved');
    const response = await fetchImpl(`${BASE}/${path}`, { headers: { accept: 'application/json', 'x-api-key': key }, signal: AbortSignal.timeout(timeoutMs) });
    if (response.status === 401 || response.status === 403) throw new Error('DoesTheDogDie did not accept the key. Save it again in Settings.');
    if (response.status === 429) throw Object.assign(new Error('DoesTheDogDie asks to slow down.'), { code: 'busy' });
    if (!response.ok) throw new Error(`DoesTheDogDie answered ${response.status}`);
    return response.json();
  }
  return {
    async find({ title, year = null }) {
      const query = String(title || '').split(/[:(]/)[0].trim();
      if (!query) return null;
      const found = await get(`dddsearch?q=${encodeURIComponent(query)}`);
      const item = pickBook(found.items || [], { title, year });
      return item ? { id: String(item.id), name: item.name, year: item.releaseYear, url: `${BASE}/media/${item.id}` } : null;
    },
    async answers(id) {
      if (!/^\d+$/.test(String(id))) throw new Error('Invalid DoesTheDogDie id');
      return readAnswers(await get(`media/${id}`));
    },
  };
}
