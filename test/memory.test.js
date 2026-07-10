import { test } from 'node:test';
import assert from 'node:assert/strict';
import { InMemoryRedis } from '../src/memory.js';

test('exists reflects set/expiry', async () => {
  const r = new InMemoryRedis();
  assert.equal(await r.exists('k'), 0);
  await r.setEx('k', 100, 'v');
  assert.equal(await r.exists('k'), 1);
});

test('setEx expires after ttl', async () => {
  const r = new InMemoryRedis();
  await r.setEx('k', -1, 'v'); // already expired
  assert.equal(await r.exists('k'), 0);
});

test('rPush + lRange 0..-1 returns full list (Redis semantics)', async () => {
  const r = new InMemoryRedis();
  await r.rPush('list', 'a');
  await r.rPush('list', 'b');
  await r.rPush('list', 'c');
  assert.deepEqual(await r.lRange('list', 0, -1), ['a', 'b', 'c']);
});

test('lRange negative + inclusive stop', async () => {
  const r = new InMemoryRedis();
  for (const v of ['a', 'b', 'c', 'd']) await r.rPush('l', v);
  assert.deepEqual(await r.lRange('l', 1, 2), ['b', 'c']);
  assert.deepEqual(await r.lRange('l', -2, -1), ['c', 'd']);
  assert.deepEqual(await r.lRange('l', 0, 0), ['a']);
});

test('lTrim keeps last N via negative range', async () => {
  const r = new InMemoryRedis();
  for (const v of ['a', 'b', 'c', 'd', 'e']) await r.rPush('l', v);
  await r.lTrim('l', -3, -1);
  assert.deepEqual(await r.lRange('l', 0, -1), ['c', 'd', 'e']);
});

test('lTrim on missing key is a no-op', async () => {
  const r = new InMemoryRedis();
  await r.lTrim('nope', -3, -1);
  assert.deepEqual(await r.lRange('nope', 0, -1), []);
});

test('expire only affects existing keys', async () => {
  const r = new InMemoryRedis();
  await r.expire('ghost', 100);
  assert.equal(await r.exists('ghost'), 0);
  await r.setEx('k', 100, 'v');
  await r.expire('k', -1);
  assert.equal(await r.exists('k'), 0);
});
