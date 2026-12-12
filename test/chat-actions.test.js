import assert from 'node:assert/strict';
import { test } from 'node:test';
import { respondToChat } from '../src/chat-actions.js';
import { ChatSessionManager } from '../src/session.js';
import { InMemoryRedis } from '../src/memory.js';

const senderId = 'test@telegram';
const groupId = null;

function fixture() {
  const sessionManager = new ChatSessionManager(null);
  sessionManager.client = new InMemoryRedis();
  const delivered = [];
  let generated = 0;
  const send = text => respondToChat({
    text, senderId, groupId, sessionManager,
    msg: { key: { remoteJid: senderId }, message: { conversation: text } },
    deliver: async reply => delivered.push(reply),
    ask: async queueReply => { generated++; await queueReply({ text: 'Model answer' }); },
    settings: { exact_replies: [{ trigger: 'Jam buka?', reply: 'Senin–Jumat' }] },
  });
  return { sessionManager, send, delivered, generated: () => generated };
}

test('shared help has a command fallback and reset clears only this conversation without adding control text', async () => {
  const { sessionManager, send, delivered, generated } = fixture();
  const other = sessionManager.sessionKey('other@telegram', null);
  await sessionManager.appendHistory(other, 'other@telegram', 'keep');
  await send('VPN?');
  await send('/help');
  assert.equal(generated(), 1);
  assert.match(delivered[1].text, /\/reset/);
  assert.equal(delivered[1].actions[0].command, '/reset');
  assert.deepEqual((await sessionManager.getChatHistory(senderId, groupId)).map(row => row.message), ['VPN?', 'Model answer']);
  await send('/reset');
  assert.deepEqual(await sessionManager.getChatHistory(senderId, groupId), []);
  assert.deepEqual((await sessionManager.getChatHistory('other@telegram', null)).map(row => row.message), ['keep']);
});

test('normalized whole-message exact replies bypass generation, not partial matches', async () => {
  const { send, delivered, generated } = fixture();
  await send('　Ｊａｍ ｂｕｋａ？ ');
  assert.equal(delivered[0].text, 'Senin–Jumat');
  assert.equal(generated(), 0);
  await send('Tolong, jam buka?');
  assert.equal(generated(), 1);
});

test('concurrent claims accept one delivery per conversation and do not collide across channels', async () => {
  const { sessionManager } = fixture();
  const claims = await Promise.all(Array.from({ length: 12 }, () => sessionManager.claimMessage(senderId, groupId, 1)));
  assert.equal(claims.filter(Boolean).length, 1);
  assert.equal(await sessionManager.claimMessage('test@s.whatsapp.net', null, 1), true);
  assert.equal(await sessionManager.claimMessage(senderId, groupId, 1), false);
});

test('same-conversation work is ordered while another conversation can proceed', async () => {
  const { sessionManager } = fixture();
  const order = [];
  let release;
  const paused = new Promise(resolve => { release = resolve; });
  const first = sessionManager.inOrder(senderId, groupId, async () => { await paused; order.push('first'); });
  const second = sessionManager.inOrder(senderId, groupId, () => order.push('second'));
  await sessionManager.inOrder('other@telegram', null, () => order.push('other'));
  assert.deepEqual(order, ['other']);
  release();
  await Promise.all([first, second]);
  assert.deepEqual(order, ['other', 'first', 'second']);
});
