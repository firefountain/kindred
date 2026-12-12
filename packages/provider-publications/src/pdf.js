// Minimal image-only PDF writer. Each page is a JPEG XObject with no re-encode,
// so a scanned newspaper issue becomes a fixed-layout PDF the Kindle can show.

export function jpegSize(bytes) {
  let index = 2;
  while (index < bytes.length) {
    if (bytes[index] !== 0xff) { index += 1; continue; }
    const marker = bytes[index + 1];
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return {
        height: bytes.readUInt16BE(index + 5),
        width: bytes.readUInt16BE(index + 7),
      };
    }
    const length = bytes.readUInt16BE(index + 2);
    index += 2 + length;
  }
  throw new Error('Could not read JPEG dimensions');
}

export function imagesToPdf(images) {
  const objects = [];
  const add = content => {
    objects.push(content);
    return objects.length;
  };

  const catalog = add(null);
  const pages = add(null);
  const pageIds = [];
  const chunks = [];

  for (const image of images) {
    const imageId = add({ image });
    const content = Buffer.from(`q\n${image.width} 0 0 ${image.height} 0 0 cm\n/Im0 Do\nQ\n`, 'utf8');
    const contentId = add(content);
    const pageId = add({ page: { parent: pages, imageId, contentId, width: image.width, height: image.height } });
    pageIds.push(pageId);
  }

  objects[catalog - 1] = Buffer.from(`<< /Type /Catalog /Pages ${pages} 0 R >>`);
  objects[pages - 1] = Buffer.from(`<< /Type /Pages /Count ${pageIds.length} /Kids [${pageIds.map(id => `${id} 0 R`).join(' ')}] >>`);

  for (let index = 0; index < objects.length; index += 1) {
    const object = objects[index];
    const id = index + 1;
    if (Buffer.isBuffer(object)) {
      chunks.push(Buffer.from(`${id} 0 obj\n`), object, Buffer.from('\nendobj\n'));
    } else if (object?.image) {
      chunks.push(Buffer.from(`${id} 0 obj\n<< /Type /XObject /Subtype /Image /Width ${object.image.width} /Height ${object.image.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${object.image.bytes.length} >>\nstream\n`));
      chunks.push(object.image.bytes);
      chunks.push(Buffer.from('\nendstream\nendobj\n'));
    } else {
      const { page } = object;
      chunks.push(Buffer.from(`${id} 0 obj\n<< /Type /Page /Parent ${page.parent} 0 R /MediaBox [0 0 ${page.width} ${page.height}] /Resources << /XObject << /Im0 ${page.imageId} 0 R >> >> /Contents ${page.contentId} 0 R >>\nendobj\n`));
    }
  }

  const header = Buffer.from('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n', 'binary');
  const body = Buffer.concat(chunks);
  const offsets = [];
  let offset = header.length;
  const bodyText = body.toString('binary');
  const marker = /^(\d+) 0 obj$/gm;
  let match;
  while ((match = marker.exec(bodyText))) {
    offsets[Number(match[1])] = offset + match.index;
  }
  offset += body.length;

  const xref = [`xref\n0 ${objects.length + 1}\n`, '0000000000 65535 f \n'];
  for (let id = 1; id <= objects.length; id += 1) {
    xref.push(`${String(offsets[id] || 0).padStart(10, '0')} 00000 n \n`);
  }
  const trailer = Buffer.from(`${xref.join('')}trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${offset}\n%%EOF\n`, 'binary');
  return Buffer.concat([header, body, trailer]);
}
