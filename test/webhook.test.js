import { test } from 'node:test';
import assert from 'node:assert/strict';
import handler from '../src/webhooks/message.js';

// Minimal Express-style res double.
const makeRes = () => {
  const res = { statusCode: 200, body: null };
  res.status = (c) => { res.statusCode = c; return res; };
  res.send = (b) => { res.body = b; return res; };
  return res;
};

const readySock = { user: { id: 'bot' } };

test('rejects missing fields', () => {
  const res = makeRes();
  handler({ body: {} }, res, readySock, () => {});
  assert.equal(res.statusCode, 400);
});

test('rejects when socket not ready', () => {
  const res = makeRes();
  handler({ body: { phone: '628123456789', message: 'hi' } }, res, {}, () => {});
  assert.equal(res.statusCode, 500);
});

test('rejects too-short phone', () => {
  const res = makeRes();
  handler({ body: { phone: '123', message: 'hi' } }, res, readySock, () => {});
  assert.equal(res.statusCode, 400);
});

test('rejects too-long phone', () => {
  const res = makeRes();
  handler({ body: { phone: '1234567890123456', message: 'hi' } }, res, readySock, () => {});
  assert.equal(res.statusCode, 400);
});

test('queues normalized jid on valid input', () => {
  const res = makeRes();
  let queued = null;
  handler(
    { body: { phone: '+62 812-3456-789', message: 'hello' } },
    res,
    readySock,
    (jid, msg) => { queued = { jid, msg }; }
  );
  assert.equal(res.statusCode, 200);
  assert.equal(queued.jid, '628123456789@s.whatsapp.net');
  assert.equal(queued.msg.text, 'hello');
});
