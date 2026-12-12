import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Downloaded things kept between restarts, one file each, oldest dropped first.
 * Losing any of it only costs another download, so failures are never raised.
 */
export function createDiskCache(directory, { maxBytes = 50 * 1024 * 1024 } = {}) {
  const fileFor = key => path.join(directory, crypto.createHash('sha256').update(key).digest('hex').slice(0, 40));
  let writes = 0;

  function files() {
    try {
      return fs.readdirSync(directory).map(name => {
        const file = path.join(directory, name);
        const { size, mtimeMs } = fs.statSync(file);
        return { file, size, mtimeMs };
      });
    } catch { return []; }
  }
  const size = () => files().reduce((sum, entry) => sum + entry.size, 0);

  function prune() {
    const entries = files().sort((a, b) => a.mtimeMs - b.mtimeMs);
    let total = entries.reduce((sum, entry) => sum + entry.size, 0);
    if (total <= maxBytes) return;
    for (const entry of entries) {
      if (total <= maxBytes * 0.8) break;
      fs.rmSync(entry.file, { force: true });
      total -= entry.size;
    }
  }

  /** { at, bytes }, or null. */
  function read(key) {
    try {
      const file = fileFor(key);
      return { at: fs.statSync(file).mtimeMs, bytes: fs.readFileSync(file) };
    } catch { return null; }
  }
  function write(key, bytes) {
    try {
      fs.mkdirSync(directory, { recursive: true });
      const temporary = `${fileFor(key)}.${crypto.randomUUID()}`;
      fs.writeFileSync(temporary, bytes, { mode: 0o600 });
      fs.renameSync(temporary, fileFor(key));
      writes += 1;
      if (writes % 50 === 1) prune();
    } catch { /* a full disk must not stop the app */ }
  }

  const parse = bytes => { try { return JSON.parse(bytes); } catch { return undefined; } };
  return {
    read, write, size,
    /** { at, value }, or null. */
    get(key) {
      const entry = read(key);
      const value = entry ? parse(entry.bytes) : undefined;
      return value === undefined ? null : { at: entry.at, value };
    },
    set: (key, value) => write(key, JSON.stringify(value)),
    values: () => files().map(({ file }) => { try { return parse(fs.readFileSync(file)); } catch { return undefined; } }).filter(value => value !== undefined),
    clear: () => fs.rmSync(directory, { recursive: true, force: true }),
  };
}
