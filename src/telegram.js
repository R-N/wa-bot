import { setTimeout as delay } from 'node:timers/promises';
import { readTelegramToken } from './settings.js';

let status = { connection: 'disabled', username: null };
export const getTelegramStatus = () => status;

export async function telegramRequest(token, method, payload) {
  // Never put the request URL or upstream body in error messages; the URL contains the token.
  let response, data;
  try {
    response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(method === 'getUpdates' ? 35_000 : 10_000),
    });
    data = await response.json();
  } catch {
    throw new Error('Telegram API unavailable');
  }
  if (!response.ok || !data.ok) {
    const err = new Error('Telegram API rejected request');
    err.status = data.error_code ?? response.status;
    err.retryAfter = data.parameters?.retry_after;
    throw err;
  }
  return data.result;
}

function* chunks(text) {
  // Keep surrogate pairs intact and stay below Telegram's text limit.
  for (let start = 0; start < text.length;) {
    let end = Math.min(start + 4096, text.length);
    if (end < text.length) {
      const code = text.charCodeAt(end - 1);
      if (code >= 0xd800 && code <= 0xdbff) end--;
    }
    yield text.slice(start, end);
    start = end;
  }
}

export async function runTelegram({ reply, readToken = readTelegramToken, call = telegramRequest, signal } = {}) {
  let token, offset, account;
  // ponytail: one update at a time; use per-chat workers if Telegram volume warrants it.
  while (!signal?.aborted) {
    let pause = 0;
    try {
      const current = await readToken();
      if (current !== token) {
        token = current;
        offset = undefined;
        account = null;
        status = { connection: token ? 'connecting' : 'disabled', username: null };
      }
      if (!token) {
        await delay(3000, undefined, { signal });
        continue;
      }
      account ??= await call(token, 'getMe', {});
      const username = account.username ?? account.active_usernames?.[0] ?? null;
      const timeout = status.connection === 'connected' ? 25 : 0;
      const updates = await call(token, 'getUpdates', { offset, timeout, limit: 1, allowed_updates: ['message'] });
      if (signal?.aborted || (await readToken()) !== token) continue;
      status = { connection: 'connected', username };
      for (const { update_id, message } of updates) {
        offset = update_id + 1;
        const text = typeof message?.text === 'string' ? message.text.trim() : '';
        if (!text || message.chat?.type !== 'private' || message.from?.is_bot || !Number.isSafeInteger(message.chat.id)) continue;
        const command = /^\/(start|help|commands|reset)(?:@(\w+))?(?:\s|$)/i.exec(text);
        const prompt = command && (!command[2] || command[2].toLowerCase() === username?.toLowerCase())
          ? `/${command[1].toLowerCase()}` : text;
        let response;
        try {
          response = await reply(`${account.id}-${message.chat.id}@telegram`, prompt, update_id);
        } catch {
          response = { replies: ['Maaf, bot tidak dapat menyiapkan jawaban. Coba lagi.'] };
        }
        if ((await readToken()) !== token) break;
        const keyboard = response.actions?.map(({ command }) => [{ text: command }]);
        for (const [i, answer] of response.replies.entries()) {
          let delivered = 0;
          for (const part of chunks(answer)) {
            delivered += part.length;
            const payload = { chat_id: message.chat.id, text: part };
            if (keyboard?.length && i === response.replies.length - 1 && delivered === answer.length) {
              payload.reply_markup = { keyboard, resize_keyboard: true, one_time_keyboard: true };
            }
            await call(token, 'sendMessage', payload);
          }
        }
      }
    } catch (err) {
      if (signal?.aborted) break;
      const connection = [401, 404].includes(err.status) ? 'invalid' : err.status === 409 ? 'conflict' : 'error';
      status = { connection, username: account?.username ?? null };
      console.warn('Telegram request failed', Number.isInteger(err.status) ? err.status : undefined);
      pause = Number.isFinite(err.retryAfter) ? Math.min(60, Math.max(3, err.retryAfter)) * 1000 : 5000;
    }
    if (pause) await delay(pause, undefined, { signal }).catch(err => {
      if (err.name !== 'AbortError') throw err;
    });
  }
}
