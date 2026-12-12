import { QdrantClient } from '@qdrant/js-client-rest';
import { v5 as uuidv5 } from 'uuid';

const PAGE_SIZE = 256;
const CANDIDATES = 20;
const DENSE_FLOOR = 0.5;
const STOP_WORDS = new Set('ada aja apa apakah bagaimana bisa cara dan dari di dong ini itu ke kok mau mohon nih pakai saya tidak tolong untuk yang'.split(' '));

function terms(text) {
  return (text.normalize('NFKC').toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) || [])
    .filter(word => !STOP_WORDS.has(word));
}

class LexicalIndex {
  constructor(points) {
    this.postings = new Map();
    this.lengths = new Map();
    const exactKeys = new Map();
    let totalLength = 0;
    for (const { doc_id: id, key } of points.values()) {
      const words = terms(key);
      if (words.length === 1) {
        if (!exactKeys.has(words[0])) exactKeys.set(words[0], new Set());
        exactKeys.get(words[0]).add(id);
      }
      this.lengths.set(id, (this.lengths.get(id) || 0) + words.length);
      totalLength += words.length;
      for (const word of words) {
        if (!this.postings.has(word)) this.postings.set(word, new Map());
        const posting = this.postings.get(word);
        posting.set(id, (posting.get(id) || 0) + 1);
      }
    }
    this.averageLength = totalLength / this.lengths.size || 1;
    this.exactKeys = exactKeys;
  }

  search(text) {
    const matches = new Map();
    const words = new Set(terms(text));
    let totalWeight = 0;
    for (const word of words) {
      const posting = this.postings.get(word);
      const frequency = posting?.size || 0;
      const weight = Math.log1p((this.lengths.size - frequency + 0.5) / (frequency + 0.5));
      totalWeight += weight;
      if (!posting) continue;
      for (const [id, count] of posting) {
        const match = matches.get(id) || { id, score: 0, weight: 0, words: 0 };
        const lengthPenalty = 1.2 * (0.25 + 0.75 * this.lengths.get(id) / this.averageLength);
        match.score += weight * count * 2.2 / (count + lengthPenalty);
        match.weight += weight;
        match.words++;
        matches.set(id, match);
      }
    }
    const exact = words.size === 1 ? this.exactKeys.get(words.values().next().value) : null;
    return [...matches.values()]
      .filter(match => (match.words >= 2 && match.weight >= 0.6 * totalWeight) || exact?.has(match.id))
      .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))
      .slice(0, CANDIDATES);
  }
}

// `kb` is an AffineClient or a DocmostClient: ensureLogin(), listDocs() -> [{ id, keys }], getDocument(id).
export class KnowledgeBaseEngine {
  constructor(kb, { host, port, collectionName = 'knowledge_base' }) {
    this.collectionName = collectionName;
    this.qclient = new QdrantClient({ url: `http://${host}:${port}` });
    this.kb = kb;
  }

  async init() {
    await this.kb.ensureLogin();
    const docs = await this.kb.listDocs();
    const points = new Map();
    for (const { id, keys } of docs) {
      if (!Array.isArray(keys)) throw new TypeError('KB search phrases must be an array');
      for (const key of keys) {
        if (key.trim()) points.set(uuidv5(`${id}:${key}`, uuidv5.DNS), { key, doc_id: id });
      }
    }
    if (!this.model) {
      const { pipeline } = await import('@xenova/transformers');
      this.model = await pipeline('feature-extraction', 'Xenova/paraphrase-multilingual-MiniLM-L12-v2');
    }
    await this.syncPoints(points);
    this.lexical = new LexicalIndex(points);
  }

  async embed(text) {
    return Array.from((await this.model(text, { pooling: 'mean', normalize: true })).data);
  }

  async syncPoints(points) {
    const collection = this.collectionName;
    const { exists } = await this.qclient.collectionExists(collection);
    if (!exists) {
      await this.qclient.createCollection(collection, { vectors: { size: 384, distance: 'Cosine' } });
    }

    const retained = new Set();
    const stale = [];
    if (exists) {
      let offset;
      do {
        const page = await this.qclient.scroll(collection, { offset, limit: PAGE_SIZE, with_payload: false });
        for (const { id } of page.points) {
          if (points.has(id)) retained.add(id);
          else stale.push(id);
        }
        offset = page.next_page_offset;
      } while (offset != null);
    }

    let batch = [];
    for (const [id, payload] of points) {
      if (retained.has(id)) continue;
      batch.push({ id, payload, vector: await this.embed(payload.key) });
      if (batch.length === PAGE_SIZE) {
        await this.qclient.upsert(collection, { points: batch, wait: true });
        batch = [];
      }
    }
    if (batch.length) await this.qclient.upsert(collection, { points: batch, wait: true });

    for (let i = 0; i < stale.length; i += PAGE_SIZE) {
      await this.qclient.delete(collection, { points: stale.slice(i, i + PAGE_SIZE), wait: true });
    }
    console.info('KB index synced', { retained: retained.size, added: points.size - retained.size, removed: stale.length });
  }

  async query(text, originalText, { hybrid = false } = {}) {
    const { groups } = await this.qclient.searchPointGroups(this.collectionName, {
      vector: await this.embed(text),
      group_by: 'doc_id',
      group_size: 1,
      limit: CANDIDATES,
      score_threshold: DENSE_FLOOR,
    });

    const candidates = new Map();
    for (const [i, { id, hits: [hit] }] of groups.entries()) {
      if (hit.score > DENSE_FLOOR) candidates.set(id, { id, denseRank: i + 1, denseScore: hit.score });
    }
    if (hybrid) {
      for (const [i, { id }] of this.lexical.search(originalText).entries()) {
        const candidate = candidates.get(id) || { id };
        candidate.lexicalRank = i + 1;
        candidates.set(id, candidate);
      }
    }

    const ranked = [...candidates.values()];
    if (hybrid) {
      const rrf = ({ denseRank, lexicalRank }) =>
        (denseRank ? 1 / (60 + denseRank) : 0) + (lexicalRank ? 1 / (60 + lexicalRank) : 0);
      ranked.sort((a, b) => rrf(b) - rrf(a) || (a.denseRank ?? Infinity) - (b.denseRank ?? Infinity));
    }

    for (const [i, evidence] of ranked.entries()) {
      const article = await this.kb.getDocument(evidence.id);
      if (article.content.trim()) return { article, evidence: { ...evidence, rank: i + 1 } };
    }
    return null;
  }
}
