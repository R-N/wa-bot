const NO_MATCH = 'Maaf, saya tidak menemukan jawaban.';
const KB_ERROR = 'Gagal mencari jawaban dari basis pengetahuan.';
const MODEL_ERROR = 'Jawaban belum bisa dibuat. Silakan coba lagi atau hubungi Helpdesk.';
const NO_EVIDENCE = 'Informasi itu belum tersedia di artikel Helpdesk. Bisa jelaskan lebih lanjut?';
const NO_EVIDENCE_MARKER = 'BUKTI_TIDAK_CUKUP';
const elapsed = start => Math.round(performance.now() - start);
const httpLink = value => typeof value === 'string' && /^https?:\/\/[^\s]+$/i.test(value) ? value : '';

export async function answerFromKnowledge({ text, history, settings, engine, query, reply, provider, diagnostics = false, baseline = false }) {
  const started = performance.now();
  const mode = settings.retrieval_mode;
  const timings = { rewrite_ms: 0, retrieval_ms: 0, reply_ms: 0 };
  const models = {};
  const trace = { provider, mode, rewritten: false, timings, models };
  const finish = (outcome, reply) => {
    trace.outcome = outcome;
    timings.total_ms = elapsed(started);
    return { reply, trace };
  };
  if (!engine) return finish('kb_unavailable', KB_ERROR);

  // Earlier bot replies are not evidence; in particular, do not repeat stale procedures as facts.
  const questions = history.filter(row => row.senderId != null);
  let match, search = text;
  let stage = performance.now();
  try {
    if (!baseline) match = await engine.exact(text);
  } catch {
    return finish('kb_unavailable', KB_ERROR);
  } finally {
    timings.retrieval_ms = elapsed(stage);
  }
  if (!match) {
    stage = performance.now();
    try {
      const result = await query.generateReply(questions, null, { model: settings.query_model, max_tokens: 64, diagnostics });
      models.query = result.diagnostics;
      const rewritten = result.text?.trim();
      if (result.finishReason !== 'length' && rewritten && rewritten.length <= 240 && !/[\r\n]/.test(rewritten)) {
        search = rewritten;
        trace.rewritten = search !== text;
      }
    } catch {
      // Search the original question when the rewrite model is unavailable.
    } finally {
      timings.rewrite_ms = elapsed(stage);
    }
    stage = performance.now();
    try {
      match = await engine.query(search, text, { hybrid: mode === 'hybrid', baseline });
    } catch {
      return finish('kb_unavailable', KB_ERROR);
    } finally {
      timings.retrieval_ms += elapsed(stage);
    }
  }
  if (!match) return finish('no_match', NO_MATCH);

  const { article, content, evidence, section } = match;
  const metadata = article.metadata || {};
  trace.evidence = { ...evidence, title: metadata.title, section };
  const publicUrl = metadata.public === true || metadata.public === 'true' ? httpLink(metadata.url) : '';
  const source = publicUrl ? `\n\nBaca lebih lanjut: \n${publicUrl}\n` : '';
  const request = httpLink(metadata.request);
  stage = performance.now();
  let outcome = 'model_fallback', answer = MODEL_ERROR + source;
  try {
    const result = await reply.generateReply(questions, content, {
      model: settings.reply_model, evidence_id: evidence.id, diagnostics,
    });
    models.reply = result.diagnostics;
    const generated = result.text?.trim();
    if (result.finishReason !== 'length' && generated) {
      if (generated.includes(NO_EVIDENCE_MARKER)) {
        outcome = 'insufficient_evidence';
        answer = NO_EVIDENCE + source;
      } else if (!/https?:\/\/|\[[^\]]+\]\(/i.test(generated)) {
        outcome = 'answer';
        answer = generated + source + (request ? `\n\nLink form request: \n${request}\n` : '');
      }
    }
  } catch {
    // Never substitute a raw KB article for a failed generation.
  } finally {
    timings.reply_ms = elapsed(stage);
  }
  return finish(outcome, answer);
}
