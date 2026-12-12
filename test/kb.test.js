import assert from 'node:assert/strict';
import { test } from 'node:test';
import { KnowledgeBaseEngine } from '../src/kb/engine.js';

function fixture() {
  let docs = [
    { id: 'vpn', keys: ['VPN-E42', 'reset VPN kantor', 'VPN-E42'] },
    { id: 'payroll', keys: ['payroll', 'akses slip gaji'] },
    { id: 'empty', keys: ['kosong'] },
  ];
  const indexed = new Map();
  const fetched = [];
  const embedded = [];
  const engine = Object.assign(Object.create(KnowledgeBaseEngine.prototype), {
    collectionName: 'fixture',
    kb: {
      ensureLogin: async () => {},
      listDocs: async () => docs,
      getDocument: async id => {
        fetched.push(id);
        return { content: id === 'empty' ? ' ' : `Petunjuk ${id}` };
      },
    },
  });
  let exists = false;
  let scores = {};
  const group = (id, score) => ({ id, hits: [{ score }] });
  engine.model = async text => {
    embedded.push(text);
    return { data: [1] };
  };
  engine.qclient = {
    collectionExists: async () => ({ exists }),
    createCollection: async () => { exists = true; },
    scroll: async (_, { offset = 0 }) => {
      const ids = [...indexed.keys()];
      return { points: [{ id: ids[offset] }].filter(({ id }) => id), next_page_offset: ids.length > offset + 1 ? offset + 1 : null };
    },
    upsert: async (_, { points }) => { for (const { id, payload } of points) indexed.set(id, payload); },
    delete: async (_, { points }) => { for (const id of points) indexed.delete(id); },
    searchPointGroups: async () => ({ groups: Object.entries(scores).map(([id, score]) => group(id, score)) }),
  };
  return { engine, indexed, fetched, embedded, setDocs: value => { docs = value; }, setScores: value => { scores = value; } };
}

test('startup sync retains unchanged vectors and removes renamed and deleted search phrases', async () => {
  const { engine, indexed, embedded, setDocs } = fixture();
  await engine.init();
  assert.deepEqual(embedded, ['VPN-E42', 'reset VPN kantor', 'payroll', 'akses slip gaji', 'kosong']);
  embedded.length = 0;
  setDocs([{ id: 'vpn', keys: ['VPN-E42', 'panduan VPN'] }]);
  await engine.init();
  assert.deepEqual(embedded, ['panduan VPN']);
  assert.deepEqual([...indexed.values()].map(({ key }) => key), ['VPN-E42', 'panduan VPN']);
  setDocs([{ id: 'vpn', keys: 'not a catalog' }]);
  await assert.rejects(engine.init(), /search phrases must be an array/);
  assert.deepEqual([...indexed.values()].map(({ key }) => key), ['VPN-E42', 'panduan VPN']);
  setDocs([]);
  await engine.init();
  assert.equal(indexed.size, 0);
});

test('original chat text can promote a dense runner-up without fetching unused articles', async () => {
  const { engine, fetched, setScores } = fixture();
  await engine.init();
  setScores({ payroll: 0.85, vpn: 0.71 });
  assert.equal((await engine.query('akses akun', 'Tolong VPN-E42')).evidence.id, 'payroll');
  const result = await engine.query('akses akun', 'Tolong VPN-E42', { hybrid: true });
  assert.deepEqual(result.evidence, { id: 'vpn', rank: 1, denseRank: 2, denseScore: 0.71, lexicalRank: 1 });
  assert.deepEqual(fetched, ['payroll', 'vpn']);
});

test('weak candidates abstain, exact keys can stand alone, and blank evidence is skipped', async () => {
  const { engine, fetched, setScores } = fixture();
  await engine.init();
  const options = { hybrid: true };
  setScores({ vpn: 0.5 });
  assert.equal(await engine.query('masalah baru', 'reset printer rusak', options), null);
  assert.deepEqual(fetched, []);
  assert.equal((await engine.query('akun', 'payroll', options)).evidence.id, 'payroll');
  setScores({ empty: 0.99, vpn: 0.8 });
  assert.equal((await engine.query('reset jaringan', 'tolong', options)).evidence.rank, 2);
  assert.deepEqual(fetched, ['payroll', 'empty', 'vpn']);
});
