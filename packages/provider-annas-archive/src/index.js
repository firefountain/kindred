import crypto from 'node:crypto';
import path from 'node:path';
import { request, createCookieJar, HttpError } from './http.js';
import { createDomainResolver } from './domains.js';
import { parseAnnasResults, parseLibgenResults, parsePartnerLinks } from './parse.js';

const LIBGEN_BASES = ['https://libgen.li', 'https://libgen.la', 'https://libgen.vg'];
const SEARCH_TTL_MS = 30 * 60_000;
const MAX_BYTES = 1024 * 1024 * 1024;
const FORMATS = { all: ['epub', 'cbr', 'cbz'], books: ['epub'], comics: ['cbr', 'cbz'] };
const isComic = result => /^cb[rz]$/.test(result?.format || '');

function isAnnasHost(url) {
  return /(^|\.)annas-archive\.(gl|pk|gd|org)$/i.test(url.hostname);
}

function isLibgenHost(url) {
  return /(^|\.)libgen\.(li|la|vg)$/i.test(url.hostname);
}

function filenameFrom(response, fallback, extension = 'epub') {
  const disposition = response.headers.get('content-disposition') || '';
  const encoded = disposition.match(/filename\*=UTF-8''([^;]+)/i)?.[1];
  const plain = disposition.match(/filename="?([^";]+)"?/i)?.[1];
  const candidate = encoded ? decodeURIComponent(encoded) : plain;
  const base = candidate ? path.basename(candidate) : '';
  if (base && /\.(epub|cbr|cbz)$/i.test(base)) return base;
  const safe = String(fallback || 'book').replace(/[^\w \-.]+/g, '_').trim() || 'book';
  return safe.toLowerCase().endsWith(`.${extension}`) ? safe : `${safe}.${extension}`;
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
  let annasDownUntil = 0;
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

  async function annasSearch(query, page, formats) {
    const base = await baseUrl();
    const url = new URL(`${base}/search`);
    url.searchParams.set('q', query);
    for (const format of formats) url.searchParams.append('ext', format);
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
    if (/end of Anna.?s Archive|locked out of our servers/i.test(response.text)) {
      throw new HttpError('Anna\'s Archive is offline', 'offline', response.status);
    }
    return parseAnnasResults(response.text, base).filter(result => formats.includes(result.format));
  }

  async function libgenSearch(query, formats) {
    let lastError = null;
    for (const base of LIBGEN_BASES) {
      try {
        const url = new URL(`${base}/index.php`);
        url.searchParams.set('req', query);
        if (formats.length === 1) url.searchParams.set('fmt', formats[0]);
        const response = await request(url.href, { allowHost: isLibgenHost, fetchImpl, headers: { Referer: `${base}/` } });
        if (response.status !== 200 || !response.text.includes('ads.php?md5=')) throw new Error(`returned ${response.status}`);
        return parseLibgenResults(response.text, base).filter(result => formats.includes(result.format));
      } catch (error) { lastError = error; }
    }
    throw new HttpError(`LibGen search failed: ${lastError?.message || 'no mirror'}`, 'libgen');
  }

  async function downloadBuffer(url, referer, id, result) {
    const response = await request(url, {
      fetchImpl,
      asBuffer: true,
      maxBytes: MAX_BYTES,
      allowHost: () => true,
      timeoutMs: isComic(result) ? 900_000 : 60_000, // a comic can be hundreds of megabytes,
      headers: referer ? { Referer: referer } : {},
    });
    if (response.status !== 200) throw new HttpError(`Download returned ${response.status}`, 'download', response.status);
    return { buffer: response.buffer, filename: filenameFrom(response, result?.title || id, isComic(result) ? result.format : 'epub'), downloadUrl: response.url };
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
          const downloaded = await downloadBuffer(payload.download_url, `${base}/fast_download/${id}`, id, result);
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
        const downloaded = await downloadBuffer(link, page.url, id, result);
        if (downloaded.buffer.byteLength > 1024) return { ...downloaded, via: 'slow' };
      } catch { /* try next partner */ }
    }
    throw new HttpError('No slow download partner link resolved', 'slow');
  }

  async function libgenDownload(id, result) {
    let lastError = null;
    for (const base of LIBGEN_BASES) {
      try {
        const page = await request(`${base}/ads.php?md5=${id}`, { allowHost: isLibgenHost, fetchImpl, headers: { Referer: `${base}/` } });
        if (page.status !== 200) throw new Error(`ads page ${page.status}`);
        const links = parsePartnerLinks(page.text, base)
          .filter(link => !/ads\.php|edition\.php|randombook|annas-archive|libgen\.(pw|me)\/book/i.test(link) && !/\.(js|css|png|jpe?g|ico)$/i.test(link));
        const score = link => /\/get\.php/i.test(link) ? 3 : /\/file\.php/i.test(link) ? 2 : /\/main\//i.test(link) ? 1 : 0;
        const preferred = links.sort((left, right) => score(right) - score(left));
        for (const link of preferred) {
          try {
            const downloaded = await downloadBuffer(link, page.url, id, result);
            if (downloaded.buffer.byteLength <= 1024) continue;
            if (downloaded.buffer[0] === 0x3c && !/^\s*(<\?xml|<!DOCTYPE|<html)/i.test(downloaded.buffer.subarray(0, 8).toString('latin1'))) continue;
            if (/^(<\?xml|<!DOCTYPE|<html)/i.test(downloaded.buffer.subarray(0, 200).toString('latin1'))) continue;
            const digest = crypto.createHash('md5').update(downloaded.buffer).digest('hex');
            if (digest !== id) continue;
            return { ...downloaded, via: 'libgen' };
          } catch { /* try next mirror */ }
        }
      } catch (error) { lastError = error; }
    }
    throw new HttpError(`No LibGen mirror link resolved: ${lastError?.message || 'none'}`, 'libgen');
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
    async search(query, { page = 1, fresh = false, kind = 'all' } = {}) {
      const trimmed = String(query || '').trim();
      if (!trimmed) return { source: 'none', results: [] };
      const formats = FORMATS[kind] || FORMATS.all;
      const cacheKey = `${trimmed.toLowerCase()}:${page}:${kind}`;
      const cached = searchCache.get(cacheKey);
      if (!fresh && cached && Date.now() - cached.at < SEARCH_TTL_MS) return cached.value;

      let source = 'annas-archive';
      let results;
      try {
        if (key) await login().catch(() => false);
        results = await annasSearch(trimmed, page, formats);
        annasDownUntil = 0;
      } catch {
        annasDownUntil = Date.now() + 10 * 60_000;
        source = 'libgen';
        results = await libgenSearch(trimmed, formats);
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
      if (meta?.size > MAX_BYTES) throw new HttpError('This file is over 1 GB, which is more than Kindred can take in', 'too-large');

      let downloaded = null;
      const annasAlive = key && Date.now() > annasDownUntil;
      if (annasAlive) {
        try { downloaded = await fastDownload(id, meta); } catch (error) { if (error.code === 'auth') resetLogin(); }
        if (downloaded?.quotaExceeded) downloaded = null;
        if (!downloaded) {
          try { downloaded = await slowDownload(id, meta); } catch { /* fall through */ }
        }
      }
      if (!downloaded) downloaded = await libgenDownload(id, meta);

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
