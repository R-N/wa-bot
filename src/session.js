import { createClient } from 'redis';
import { InMemoryRedis } from './memory.js'; // Adjust path

const SESSION_TTL = parseInt(process.env.CHAT_SESSION_TTL_SECONDS || process.env.SESSION_TTL || '900', 10);
const HISTORY_MAX = parseInt(process.env.CHAT_HISTORY_MAX || '50', 10);
const DELIVERY_TTL = 24 * 60 * 60;
const inFlight = new Map();

export class ChatSessionManager {
  constructor(botId, redisUrl = null) {
    redisUrl = redisUrl || process.env.REDIS_URL;
    this.botId = botId;
    this.redisUrl = redisUrl;
    this.client = null;
  }

  async init() {
    try {
      const redisClient = createClient({
        url: this.redisUrl,
        socket: {
          connectTimeout: 2000,
          reconnectStrategy: () => false,
        },
      });
      // Without a handler, a later connection drop emits an unhandled 'error'
      // event that crashes the process. Log and let commands fail/reconnect.
      redisClient.on('error', (err) => console.error('Redis Client Error:', err.message));
      await redisClient.connect();
      this.client = redisClient;
    } catch (err) {
      console.warn('Redis unavailable. Falling back to in-memory store.');
      this.client = new InMemoryRedis();
    }
  }

  sessionKey(senderId, groupId) {
    return groupId
      ? `chat-session:${groupId}:${senderId}`
      : `chat-session:private:${senderId}`;
  }

  extractMsg(msg){
		const m = msg.message || {};
		// Unwrap ephemeral / view-once wrappers so their inner text is reachable.
		const inner = m.ephemeralMessage?.message
			|| m.viewOnceMessage?.message
			|| m.viewOnceMessageV2?.message
			|| m;
		const text = inner.conversation
			|| inner.extendedTextMessage?.text
			|| inner.imageMessage?.caption
			|| inner.videoMessage?.caption
			|| inner.buttonsResponseMessage?.selectedDisplayText
			|| inner.listResponseMessage?.title
			|| null;
		const senderId = msg.key.participant || msg.key.remoteJid;
		const groupId = msg.key.remoteJid.includes('@g.us') ? msg.key.remoteJid : null;
		const mentionedJidList = inner.extendedTextMessage?.contextInfo?.mentionedJid || [];
    return {
      text, senderId, groupId, mentionedJidList
    }
  }

  async isTalkingToMe(msg) {
    const { senderId, groupId, mentionedJidList } = this.extractMsg(msg);

    const key = this.sessionKey(senderId, groupId);
    const sessionActive = await this.client.exists(key);
  
    const isTagged = mentionedJidList?.includes(this.botId);
    const isPrivate = !groupId;
  
    return sessionActive || isTagged || isPrivate;
  }

  async touchSession(msg, { record = true } = {}) {
    const { senderId, groupId, text } = this.extractMsg(msg);

    const key = this.sessionKey(senderId, groupId);
    await this.client.setEx(key, SESSION_TTL, 'active');
    if (record && text) await this.appendHistory(key, senderId, text);
  }

  async inOrder(senderId, groupId, work) {
    const key = this.sessionKey(senderId, groupId);
    const previous = inFlight.get(key);
    const current = (previous ? previous.catch(() => {}) : Promise.resolve()).then(work);
    inFlight.set(key, current);
    try {
      return await current;
    } finally {
      if (inFlight.get(key) === current) inFlight.delete(key);
    }
  }

  async claimMessage(senderId, groupId, id) {
    if (id == null) return true;
    const key = `chat-delivery:${JSON.stringify([this.sessionKey(senderId, groupId), id])}`;
    return await this.client.set(key, '1', { NX: true, EX: DELIVERY_TTL }) === 'OK';
  }

  async clearHistory(key) {
    await this.client.del(key + ':history');
  }

  async getChatHistory(senderId, groupId) {
    const key = this.sessionKey(senderId, groupId) + ':history';
    const history = await this.client.lRange(key, 0, -1);
    return history.map(msg => JSON.parse(msg));
  }

  async appendHistory(sessionKey, senderId, message) {
    const historyKey = sessionKey + ':history';
    await this.client.rPush(historyKey, JSON.stringify({ senderId, message, at: Date.now() }));
    // Cap history so long sessions don't grow unbounded and blow up the LLM context.
    if (this.client.lTrim) {
      await this.client.lTrim(historyKey, -HISTORY_MAX, -1);
    }
    await this.client.expire(historyKey, SESSION_TTL);
  }

  async close() {
    await this.client.quit();
  }
}
export default ChatSessionManager;
