import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';

const MAX_BYTES = 8 * 1024 * 1024;
// As gentle on each site as a browser is.
const agents = { 'http:': new http.Agent({ maxSockets: 6 }), 'https:': new https.Agent({ maxSockets: 6 }) };
const TYPES = [['ffd8ff', 'image/jpeg'], ['89504e47', 'image/png'], ['47494638', 'image/gif'], ['52494646', 'image/webp']];

// Any web page can make a browser ask this address for a picture, so it must
// never be a way to reach the computer itself or other devices on its network.
const inside = new net.BlockList();
for (const [address, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 3]]) inside.addSubnet(address, bits, 'ipv4');
export function isPublicAddress(address) {
  if (net.isIPv4(address)) return !inside.check(address, 'ipv4');
  // Ordinary internet IPv6 addresses all start with 2 or 3. 2002: and 64:ff9b: can wrap an inside one.
  return net.isIPv6(address) && /^[23][0-9a-f]{3}:/i.test(address) && !/^2002:/i.test(address);
}
// Checked where the connection is made, so a name cannot change its answer in between.
function publicLookup(hostname, options, callback) {
  dns.lookup(hostname, { ...options, all: true }, (error, addresses = []) => {
    if (error) return callback(error);
    const allowed = addresses.filter(entry => isPublicAddress(entry.address));
    if (!allowed.length) return callback(new Error('Not a public address'));
    return options.all ? callback(null, allowed) : callback(null, allowed[0].address, allowed[0].family);
  });
}

export function imageType(bytes) {
  const type = TYPES.find(([start]) => bytes.subarray(0, 4).toString('hex').startsWith(start))?.[1];
  // Open Library answers a missing cover with a tiny blank picture.
  return bytes.length > 200 ? type || '' : '';
}

export function downloadCover(address, redirects = 4) {
  return new Promise((resolve, reject) => {
    const url = new URL(address);
    const host = url.hostname.replace(/^\[|\]$/g, '');
    if (!['http:', 'https:'].includes(url.protocol) || url.username || (net.isIP(host) && !isPublicAddress(host))) throw new Error('Not a public address');
    const request = (url.protocol === 'https:' ? https : http).get(url, { agent: agents[url.protocol], lookup: publicLookup, signal: AbortSignal.timeout(60_000), headers: { Accept: 'image/*', 'User-Agent': 'Kindred' } }, response => {
      const { statusCode, headers } = response;
      if (statusCode >= 300 && statusCode < 400 && headers.location && redirects > 0) {
        response.destroy();
        return resolve(Promise.resolve().then(() => downloadCover(new URL(headers.location, url).href, redirects - 1)));
      }
      if (statusCode !== 200) { response.destroy(); return reject(new Error(`Cover returned ${statusCode}`)); }
      const chunks = [];
      let size = 0;
      response.on('data', chunk => {
        size += chunk.length;
        if (size > MAX_BYTES) request.destroy(new Error('Cover is too large'));
        else chunks.push(chunk);
      });
      response.on('end', () => resolve(Buffer.concat(chunks)));
      return response.on('error', reject);
    });
    request.on('error', reject);
  });
}

/**
 * GET ?url=: the picture if it is on disk, otherwise an immediate 404 while it is
 * downloaded for next time. Never waits: browsers allow six requests at a time to
 * one address, so a page of slow covers would hold up everything else.
 */
export function createCoverHandler(cache, download = downloadCover) {
  const underway = new Set();
  async function keep(url) {
    if (underway.has(url)) return;
    underway.add(url);
    try {
      const bytes = await download(url);
      if (imageType(bytes)) cache.write(url, bytes);
    } catch { /* asked for again the next time it is shown */ }
    finally { underway.delete(url); }
  }
  return (req, res) => {
    const url = String(req.query.url || '');
    if (url.length > 2000 || !URL.canParse(url)) return res.status(400).json({ error: 'A cover address is required' });
    const bytes = cache.read(url)?.bytes;
    if (!bytes) {
      keep(url);
      return res.status(404).set('Cache-Control', 'no-store').json({ error: 'Cover not saved yet' });
    }
    res.set({ 'Content-Type': imageType(bytes), 'Cache-Control': 'private, max-age=2592000, immutable', 'X-Content-Type-Options': 'nosniff' });
    return res.send(bytes);
  };
}
