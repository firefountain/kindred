import assert from 'node:assert/strict';
import test from 'node:test';
import { useLibrary } from '../src/composables/useLibrary.js';

function deferred() {
  let resolve; let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

test('a stale open cannot apply another library\'s items', async () => {
  const pending = {};
  const library = useLibrary({
    api: { openLibrary: id => { pending[id] = deferred(); return pending[id].promise; } },
  });

  const first = library.open('lib_a');
  const second = library.open('lib_b');
  pending.lib_b.resolve({ library: { id: 'lib_b' }, items: [{ id: 'b1' }] });
  await second;
  pending.lib_a.resolve({ library: { id: 'lib_a' }, items: [{ id: 'a1' }] });
  await first;

  assert.equal(library.activeLibraryId.value, 'lib_b');
  assert.deepEqual(library.items.value.map(item => item.id), ['b1']);
  assert.equal(library.loading.value, false);
});

test('loadLibraries surfaces a listLibraries failure', async () => {
  const library = useLibrary({ api: { listLibraries: async () => { throw new Error('offline'); } } });
  await library.loadLibraries();
  assert.match(library.loadError.value, /offline/);
});

test('a failed enrichment poll marks the job failed', async () => {
  const library = useLibrary({
    api: {
      startEnrichmentJob: async () => ({ job: { id: 'job_1', status: 'running', current: 0, total: 3 } }),
      getJob: async () => { throw new Error('server restarted'); },
    },
  });
  library.activeLibraryId.value = 'lib_a';
  await library.enrichMissing();
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(library.enrichmentJob.value.status, 'failed');
  assert.equal(library.enriching.value, false);
  assert.equal(library.scanMessage.value, 'server restarted');
});

test('scan uses its own flag and ignores repeat clicks', async () => {
  let calls = 0;
  const gate = deferred();
  const library = useLibrary({
    api: {
      scanKindle: () => { calls += 1; return gate.promise; },
      listLibraries: async () => ({ libraries: [{ id: 'lib_l', kind: 'local' }, { id: 'lib_k' }] }),
      openLibrary: async id => ({ library: { id }, items: [], device: { connected: false } }),
    },
  });
  const first = library.scan();
  library.scan();
  assert.equal(library.scanning.value, true);
  assert.equal(library.loading.value, false);
  gate.resolve({ library: { id: 'lib_k' }, items: [], device: { connected: true } });
  await first;
  assert.equal(calls, 1);
  assert.equal(library.scanning.value, false);
  assert.equal(library.activeLibraryId.value, 'lib_l');
});
