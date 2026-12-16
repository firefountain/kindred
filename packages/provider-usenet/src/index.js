import crypto from 'node:crypto';

// Usenet acquisition through Deepbrid: find posts on NZBIndex, hand the NZB to
// Deepbrid, then download only the book files it returns.

const INDEXER = 'https://www.nzbindex.com';
const DEEPBIRD = 'https://www.deepbrid.com/api/v1';
const MAX_BYTES = 250 * 1024 * 1024;
const JUNK = /(password|paswoord|\.exe\b|\.nfo\b|\.srt\b|\.par2\b|\.sfv\b|sample)/i;
const BOOK_FILE = /\.(epub|pdf)$/i;

function fileName(value = '') {
  return String(value)
    .replace(/^\s*\[\d+\/\d+\]\s*/, '')
    .replace(/\s+yEnc.*$/i, '')
    .trim()
    .replace(/^"(.*)"$/, '$1')
    .trim();
}

export function mapResult(item) {
  const name = fileName(item.name);
  return {
    source: 'usenet',
    id: item.id,
    name,
    size: Number(item.size) || 0,
    posted: item.posted ? new Date(item.posted * 1000).toISOString() : '',
    complete: item.complete !== false,
    groups: item.groups || [],
    nzbUrl: `${INDEXER}/download/${item.id}.nzb`,
  };
}

export function cleanQuery(query = '') {
  return String(query).trim().replace(/\s+/g, ' ');
}

export function formatFromName(name = '') {
  return (String(name).match(BOOK_FILE) || [])[1]?.toLowerCase() || '';
}

export function createUsenetProvider(options = {}) {
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const key = options.key || '';
  const indexer = options.indexer || INDEXER;
  const api = options.api || DEEPBIRD;

  function authHeaders(extra = {}) {
    return key ? { ...extra, Authorization: `Bearer ${key}` } : extra;
  }

  async function json(url, init = {}) {
    const response = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(25_000) });
    const body = await response.json().catch(() => null);
    return { status: response.status, body };
  }

  return {
    id: 'usenet',

    async status() {
      return { configured: Boolean(key) };
    },

    async search(query, searchOptions = {}) {
      const q = cleanQuery(query);
      if (!q) return { source: 'usenet', results: [] };
      const kind = searchOptions.kind || 'books';
      const url = new URL('/api/search', indexer);
      url.searchParams.set('q', `${q} ${kind === 'books' ? 'epub' : ''}`.trim());
      url.searchParams.set('sort', 'agedesc');
      const response = await fetchImpl(url.href, { signal: AbortSignal.timeout(20_000) });
      if (!response.ok) throw new Error(`Indexer returned ${response.status}`);
      const payload = await response.json();
      const items = payload?.data?.content || [];
      const seen = new Set();
      const results = [];
      for (const item of items) {
        if (item.complete === false) continue;
        const name = fileName(item.name);
        const format = formatFromName(name);
        if (!format) continue;
        if (kind === 'books' && !['epub', 'pdf'].includes(format)) continue;
        if (JUNK.test(name)) continue;
        if ((Number(item.size) || 0) > MAX_BYTES) continue;
        const identity = name.toLowerCase();
        if (seen.has(identity)) continue;
        seen.add(identity);
        results.push(mapResult(item));
      }
      return { source: 'usenet', results };
    },

    /**
     * Hand an NZB to Deepbrid and return the book files it prepared. Throws with
     * a readable reason for passworded or unusable posts.
     */
    async prepare(nzbUrl) {
      if (!key) throw new Error('Deepbrid API key is not set');
      // Fetch the NZB ourselves so Deepbrid never has to reach the indexer.
      const nzbResponse = await fetchImpl(nzbUrl, { signal: AbortSignal.timeout(25_000) });
      if (!nzbResponse.ok) throw new Error(`NZB download returned ${nzbResponse.status}`);
      const nzbBytes = Buffer.from(await nzbResponse.arrayBuffer());
      const form = new FormData();
      form.append('nzb_file', new Blob([nzbBytes], { type: 'application/x-nzb' }), 'post.nzb');
      const { status, body } = await json(`${api}/usenet/add`, {
        method: 'POST',
        headers: authHeaders(),
        body: form,
      });
      if (status !== 200 || !body || body.error !== 0) {
        throw new Error(body?.message || `Deepbrid returned ${status}`);
      }
      if (body.has_password) throw new Error(`Passworded post: ${body.password || 'unknown'}`);
      const files = (body.files || []).filter(file => BOOK_FILE.test(file.filename || ''));
      if (!files.length) throw new Error('No book files inside the NZB');
      files.sort((a, b) => {
        const score = file => /\.epub$/i.test(file.filename) ? 2 : 1;
        return score(b) - score(a);
      });
      return { id: body.id || 0, files };
    },

    async download(file) {
      const response = await fetchImpl(file.download_url, {
        headers: authHeaders(),
        signal: AbortSignal.timeout(120_000),
      });
      if (!response.ok) throw new Error(`Download returned ${response.status}`);
      const buffer = Buffer.from(await response.arrayBuffer());
      if (buffer.byteLength > MAX_BYTES) throw new Error('File is too large');
      const name = fileName(file.filename);
      const format = formatFromName(name);
      if (!format) throw new Error(`Unsupported file: ${name}`);
      return {
        buffer,
        fileName: name,
        format: format.toUpperCase(),
        md5: crypto.createHash('md5').update(buffer).digest('hex'),
        sha256: crypto.createHash('sha256').update(buffer).digest('hex'),
      };
    },
  };
}
