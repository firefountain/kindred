// ISBN helpers. Kept in sync with @kindred/metadata-core (epub-core has no
// workspace dependency on it); test/isbn.test.js asserts the two agree.

export function isValidIsbn10(value) {
  const candidate = String(value ?? '').toUpperCase();
  if (!/^\d{9}[\dX]$/.test(candidate)) return false;
  let sum = 0;
  for (let index = 0; index < 10; index += 1) {
    const digit = candidate[index] === 'X' ? 10 : Number(candidate[index]);
    sum += digit * (10 - index);
  }
  return sum % 11 === 0;
}

export function isValidIsbn13(value) {
  const candidate = String(value ?? '');
  if (!/^97[89]\d{10}$/.test(candidate)) return false;
  let sum = 0;
  for (let index = 0; index < 13; index += 1) {
    sum += Number(candidate[index]) * (index % 2 ? 3 : 1);
  }
  return sum % 10 === 0;
}

/** Strip separators; return a checksum-valid ISBN-10/13 (uppercase X) or ''. */
export function normalizeIsbn(value) {
  const candidate = String(value ?? '').replace(/[^0-9X]/gi, '').toUpperCase();
  if (candidate.length === 10) return isValidIsbn10(candidate) ? candidate : '';
  if (candidate.length === 13) return isValidIsbn13(candidate) ? candidate : '';
  return '';
}

/** Convert a valid ISBN-10 to its ISBN-13 (978 prefix); '' when invalid. */
export function isbn10To13(value) {
  const isbn10 = normalizeIsbn(value);
  if (isbn10.length !== 10) return '';
  const body = `978${isbn10.slice(0, 9)}`;
  let sum = 0;
  for (let index = 0; index < 12; index += 1) {
    sum += Number(body[index]) * (index % 2 ? 3 : 1);
  }
  return `${body}${(10 - (sum % 10)) % 10}`;
}
