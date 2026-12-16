// The small files a Kindle keeps beside each book, in its .sdr folder: how far
// you are, how long it took, and what you highlighted. Only ever read.
export const SIDECAR = /\.(yjf|yjr|azw3f|azw3r|mbp1|mbs)$/i;
const SIGNATURE = '00000000001ab126';

/** Every named object in a file, wherever it is nested: Map of name to lists of values. */
export function readObjects(bytes) {
  const data = Buffer.from(bytes);
  const objects = new Map();
  if (data.subarray(0, 8).toString('hex') !== SIGNATURE) return objects;
  let at = 8;
  const take = size => { at += size; return at - size; };
  function string() {
    if (data.readInt8(take(1))) return '';
    const size = data.readUInt16BE(take(2));
    return data.toString('utf8', take(size), at);
  }
  const END = Symbol('end');
  function value(depth = 0) {
    const tag = data.readInt8(take(1));
    switch (tag) {
      case 0: return data.readInt8(take(1)) === 1;
      case 1: return data.readInt32BE(take(4));
      case 2: return Number(data.readBigInt64BE(take(8)));
      case 3: return string();
      case 4: return data.readDoubleBE(take(8));
      case 5: return data.readInt16BE(take(2));
      case 6: return data.readFloatBE(take(4));
      case 7: case 9: return data.readInt8(take(1));
      case -1: return END;
      case -2: {
        if (depth > 50) throw new Error('Nested too deeply');
        const name = string();
        const values = [];
        for (let entry = value(depth + 1); entry !== END; entry = value(depth + 1)) values.push(entry);
        objects.set(name, [...(objects.get(name) || []), values]);
        return null;
      }
      default: throw new Error(`Unknown value type ${tag}`);
    }
  }
  // Newer Kindles add things nobody has described; keep what came before them.
  try { while (at < data.length) value(); } catch { /* the rest is unreadable */ }
  return objects;
}

const EARLIEST = Date.UTC(2007, 10, 19); // the first Kindle
const isDate = time => time > EARLIEST && time < Date.now() + 86_400_000;
const positive = number => (Number.isFinite(number) && number > 0 ? number : null);
const share = number => (Number.isFinite(number) && number >= 0 && number <= 100 ? Math.min(1, number > 1.5 ? number / 100 : number) : null);

/** What the files of one book say, oldest file first. Null when they say nothing about reading. */
export function readSidecars(files) {
  const found = { percent: null, ms: null, words: null, lastReadAt: null, marks: [], times: [], positions: {} };
  for (const bytes of files) {
    const objects = readObjects(bytes);
    const last = name => objects.get(name)?.at(-1);
    const [, ms, words, percent] = last('timer.model') || [];
    if (positive(ms)) Object.assign(found, { ms, words: positive(words), percent: share(percent) });
    for (const name of ['lpr', 'fpr', 'updated_lpr', 'page.history.record']) {
      for (const values of objects.get(name) || []) found.times.push(...values.filter(isDate));
    }
    // Kept to compare with what the Kindle shows; not used for the percentage.
    for (const name of ['lpr', 'fpr', 'erl']) {
      const position = last(name)?.find(entry => typeof entry === 'string' && entry);
      if (position) found.positions[name] = position;
    }
    for (const [name, list] of objects) {
      if (!/^annotation\.personal\.(?!bookmark)/.test(name)) continue;
      for (const [start, end, created] of list) if (isDate(created)) found.marks.push({ id: `${name}|${start}|${end}`, at: created });
    }
  }
  found.marks = [...new Map(found.marks.map(mark => [mark.id, mark.at])).values()];
  found.times = [...new Set([...found.times, ...found.marks])];
  found.lastReadAt = found.times.length ? Math.max(...found.times) : null;
  return found.ms || found.lastReadAt ? found : null;
}
