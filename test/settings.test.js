import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { readSettings } from '../src/settings.js';
import { getWhatsAppStatus, updateWhatsAppStatus } from '../src/whatsapp-state.js';

test('settings use deployment defaults before save and take effect without restart', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'helpdesk-settings-'));
  const original = process.env.HELPDESK_SETTINGS_FILE;
  const file = path.join(dir, 'settings.json');
  process.env.HELPDESK_SETTINGS_FILE = file;
  try {
    const defaults = await readSettings();
    assert.equal(defaults.whatsapp_replies, true);
    assert.equal(defaults.reply_model, null);
    const changed = { ...defaults, query_model: 'query.gguf', reply_model: 'reply.gguf', retrieval_mode: 'hybrid', whatsapp_replies: false };
    await writeFile(file, JSON.stringify(changed));
    assert.deepEqual(await readSettings(), changed);
  } finally {
    if (original === undefined) delete process.env.HELPDESK_SETTINGS_FILE;
    else process.env.HELPDESK_SETTINGS_FILE = original;
    await rm(dir, { recursive: true, force: true });
  }
});

test('pairing QR is replaced and disappears on connection or disconnect', () => {
  updateWhatsAppStatus({ connection: 'connecting', qr: 'first' });
  updateWhatsAppStatus({ qr: 'second' });
  assert.deepEqual(getWhatsAppStatus(), { connection: 'connecting', qr: 'second' });
  updateWhatsAppStatus({ connection: 'open' });
  assert.deepEqual(getWhatsAppStatus(), { connection: 'open', qr: null });
  updateWhatsAppStatus({ connection: 'close' });
  assert.deepEqual(getWhatsAppStatus(), { connection: 'close', qr: null });
});
