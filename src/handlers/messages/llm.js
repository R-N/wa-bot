import { config } from 'dotenv';
config();

import { KnowledgeBaseEngine } from '../../kb/engine.js';
import { AffineClient } from '../../kb/affine.js';
import { DocmostClient } from '../../kb/docmost.js';
import { LLMClient } from '../../llm/client.js';
import { readKbCredentials, readSettings } from '../../settings.js';

export const priority = 0;
export const enabled = false;

const llmQuery = new LLMClient({
  url: process.env.LLM_QUERY_SERVER_URL, 
  role: process.env.LLM_QUERY_ROLE_FILE || "./assets/roles/query.txt"
});
const llmReply = new LLMClient({
  url: process.env.LLM_REPLY_SERVER_URL, 
  role: process.env.LLM_REPLY_ROLE_FILE || "./assets/roles/reply.txt"
});

const provider = process.env.KB_PROVIDER || 'affine';
const kbClients = {
  affine: credentials => new AffineClient({
    serverUrl: process.env.KB_SERVER_URL, spaceId: process.env.KB_SPACE_ID, ...credentials,
  }),
  docmost: credentials => new DocmostClient({
    serverUrl: process.env.DOCMOST_URL, spaceId: process.env.DOCMOST_SPACE_ID, ...credentials,
  }),
};
if (!kbClients[provider]) throw new Error(`Unknown KB_PROVIDER: ${provider} (use affine or docmost)`);

const errorCode = err => err.response?.status ?? err.code ?? err.name;

let active;
let initializeInOrder = Promise.resolve();
export const init = async () => {
  try {
    const credentials = await readKbCredentials(provider);
    if (active && active.email === credentials.email && active.password === credentials.password) return active.ready;

    const state = { ...credentials };
    active = state;
    state.ready = initializeInOrder.then(async () => {
      const engine = new KnowledgeBaseEngine(kbClients[provider](credentials), {
        host: process.env.QDRANT_HOST || 'localhost',
        port: parseInt(process.env.QDRANT_PORT || '6333'),
        collectionName: `${process.env.QDRANT_COLLECTION || 'knowledge_base'}_${provider}`,
      });
      await engine.init();
      return engine;
    }).catch(err => {
      if (active === state) active = null;
      console.error('KB initialization failed:', errorCode(err));
      return null;
    });
    initializeInOrder = state.ready;
    return state.ready;
  } catch (err) {
    console.error('KB credentials unavailable:', errorCode(err));
    return null;
  }
};

export default async (msg, { text, senderId, groupId, queueReply, sessionManager, settings }) => {
  if (!text) return false;
  settings ??= await readSettings();
  const { query_model, reply_model, retrieval_mode } = settings;
  const engine = await init();
  if (!engine) {
    await queueReply({ text: 'Gagal mencari jawaban dari basis pengetahuan.' });
    return true;
  }
  const chatHistory = await sessionManager.getChatHistory(senderId, groupId);
  const chatHistoryQuery = chatHistory.filter(({ senderId }) => senderId != null);

  let query = text;
  try {
    query = (await llmQuery.generateReply(chatHistoryQuery, null, { model: query_model }))?.trim() || text;
  } catch (err) {
    console.error('LLM query fallback:', errorCode(err));
  }

  let match;
  try {
    match = await engine.query(query, text, { hybrid: retrieval_mode === 'hybrid' });
  } catch (err) {
    console.error('KB search failed:', errorCode(err));
    await queueReply({ text: 'Gagal mencari jawaban dari basis pengetahuan.' });
    return true;
  }
  console.info('KB retrieval', { provider, mode: retrieval_mode, evidence: match?.evidence ?? null });
  if (!match) {
    await queueReply({ text: 'Maaf, saya tidak menemukan jawaban.' });
    return true;
  }

  const { article, evidence } = match;
  const articleContent = article.content.trim();
  let footer = "";
  if (article.metadata.public){
    footer += "\n\nBaca lebih lanjut: \n" + article.metadata.url + "\n";
  }
  if (article.metadata.request){
    footer += "\n\nLink form request: \n" + article.metadata.request + "\n";
  }

  // Call llama
  let reply = articleContent;
  try {
    reply = await llmReply.generateReply(chatHistory, articleContent, {
      model: reply_model, evidence_id: evidence.id,
    });
  } catch (err) {
    console.error('LLM reply fallback:', errorCode(err));
  }
  await queueReply({ text: reply + footer });

  return true;
};
