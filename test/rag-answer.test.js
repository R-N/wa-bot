import assert from 'node:assert/strict';
import { test } from 'node:test';
import { answerFromKnowledge } from '../src/rag-answer.js';

const text = 'VPN-E42';
const question = { senderId: 'user', message: text };
const stale = { senderId: null, message: 'Gunakan kata sandi lama.' };
const article = { metadata: { title: 'Panduan VPN', url: 'https://kb.test/vpn', request: 'https://forms.test/vpn' } };
const match = { article, content: 'Gunakan profil baru.', evidence: { id: 'vpn', match: 'exact' }, section: 'Profil baru' };
const defaults = {
  text, history: [stale, question], settings: { retrieval_mode: 'hybrid' }, provider: 'docmost', diagnostics: true,
  engine: { exact: async () => match },
  query: { generateReply: async () => assert.fail('Exact match must not call query model') },
};

test('fresh KB evidence overrides old bot replies; exact identifier calls only the answer model', async () => {
  const result = await answerFromKnowledge({ ...defaults, reply: { generateReply: async (history, evidence) => {
    assert.deepEqual(history, [question]);
    assert.equal(evidence, 'Gunakan profil baru.');
    return { text: evidence, finishReason: 'stop', diagnostics: { prompt_tokens: 63 } };
  } } });
  assert.equal(result.trace.outcome, 'answer');
  assert.equal(result.trace.evidence.section, 'Profil baru');
  assert.equal(result.trace.models.reply.prompt_tokens, 63);
  assert.equal(result.trace.timings.rewrite_ms, 0);
  assert.match(result.reply, /profil baru/);
  assert.match(result.reply, /https:\/\/forms\.test\/vpn/);
  assert.doesNotMatch(result.reply, /kb\.test|kata sandi lama/);
});

test('a timeout, clipped completion, or generated link never emits private evidence or an internal form', async () => {
  for (const generateReply of [
    async () => { throw new Error('timeout'); },
    async () => ({ text: 'Gunakan profil baru.', finishReason: 'length' }),
    async () => ({ text: 'Kunjungi https://wrong.test', finishReason: 'stop' }),
  ]) {
    const result = await answerFromKnowledge({ ...defaults, reply: { generateReply } });
    assert.equal(result.trace.outcome, 'model_fallback');
    assert.doesNotMatch(result.reply, /profil baru|\.test/);
  }
  const publicMatch = { ...match, article: { metadata: { ...article.metadata, public: true } } };
  const result = await answerFromKnowledge({ ...defaults, engine: { exact: async () => publicMatch }, reply: { generateReply: async () => ({}) } });
  assert.match(result.reply, /https:\/\/kb\.test\/vpn/);
  assert.doesNotMatch(result.reply, /profil baru|forms\.test/);
});

test('baseline always rewrites, query errors fall back to the original text, and absent evidence abstains', async () => {
  const result = await answerFromKnowledge({ ...defaults, baseline: true,
    engine: {
      exact: async () => assert.fail('Baseline must not use the fast path'),
      query: async (query, original, options) => {
        assert.equal(query, text);
        assert.equal(original, text);
        assert.deepEqual(options, { hybrid: true, baseline: true });
        return null;
      },
    }, query: { generateReply: async () => { throw new Error('query unavailable'); } },
  });
  assert.equal(result.trace.outcome, 'no_match');
  assert.equal(result.trace.rewritten, false);
  const insufficient = await answerFromKnowledge({ ...defaults, reply: { generateReply: async () => ({ text: 'BUKTI_TIDAK_CUKUP' }) } });
  assert.equal(insufficient.trace.outcome, 'insufficient_evidence');
  assert.doesNotMatch(insufficient.reply, /BUKTI|forms\.test/);
});
