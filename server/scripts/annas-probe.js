import os from 'node:os';
import path from 'node:path';
import { createAnnasProvider } from '@kindred/provider-annas-archive';

const dataDir = process.env.KINDRED_DATA_DIR || path.join(os.homedir(), '.kindred-probe');
const provider = createAnnasProvider({ dataDir, key: process.env.KINDRED_ANNAS_KEY || '' });

const query = process.argv.slice(2).join(' ') || 'dune';

console.log(`data dir: ${dataDir}`);
const status = await provider.status();
console.log('status:', status);

if (status.reachable) {
  try {
    await provider.login();
    console.log('login: ok');
  } catch (error) {
    console.log('login: failed —', error.message);
  }
}

const { source, results } = await provider.search(query);
console.log(`search via ${source}: ${results.length} result(s)`);
for (const result of results.slice(0, 5)) {
  console.log(`  ${result.md5}  ${result.format}  ${result.size ?? '?'}  ${result.title}`);
}

if (process.env.KINDRED_ANNAS_DOWNLOAD === '1' && results[0]) {
  const downloaded = await provider.download(results[0].md5, results[0]);
  console.log(`download: ${downloaded.via} ${downloaded.size} bytes ${downloaded.filename}`);
}
