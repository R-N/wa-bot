import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getTelegramStatus, runTelegram } from '../src/telegram.js';

const update = (id, type, text) => ({ update_id: id, message: { chat: { id: 7, type }, text } });

test('polls private messages, isolates history, and splits long replies without breaking emoji', async () => {
  const controller = new AbortController();
  const token = '123:isolated-test-token';
  const batches = [[update(40, 'group', 'ignore')], [update(41, 'private', '/start@test_helpdesk_bot intro')], [update(42, 'private', '  VPN?  ')]];
  const sent = [];
  const offsets = [];
  const text = 'a'.repeat(4095) + '🤖tail';
  await runTelegram({
    signal: controller.signal,
    readToken: async () => token,
    reply: async (id, question, deliveryId) => {
      assert.equal(id, '123-7@telegram');
      if (deliveryId === 41) {
        assert.equal(question, '/start');
        return { replies: ['Helpdesk /reset'], actions: [{ command: '/reset' }] };
      }
      assert.equal(question, 'VPN?');
      assert.equal(deliveryId, 42);
      return { replies: [text] };
    },
    call: async (key, method, data) => {
      assert.equal(key, token);
      if (method === 'getMe') return { id: 123, username: 'test_helpdesk_bot' };
      if (method === 'getUpdates') {
        offsets.push(data.offset);
        if (!batches.length) controller.abort();
        return batches.shift() || [];
      }
      assert.equal(method, 'sendMessage');
      assert.equal(data.chat_id, 7);
      sent.push(data);
    },
  });
  assert.deepEqual(offsets, [undefined, 41, 42, 43]);
  assert.deepEqual(getTelegramStatus(), { connection: 'connected', username: 'test_helpdesk_bot' });
  assert.match(sent[0].text, /Helpdesk.*\/reset/);
  assert.deepEqual(sent[0].reply_markup, {
    keyboard: [[{ text: '/reset' }]], resize_keyboard: true, one_time_keyboard: true,
  });
  assert.deepEqual(sent.slice(1).map(item => item.text), ['a'.repeat(4095), '🤖tail']);
});

test('a new bot token never reuses the previous bot offset or replies to stale updates', async () => {
  const controller = new AbortController();
  let current = '1:old';
  const polled = [];
  await runTelegram({
    signal: controller.signal,
    readToken: async () => current,
    reply: async () => assert.fail('stale update dispatched'),
    call: async (token, method, data) => {
      if (method === 'getMe') return { id: Number(token.split(':')[0]) };
      assert.equal(method, 'getUpdates');
      polled.push([token, data.offset]);
      if (polled.length === 1) return [update(7, 'group', 'ignore')];
      if (polled.length === 2) current = '2:new';
      else controller.abort();
      return [update(8, 'private', 'stale')];
    },
  });
  assert.deepEqual(polled, [['1:old', undefined], ['1:old', 8], ['2:new', undefined]]);
});
