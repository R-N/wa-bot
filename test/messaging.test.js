import { test } from 'node:test';
import assert from 'node:assert/strict';
import { delayNoise, createMessagingHelpers } from '../src/messaging.js';

test('delayNoise stays within [mean-noise, mean+noise] for fractional noise', () => {
  const mean = 1000;
  const frac = 0.25; // -> +/- 250
  for (let i = 0; i < 1000; i++) {
    const d = delayNoise(mean, frac);
    assert.ok(d >= 750 && d <= 1250, `out of range: ${d}`);
  }
});

test('delayNoise never returns negative', () => {
  for (let i = 0; i < 1000; i++) {
    assert.ok(delayNoise(100, 5) >= 0);
  }
});

const fakeSock = () => {
  const sent = [];
  return {
    sent,
    user: { id: 'bot' },
    presenceSubscribe: async () => {},
    sendPresenceUpdate: async () => {},
    sendMessage: async (jid, msg) => {
      if (msg.text === 'boom') throw new Error('send failed');
      sent.push({ jid, msg });
    },
  };
};

test('queue delivers messages in order', async () => {
  const sock = fakeSock();
  const { queueMessage } = createMessagingHelpers(() => sock);
  queueMessage('a@s.whatsapp.net', { text: 'one' });
  queueMessage('b@s.whatsapp.net', { text: 'two' });

  // Wait for the serial queue (typing delays ~ up to 3.5s/message) to drain.
  await new Promise((r) => setTimeout(r, 8000));

  assert.deepEqual(
    sock.sent.map((s) => s.msg.text),
    ['one', 'two']
  );
});

test('a failing send does not deadlock the queue', async () => {
  const sock = fakeSock();
  const { queueMessage } = createMessagingHelpers(() => sock);
  queueMessage('a@s.whatsapp.net', { text: 'boom' }); // throws
  queueMessage('b@s.whatsapp.net', { text: 'after' }); // must still go out

  await new Promise((r) => setTimeout(r, 8000));

  assert.deepEqual(
    sock.sent.map((s) => s.msg.text),
    ['after']
  );
});

test('skips send when socket not ready', async () => {
  const { queueMessage } = createMessagingHelpers(() => null);
  // Should not throw despite no socket.
  queueMessage('a@s.whatsapp.net', { text: 'x' });
  await new Promise((r) => setTimeout(r, 100));
  assert.ok(true);
});
