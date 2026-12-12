import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { KnowledgeBaseEngine } from '../src/kb/engine.js';

const secret = 'local-signed-preview-regression-only';

test('cold signed index starts with unset credentials, and concurrent refreshes share one run', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'helpdesk-rag-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  process.env.HELPDESK_SETTINGS_FILE = join(directory, 'settings.json');
  process.env.WEBHOOK_SECRET = secret;
  process.env.KB_PROVIDER = 'docmost';
  process.env.LLM_QUERY_ROLE_FILE = fileURLToPath(new URL('../assets/roles/query.txt', import.meta.url));
  process.env.LLM_REPLY_ROLE_FILE = fileURLToPath(new URL('../assets/roles/reply.txt', import.meta.url));
  delete process.env.DOCMOST_EMAIL;
  delete process.env.DOCMOST_PASSWORD;
  let syncs = 0;
  let release;
  const paused = new Promise(resolve => { release = resolve; });
  t.after(release);
  t.mock.method(KnowledgeBaseEngine.prototype, 'init', async update => {
    syncs++;
    update({ documents: 1, phrases: 1, processed: 0, total: 1 });
    await paused;
    update({ processed: 1 });
  });
  const { createServer } = await import('../src/server.js');
  const { loadIndex } = await import('../src/handlers/messages/llm.js');
  const app = await createServer(() => null, () => assert.fail('Admin requests must not deliver messages'));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.close(); server.closeAllConnections(); });
  function request(path, fields, signed = true) {
    const body = JSON.stringify(fields);
    const headers = { 'Content-Type': 'application/json' };
    if (signed) headers['X-Signature'] = createHmac('sha256', secret).update(body).digest('base64');
    return fetch(`http://127.0.0.1:${server.address().port}/${path}`, { method: 'POST', headers, body });
  }
  assert.equal((await request('rag-preview', { text: 'VPN-E42' }, false)).status, 403);
  const first = await request('kb-index', {});
  assert.equal(first.status, 200);
  assert.equal((await first.json()).state, 'indexing');
  assert.equal((await (await request('kb-index', { refresh: true })).json()).state, 'indexing');
  assert.equal(syncs, 1);
  release();
  await loadIndex();
  const ready = await (await request('kb-index', {})).json();
  assert.equal(ready.state, 'ready');
  assert.equal(ready.processed, 1);
});
