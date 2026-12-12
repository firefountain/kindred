import crypto from 'node:crypto';
import path from 'node:path';
import { request, createCookieJar, HttpError } from './http.js';
import { createDomainResolver } from './domains.js';
import { parseAnnasResults, parseLibgenResults, parsePartnerLinks } from './parse.js';

const LIBGEN_BASE = 'https://libgen.li';
const SEARCH_TTL_MS = 30 * 60_000;
const MAX_BYTES = 250 * 1024 * 1024;

function isAnnasHost(url) {
  return /(^|\.)annas-archive\.(gl|pk|gd|org)$/i.test(url.hostname);
}

function isLibgenHost(url) {
  return /(^|\.)libgen\.li$/i.test(url.hostname);
}

function filenameFrom(response, fallback) {
  const disposition = response.headers.get('content-disposition') || '';
  const encoded = disposition.match(/filename\*=UTF-8''([^;]+)/i)?.[1];
  const plain = disposition.match(/filename="?([^";]+)"?/i)?.[1];
  const candidate = encoded ? decodeURIComponent(encoded) : plain;
  const base = candidate ? path.basename(candidate) : '';
  if (base && /\.epub$/i.test(base)) return base;
  const safe = String(fallback || 'book').replace(/[^\w \-.]+/g, '_').trim() || 'book';
  return safe.toLowerCase().endsWith('.epub') ? safe : `${safe}.epub`;
}

function md5(buffer) {
  return crypto.createHash('md5').update(buffer).digest('hex');
}

