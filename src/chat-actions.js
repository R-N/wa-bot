import { readSettings } from './settings.js';

const helpReset = { label: 'Mulai percakapan baru', command: '/reset' };
const normalize = text => text.normalize('NFKC').trim().toLowerCase();

export const exactReply = (text, settings) => settings.exact_replies?.find(rule => normalize(rule.trigger) === normalize(text));

export async function respondToChat({ msg, text, senderId, groupId, sessionManager, deliver, ask, settings }) {
  const key = sessionManager.sessionKey(senderId, groupId);
  const input = normalize(text);
  const help = ['/help', '/start', '/commands'].includes(input);
  const reset = input === '/reset';
  await sessionManager.touchSession(msg, { record: !help && !reset });

  if (reset) {
    await sessionManager.clearHistory(key);
    await deliver({ text: 'Riwayat percakapan dihapus. Silakan tulis pertanyaan baru.' });
    return;
  }
  if (help) {
    await deliver({
      text: 'Tulis pertanyaan untuk Helpdesk.\n/help — bantuan\n/reset — mulai percakapan baru',
      actions: [helpReset],
    });
    return;
  }

  settings ??= await readSettings();
  const queueReply = async message => {
    await deliver(message);
    await sessionManager.appendHistory(key, null, message.text);
  };
  const exact = exactReply(input, settings);
  if (exact) await queueReply({ text: exact.reply });
  else await ask(queueReply, settings);
}
