import assert from 'node:assert/strict';
import test from 'node:test';
import AdmZip from 'adm-zip';
import { insertFrontPage } from '../src/index.js';

function tinyEpub() {
  const zip = new AdmZip();
  zip.addFile('META-INF/container.xml', Buffer.from('<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'));
  zip.addFile('OEBPS/content.opf', Buffer.from('<package xmlns="http://www.idpf.org/2007/opf" version="3.0"><metadata/><manifest><item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c1"/></spine></package>'));
  zip.addFile('OEBPS/c1.xhtml', Buffer.from('<html><body>hi</body></html>'));
  return zip.toBuffer();
}

test('puts a page first in the reading order, once', () => {
  const once = insertFrontPage(tinyEpub(), { body: '<h1>About</h1>' });
  const twice = insertFrontPage(once, { body: '<h1>About</h1>' });
  const opf = new AdmZip(twice).readAsText('OEBPS/content.opf');
  assert.match(opf, /<spine><itemref idref="kindred-card"\/><itemref idref="c1"\/><\/spine>/);
  assert.equal(opf.match(/kindred-card\.xhtml/g).length, 1);
  assert.match(new AdmZip(twice).readAsText('OEBPS/kindred-card.xhtml'), /<h1>About<\/h1>/);
});
