import crypto from 'node:crypto';
import cors from 'cors';

// Kindred has no user accounts: anything that can reach the API can drive the
// Kindle. Keep it on loopback by default, accept browser requests only from
// the Kindred web app's origins, and optionally require a bearer token.

export const DEFAULT_HOST = '127.0.0.1';
export const DEFAULT_ALLOWED_ORIGINS = Object.freeze(['http://localhost:4310', 'http://127.0.0.1:4310']);
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);

function list(value) {
  return String(value || '').split(',').map(entry => entry.trim()).filter(Boolean);
}

function normalizeOrigin(value) {
  try {
    return new URL(value).origin;
  } catch {
    return String(value).replace(/\/+$/, '');
  }
}

export function securityConfig(env = process.env) {
  const configured = list(env.KINDRED_ALLOWED_ORIGINS);
  return {
    host: String(env.KINDRED_HOST || '').trim() || DEFAULT_HOST,
    allowedOrigins: new Set((configured.length ? configured : DEFAULT_ALLOWED_ORIGINS).map(normalizeOrigin)),
    apiToken: String(env.KINDRED_API_TOKEN || ''),
  };
}

function hostnameOf(hostHeader = '') {
  const value = String(hostHeader).trim().toLowerCase();
  if (value.startsWith('[')) return value.slice(1, value.indexOf(']'));
  return value.replace(/:\d+$/, '');
}

function tokenMatches(expected, header = '') {
  const match = /^Bearer\s+(.+)$/i.exec(String(header));
  if (!match) return false;
  const given = crypto.createHash('sha256').update(match[1].trim()).digest();
  const wanted = crypto.createHash('sha256').update(expected).digest();
  return crypto.timingSafeEqual(given, wanted);
}

export function createSecurityMiddleware(config = securityConfig()) {
  const { allowedOrigins, apiToken } = config;
  const loopbackOnly = LOOPBACK_HOSTS.has(hostnameOf(config.host));
  const allowedHostnames = new Set([...LOOPBACK_HOSTS, ...[...allowedOrigins].map(origin => {
    try { return new URL(origin).hostname.replace(/^\[|\]$/g, '').toLowerCase(); } catch { return ''; }
  }).filter(Boolean)]);

  // DNS rebinding: a hostile page whose name resolves to 127.0.0.1 is
  // "same-origin" with itself and sends no foreign Origin on GETs. While
  // bound to loopback, only answer requests addressed to a loopback name.
  function hostGuard(req, res, next) {
    if (!loopbackOnly || !req.headers.host) return next();
    if (allowedHostnames.has(hostnameOf(req.headers.host))) return next();
    return res.status(403).json({ error: 'Host not allowed' });
  }

  const corsMiddleware = cors({
    origin(origin, callback) {
      callback(null, !origin || allowedOrigins.has(normalizeOrigin(origin)));
    },
  });

  // Multipart and form POSTs are "simple" requests: the browser sends them
  // without a CORS preflight, so CORS alone cannot stop a cross-site upload.
  // Requests without an Origin (curl, scripts) are not browser cross-site
  // requests and stay allowed.
  function originGuard(req, res, next) {
    if (SAFE_METHODS.has(req.method)) return next();
    const origin = req.headers.origin;
    if (!origin || allowedOrigins.has(normalizeOrigin(origin))) return next();
    return res.status(403).json({ error: 'Origin not allowed' });
  }

  function tokenGuard(req, res, next) {
    if (!apiToken || req.method === 'OPTIONS') return next();
    if (!req.path.startsWith('/api/') && req.path !== '/api') return next();
    if (tokenMatches(apiToken, req.headers.authorization)) return next();
    res.set('WWW-Authenticate', 'Bearer realm="kindred"');
    return res.status(401).json({ error: 'A valid API token is required' });
  }

  return [hostGuard, corsMiddleware, originGuard, tokenGuard];
}
