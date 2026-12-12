import { config } from 'dotenv';
config();

import { KnowledgeBaseEngine } from '../../kb/engine.js';
import { AffineClient } from '../../kb/affine.js';
import { DocmostClient } from '../../kb/docmost.js';
import { LLMClient } from '../../llm/client.js';
import { readKbCredentials, readSettings } from '../../settings.js';
import { exactReply } from '../../chat-actions.js';
import { answerFromKnowledge } from '../../rag-answer.js';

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

const errorCode = err => err.response?.status ?? err.status ?? err.code ?? err.name;
const index = { provider, state: 'idle', documents: 0, phrases: 0, processed: 0, total: 0, updated_at: null };
let active;
let initializeInOrder = Promise.resolve();

async function scheduleIndex(refresh) {
  let credentials;
  try {
    credentials = await readKbCredentials(provider);
  } catch (err) {
    index.state = 'error';
    console.error('KB credentials unavailable:', errorCode(err));
    return;
  }
  const same = active && active.email === credentials.email && active.password === credentials.password;
  if (same && (active.running || (!refresh && active.valid))) return active;

  const state = same ? active : { ...credentials };
  active = state;
  state.running = true;
  Object.assign(index, { state: 'indexing', processed: 0, total: 0 });
  const update = values => { if (active === state) Object.assign(index, values); };
  state.ready = initializeInOrder.then(async () => {
    state.engine ??= new KnowledgeBaseEngine(kbClients[provider](credentials), {
      host: process.env.QDRANT_HOST || 'localhost',
      port: parseInt(process.env.QDRANT_PORT || '6333'),
      collectionName: `${process.env.QDRANT_COLLECTION || 'knowledge_base'}_${provider}`,
    });
    await state.engine.init(update);
    state.valid = true;
    update({ state: 'ready', updated_at: new Date().toISOString() });
    return state.engine;
  }).catch(err => {
    state.valid = false;
    update({ state: 'error' });
    console.error('KB initialization failed:', errorCode(err));
    return null;
  }).finally(() => { state.running = false; });
  initializeInOrder = state.ready;
  return state;
}

export async function loadIndex(refresh = false) {
  const state = await scheduleIndex(refresh);
  if (!refresh && state?.valid) return state.engine;
  return state?.ready ?? null;
}

export async function indexStatus(refresh = false) {
  if (refresh || index.state === 'idle') await scheduleIndex(refresh);
  return { ...index };
}

async function answer(text, history, settings, options = {}) {
  return answerFromKnowledge({
    text, history, settings, engine: await loadIndex(), query: llmQuery, reply: llmReply, provider, ...options,
  });
}

export async function previewAnswer(text, rows, { retrieval_mode, baseline }) {
  const settings = await readSettings();
  if (retrieval_mode) settings.retrieval_mode = retrieval_mode;
  const exact = exactReply(text, settings);
  if (exact) {
    return {
      reply: exact.reply,
      trace: {
        provider, mode: settings.retrieval_mode, outcome: 'exact_reply', rewritten: false,
        timings: { rewrite_ms: 0, retrieval_ms: 0, reply_ms: 0, total_ms: 0 },
      },
    };
  }
  const history = rows.map(row => ({ senderId: row.role === 'user' ? 'preview' : null, message: row.text }));
  history.push({ senderId: 'preview', message: text });
  return answer(text, history, settings, { diagnostics: true, baseline });
}

export async function probeModel(stage) {
  try {
    const settings = await readSettings();
    const client = stage === 'query' ? llmQuery : llmReply;
    const result = await client.generateReply(
      [{ senderId: 'probe', message: 'Apa kata uji Helpdesk?' }],
      stage === 'reply' ? 'Kata uji Helpdesk adalah siap.' : null,
      { model: settings[`${stage}_model`], max_tokens: 24, diagnostics: true },
    );
    if (!result.text?.trim() || !result.diagnostics) return { stage, error: 'unavailable' };
    return { stage, diagnostics: result.diagnostics };
  } catch (err) {
    console.error('Model probe failed:', errorCode(err));
    return { stage, error: 'unavailable' };
  }
}

export default async (msg, { text, senderId, groupId, queueReply, sessionManager, settings }) => {
  if (!text) return false;
  settings ??= await readSettings();
  const history = await sessionManager.getChatHistory(senderId, groupId);
  const { reply, trace } = await answer(text, history, settings);
  console.info('KB reply', {
    provider, mode: trace.mode, outcome: trace.outcome, id: trace.evidence?.id,
    match: trace.evidence?.match, rank: trace.evidence?.rank, timings: trace.timings,
  });
  await queueReply({ text: reply });
  return true;
};
