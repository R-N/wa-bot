import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

const settingsPath = () => process.env.HELPDESK_SETTINGS_FILE || '/var/lib/helpdesk/settings.json';
const credentialPath = name => join(dirname(settingsPath()), name);

async function readOptional(file) {
  try {
    return await readFile(file, 'utf8');
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
    return null;
  }
}

async function readSecret(file, fallback) {
  const value = await readOptional(file);
  if (value === '') throw new Error('Credential file is empty');
  return value ?? fallback ?? '';
}

export const readWebhookSecret = () => readSecret(credentialPath('webhook-secret'), process.env.WEBHOOK_SECRET);
export const readLlmSecret = () => readSecret(
  process.env.HELPDESK_LLM_SECRET_FILE || '/var/lib/helpdesk-llm/hmac-secret', process.env.LLM_HMAC_SECRET,
);
export const readTelegramToken = () => readSecret(credentialPath('telegram-secret'), process.env.TELEGRAM_BOT_TOKEN);

export async function readKbCredentials(provider) {
  const value = await readOptional(credentialPath(`${provider}-credentials.json`));
  const saved = value === null ? {} : JSON.parse(value);
  const prefix = provider === 'affine' ? 'KB' : 'DOCMOST';
  return {
    email: saved.email ?? process.env[`${prefix}_EMAIL`],
    password: saved.password ?? process.env[`${prefix}_PASSWORD`],
  };
}

export async function readSettings() {
  const file = settingsPath();
  try {
    return JSON.parse(await readFile(file, 'utf8'));
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
    return {
      query_model: null,
      reply_model: null,
      retrieval_mode: process.env.KB_RETRIEVAL_MODE || 'dense',
      whatsapp_replies: true,
    };
  }
}
