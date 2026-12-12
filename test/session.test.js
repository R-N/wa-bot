import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ChatSessionManager } from '../src/session.js';
import { InMemoryRedis } from '../src/memory.js';

const BOT = 'bot@s.whatsapp.net';

// Build a manager backed by the in-memory store, skipping real Redis connect.
const mgr = () => {
  const m = new ChatSessionManager(BOT);
  m.client = new InMemoryRedis();
  return m;
};

const privMsg = (text, from = 'alice@s.whatsapp.net') => ({
  key: { remoteJid: from },
  message: { conversation: text },
});

const groupMsg = (text, { participant, mentioned = [] } = {}) => ({
  key: { remoteJid: 'group@g.us', participant },
  message: {
    extendedTextMessage: { text, contextInfo: { mentionedJid: mentioned } },
  },
});

test('extractMsg reads plain conversation', () => {
  const m = mgr();
  const { text, senderId, groupId } = m.extractMsg(privMsg('hi'));
  assert.equal(text, 'hi');
  assert.equal(senderId, 'alice@s.whatsapp.net');
  assert.equal(groupId, null);
});

test('extractMsg reads image caption', () => {
  const m = mgr();
  const msg = { key: { remoteJid: 'x@s.whatsapp.net' }, message: { imageMessage: { caption: 'cap' } } };
  assert.equal(m.extractMsg(msg).text, 'cap');
});

test('extractMsg unwraps ephemeral wrapper', () => {
  const m = mgr();
  const msg = {
    key: { remoteJid: 'x@s.whatsapp.net' },
    message: { ephemeralMessage: { message: { conversation: 'secret' } } },
  };
  assert.equal(m.extractMsg(msg).text, 'secret');
});

test('extractMsg groupId + mentions from group message', () => {
  const m = mgr();
  const { groupId, mentionedJidList, senderId } = m.extractMsg(
    groupMsg('yo', { participant: 'bob@s.whatsapp.net', mentioned: [BOT] })
  );
  assert.equal(groupId, 'group@g.us');
  assert.equal(senderId, 'bob@s.whatsapp.net');
  assert.deepEqual(mentionedJidList, [BOT]);
});

test('sessionKey differs for private vs group', () => {
  const m = mgr();
  assert.equal(m.sessionKey('alice', null), 'chat-session:private:alice');
  assert.equal(m.sessionKey('alice', 'g@g.us'), 'chat-session:g@g.us:alice');
});

test('isTalkingToMe: always true in private chat', async () => {
  const m = mgr();
  assert.equal(await m.isTalkingToMe(privMsg('hi')), true);
});

test('isTalkingToMe: group ignored unless tagged or active', async () => {
  const m = mgr();
  const untagged = groupMsg('hi', { participant: 'bob@s.whatsapp.net' });
  assert.equal(await m.isTalkingToMe(untagged), false);

  const tagged = groupMsg('hi @bot', { participant: 'bob@s.whatsapp.net', mentioned: [BOT] });
  assert.equal(await m.isTalkingToMe(tagged), true);
});

test('touchSession activates session so follow-up group msgs are answered', async () => {
  const m = mgr();
  const first = groupMsg('hi @bot', { participant: 'bob@s.whatsapp.net', mentioned: [BOT] });
  await m.touchSession(first);

  const followup = groupMsg('still talking', { participant: 'bob@s.whatsapp.net' });
  assert.ok(await m.isTalkingToMe(followup)); // truthy (exists() returns 1)
});

test('history records messages and round-trips', async () => {
  const m = mgr();
  await m.touchSession(privMsg('one'));
  await m.touchSession(privMsg('two'));
  const hist = await m.getChatHistory('alice@s.whatsapp.net', null);
  assert.equal(hist.length, 2);
  assert.equal(hist[0].message, 'one');
  assert.equal(hist[1].message, 'two');
});

test('history is capped at HISTORY_MAX', async () => {
  process.env.CHAT_HISTORY_MAX = '3'; // note: only affects fresh import; here we assert <= default
  const m = mgr();
  const key = m.sessionKey('alice', null);
  for (let i = 0; i < 80; i++) await m.appendHistory(key, 'alice', `m${i}`);
  const hist = await m.getChatHistory('alice', null);
  assert.ok(hist.length <= 50, `expected <= 50, got ${hist.length}`);
  // newest retained
  assert.equal(hist[hist.length - 1].message, 'm79');
});

test('touchSession skips empty text', async () => {
  const m = mgr();
  const empty = { key: { remoteJid: 'alice@s.whatsapp.net' }, message: {} };
  await m.touchSession(empty);
  const hist = await m.getChatHistory('alice@s.whatsapp.net', null);
  assert.equal(hist.length, 0);
});
