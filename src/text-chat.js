import { ChatSessionManager } from './session.js';
import handleLlm from './handlers/messages/llm.js';
import { respondToChat } from './chat-actions.js';

const sessions = new ChatSessionManager(null);
let ready;

export async function runTextChat(senderId, text, messageId) {
  await (ready ??= sessions.init());
  return sessions.inOrder(senderId, null, async () => {
    const result = { replies: [], actions: [] };
    if (!(await sessions.claimMessage(senderId, null, messageId))) return result;
    const msg = { key: { remoteJid: senderId }, message: { conversation: text } };
    const context = { text, senderId, groupId: null, sessionManager: sessions };
    await respondToChat({
      ...context, msg,
      deliver({ text: reply, actions }) {
        result.replies.push(reply);
        if (actions) result.actions = actions;
      },
      ask: (queueReply, settings) => handleLlm(msg, { ...context, queueReply, settings }),
    });
    return result;
  });
}