function sha256(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

export function createAnnasProvider(options = {}) {
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const dataDir = options.dataDir;
  if (!dataDir) throw new Error('dataDir is required');
  const key = options.key || process.env.KINDRED_ANNAS_KEY || '';
  const resolver = options.resolver || createDomainResolver({ fetchImpl });
  const jar = createCookieJar(path.join(dataDir, 'annas-cookies.json'));
  const searchCache = new Map();
  let loggedIn = false;
  let loginPromise = null;

  function baseUrl() { return resolver.get(); }

  function allowFor(base) {
    const host = new URL(base).hostname;
    return url => isAnnasHost(url) || url.hostname === host;
  }

  async function login() {
    if (!key) return false;
    if (loggedIn) return true;
    if (loginPromise) return loginPromise;
    loginPromise = (async () => {
      const base = await baseUrl();
      const body = new URLSearchParams({ key });
      const response = await request(`${base}/account/`, {
        method: 'POST',
        body,
        jar,
        fetchImpl,
        allowHost: allowFor(base),
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Origin: base,
          Referer: `${base}/login`,
        },
      });
      if (response.status !== 200 || /Invalid secret key/i.test(response.text)) {
        loggedIn = false;
        throw new HttpError('Anna\'s Archive rejected the secret key', 'auth', 401);
      }
      loggedIn = true;
      return true;
    })();
    try { return await loginPromise; } finally { loginPromise = null; }
  }

  function resetLogin() {
    loggedIn = false;
    jar.clear();
  }

  async function annasSearch(query, page = 1) {
    const base = await baseUrl();
    const url = new URL(`${base}/search`);
    url.searchParams.set('q', query);
    url.searchParams.set('ext', 'epub');
    if (page > 1) url.searchParams.set('page', String(page));

    const run = () => request(url.href, {
      jar,
      fetchImpl,
      allowHost: allowFor(base),
      headers: { Referer: `${base}/` },
    });

    const challenged = response => response.status === 403 || (response.status === 200 && response.text.length < 2000 && /DDoS-Guard|Checking your browser/i.test(response.text));
    let response = await run();
    if (challenged(response)) {
      resetLogin();
      await login().catch(() => false);
      response = await run();
    }
    if (challenged(response) || response.status !== 200) {
      throw new HttpError('Anna\'s Archive search is challenge-gated', 'challenge', response.status);
    }
    return parseAnnasResults(response.text, base).filter(result => result.format === 'epub');
  }

  async function libgenSearch(query) {
    const url = new URL(`${LIBGEN_BASE}/index.php`);
    url.searchParams.set('req', query);
    url.searchParams.set('fmt', 'epub');
    const response = await request(url.href, { allowHost: isLibgenHost, fetchImpl, headers: { Referer: `${LIBGEN_BASE}/` } });
    if (response.status !== 200) throw new HttpError(`LibGen search returned ${response.status}`, 'libgen', response.status);
    return parseLibgenResults(response.text, LIBGEN_BASE).filter(result => result.format === 'epub');
  }

  async function downloadBuffer(url, referer, fallbackName) {
    const response = await request(url, {
      fetchImpl,
      asBuffer: true,
      maxBytes: MAX_BYTES,
      allowHost: () => true,
      timeoutMs: 60_000,
      headers: referer ? { Referer: referer } : {},
    });
    if (response.status !== 200) throw new HttpError(`Download returned ${response.status}`, 'download', response.status);
    return { buffer: response.buffer, filename: filenameFrom(response, fallbackName), downloadUrl: response.url };
  }

  async function fastDownload(id, result) {
    if (!key) return null;
    const base = await baseUrl();
    for (let domainIndex = 0; domainIndex <= 2; domainIndex += 1) {
      for (let pathIndex = 0; pathIndex <= 1; pathIndex += 1) {
        const url = new URL(`${base}/dyn/api/fast_download.json`);
        url.searchParams.set('md5', id);
        url.searchParams.set('key', key);
        url.searchParams.set('path_index', String(pathIndex));
        url.searchParams.set('domain_index', String(domainIndex));
        const response = await request(url.href, { allowHost: allowFor(base), fetchImpl, headers: { Accept: 'application/json' } });
        let payload = null;
        try { payload = JSON.parse(response.text); } catch { /* not json */ }
        if (response.status === 401) throw new HttpError(payload?.error || 'Invalid key', 'auth', 401);
        if (response.status === 429) return { quotaExceeded: true, info: payload?.account_fast_download_info || null };
        if (response.status === 200 && payload?.download_url) {
          const downloaded = await downloadBuffer(payload.download_url, `${base}/fast_download/${id}`, result?.title || id);
          return { ...downloaded, via: 'fast', account: payload.account_fast_download_info || null };
        }
        if (response.status === 400 && /Invalid md5/i.test(payload?.error || '')) return null;
      }
    }
    return null;
  }

  async function slowDownload(id, result) {
    const base = await baseUrl();
    const page = await request(`${base}/slow_download/${id}/0/0`, { jar, allowHost: allowFor(base), fetchImpl });
    if (page.status !== 200) throw new HttpError(`Slow download page returned ${page.status}`, 'slow', page.status);
    const links = parsePartnerLinks(page.text, base);
    for (const link of links) {
      try {
        const downloaded = await downloadBuffer(link, page.url, result?.title || id);
        if (downloaded.buffer.byteLength > 1024) return { ...downloaded, via: 'slow' };
      } catch { /* try next partner */ }
    }
    throw new HttpError('No slow download partner link resolved', 'slow');
  }

  async function libgenDownload(id, result) {
    const page = await request(`${LIBGEN_BASE}/ads.php?md5=${id}`, { allowHost: isLibgenHost, fetchImpl, headers: { Referer: `${LIBGEN_BASE}/` } });
    if (page.status !== 200) throw new HttpError(`LibGen ads page returned ${page.status}`, 'libgen', page.status);
    const links = parsePartnerLinks(page.text, LIBGEN_BASE).filter(link => !/ads\.php|edition\.php/i.test(link));
    const preferred = links.sort((left, right) => Number(/get\.php|file\.php|\/main\//i.test(right)) - Number(/get\.php|file\.php|\/main\//i.test(left)));
    for (const link of preferred) {
      try {
        const downloaded = await downloadBuffer(link, page.url, result?.title || id);
        if (downloaded.buffer.byteLength > 1024) return { ...downloaded, via: 'libgen' };
      } catch { /* try next mirror */ }
    }
    throw new HttpError('No LibGen mirror link resolved', 'libgen');
  }

  return {
    id: 'annas-archive',
    async status() {
      let reachable = false;
      try { await baseUrl(); reachable = true; } catch { /* offline */ }
      return { configured: Boolean(key), loggedIn, reachable };
    },
    login,
    logout() { resetLogin(); },
    async search(query, { page = 1, fresh = false } = {}) {
      const trimmed = String(query || '').trim();
      if (!trimmed) return { source: 'none', results: [] };
      const cacheKey = `${trimmed.toLowerCase()}:${page}`;
      const cached = searchCache.get(cacheKey);
      if (!fresh && cached && Date.now() - cached.at < SEARCH_TTL_MS) return cached.value;

      let source = 'annas-archive';
      let results;
      try {
        if (key) await login().catch(() => false);
        results = await annasSearch(trimmed, page);
      } catch {
        source = 'libgen';
        results = await libgenSearch(trimmed);
      }
      const value = { source, results };
      searchCache.set(cacheKey, { at: Date.now(), value });
      return value;
    },
    findCached(md5Value) {
      for (const { value } of searchCache.values()) {
        const match = value.results.find(result => result.md5 === md5Value);
        if (match) return match;
      }
      return null;
    },
    async download(md5Value, result = null) {
      if (!/^[a-f0-9]{32}$/i.test(String(md5Value || ''))) throw new HttpError('A valid md5 is required', 'md5');
      const id = md5Value.toLowerCase();
      const meta = result || this.findCached(id) || null;

      let downloaded = null;
      if (key) {
        try { downloaded = await fastDownload(id, meta); } catch (error) { if (error.code === 'auth') resetLogin(); }
        if (downloaded?.quotaExceeded) downloaded = null;
      }
      if (!downloaded) {
        try { downloaded = await slowDownload(id, meta); }
        catch { downloaded = await libgenDownload(id, meta); }
      }

      const actual = md5(downloaded.buffer);
      if (actual !== id) throw new HttpError(`md5 mismatch: expected ${id}, got ${actual}`, 'verify');
      return {
        ...downloaded,
        md5: actual,
        sha256: sha256(downloaded.buffer),
        size: downloaded.buffer.byteLength,
      };
    },
  };
}
