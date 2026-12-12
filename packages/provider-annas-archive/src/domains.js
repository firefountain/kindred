export const CANDIDATE_DOMAINS = Object.freeze([
  'annas-archive.gl',
  'annas-archive.pk',
  'annas-archive.gd',
  'annas-archive.org',
]);

const CACHE_MS = 10 * 60_000;
const PARKED_HINTS = /(domain is for sale|buy this domain|forsale|above\.com|parked)/i;

export function isParked(title = '') {
  return PARKED_HINTS.test(String(title));
}

export function looksLikeAnnas(title = '') {
  return /anna.?s archive/i.test(String(title));
}

export function createDomainResolver(options = {}) {
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const candidates = options.candidates || CANDIDATE_DOMAINS;
  const timeoutMs = options.timeoutMs || 12_000;
  let cached = null;

  async function probe(domain) {
    try {
      const response = await fetchImpl(`https://${domain}/`, {
        redirect: 'follow',
        signal: AbortSignal.timeout(timeoutMs),
        headers: { 'User-Agent': 'Kindred/1.0 (local ebook store)', Accept: 'text/html' },
      });
      if (!response.ok) return null;
      const html = await response.text();
      const title = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || '';
      if (!looksLikeAnnas(title) || isParked(title)) return null;
      return `https://${domain}`;
    } catch {
      return null;
    }
  }

  return {
    async get() {
      if (cached && Date.now() - cached.at < CACHE_MS) return cached.base;
      for (const domain of candidates) {
        const base = await probe(domain);
        if (base) {
          cached = { base, at: Date.now() };
          return base;
        }
      }
      throw new Error('No reachable Anna\'s Archive domain');
    },
    clear() { cached = null; },
  };
}
