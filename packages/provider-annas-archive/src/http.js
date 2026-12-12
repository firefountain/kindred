import fs from 'node:fs';
import path from 'node:path';

const PRIVATE_HOST = /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|0\.0\.0\.0)|\.local$/i;

export const DEFAULT_HEADERS = Object.freeze({
  'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
  'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'en-US,en;q=0.9',
});

export class HttpError extends Error {
  constructor(message, code, status = 0) {
    super(message);
    this.name = 'HttpError';
    this.code = code;
    this.status = status;
  }
}

export function isPrivateHost(hostname = '') {
  return PRIVATE_HOST.test(String(hostname));
}

export function createCookieJar(file) {
  const store = new Map();
  let loaded = false;

  function load() {
    if (loaded || !file) return;
    loaded = true;
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
      for (const [host, cookies] of Object.entries(raw || {})) store.set(host, { ...cookies });
    } catch { /* first run */ }
  }

  function save() {
    if (!file) return;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const object = {};
    for (const [host, cookies] of store.entries()) {
      if (Object.keys(cookies).length) object[host] = cookies;
    }
    fs.writeFileSync(file, JSON.stringify(object, null, 2), { mode: 0o600 });
    try { fs.chmodSync(file, 0o600); } catch { /* best effort */ }
  }

  function hostKey(url) {
    return new URL(url).hostname;
  }

  return {
    header(url) {
      load();
      const cookies = store.get(hostKey(url));
      if (!cookies) return '';
      return Object.entries(cookies).map(([name, value]) => `${name}=${value}`).join('; ');
    },
    capture(url, headers) {
      load();
      const list = typeof headers.getSetCookie === 'function'
        ? headers.getSetCookie()
        : [headers.get('set-cookie')].filter(Boolean);
      if (!list.length) return;
      const host = hostKey(url);
      const cookies = store.get(host) || {};
      for (const line of list) {
        const pair = String(line).split(';', 1)[0];
        const index = pair.indexOf('=');
        if (index <= 0) continue;
        const name = pair.slice(0, index).trim();
        const value = pair.slice(index + 1).trim();
        if (/expires=Thu, 01 Jan 1970/i.test(line) || value === '') delete cookies[name];
        else cookies[name] = value;
      }
      if (Object.keys(cookies).length) store.set(host, cookies);
      save();
    },
    clear() {
      store.clear();
      save();
    },
  };
}

async function readLimited(response, maxBytes) {
  if (!maxBytes) return Buffer.from(await response.arrayBuffer());
  const declared = Number(response.headers.get('content-length') || 0);
  if (declared && declared > maxBytes) throw new HttpError(`Response exceeds ${maxBytes} bytes`, 'too-large', response.status);
  if (!response.body) return Buffer.from(await response.arrayBuffer());
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new HttpError(`Response exceeds ${maxBytes} bytes`, 'too-large', response.status);
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks);
}

export async function request(url, options = {}) {
  const {
    headers = {},
    body: initialBody,
    jar,
    fetchImpl = globalThis.fetch,
    maxRedirects = 6,
    maxBytes = 0,
    timeoutMs = 20_000,
    allowHost = () => true,
    asBuffer = false,
  } = options;
  let method = options.method || 'GET';
  let body = initialBody;

  let current = new URL(url);
  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    if (!/^https?:$/.test(current.protocol)) throw new HttpError(`Unsupported protocol ${current.protocol}`, 'protocol');
    if (isPrivateHost(current.hostname)) throw new HttpError(`Private host ${current.hostname}`, 'private-host');
    if (!allowHost(current)) throw new HttpError(`Host not allowed: ${current.hostname}`, 'not-allowed-host');

    const cookie = jar?.header(current.href);
    const response = await fetchImpl(current, {
      method,
      body,
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
      headers: {
        ...DEFAULT_HEADERS,
        ...(cookie ? { Cookie: cookie } : {}),
        ...headers,
      },
    });
    jar?.capture(current.href, response.headers);

    const location = response.headers.get('location');
    if (response.status >= 300 && response.status < 400 && location) {
      current = new URL(location, current);
      if (response.status === 303 || ((response.status === 301 || response.status === 302) && method === 'POST')) {
        method = 'GET';
        body = undefined;
      }
      continue;
    }

    if (asBuffer) {
      const buffer = await readLimited(response, maxBytes);
      return { status: response.status, headers: response.headers, buffer, url: current.href };
    }
    const text = await response.text();
    return { status: response.status, headers: response.headers, text, url: current.href };
  }
  throw new HttpError('Too many redirects', 'redirect-limit');
}
