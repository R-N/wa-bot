import { previewAnswer } from '../handlers/messages/llm.js';

export default async (req, res) => {
  const { text, history = [], retrieval_mode, baseline = false } = req.body || {};
  const validText = value => typeof value === 'string' && value.length <= 2000 && value.trim();
  if (!validText(text) || text.trim().startsWith('/') || !Array.isArray(history) || history.length > 12 ||
      history.some(row => !['user', 'assistant'].includes(row?.role) || !validText(row.text)) ||
      (retrieval_mode !== undefined && !['dense', 'hybrid'].includes(retrieval_mode)) || typeof baseline !== 'boolean') {
    return res.status(400).send('Invalid preview input');
  }
  res.set('Cache-Control', 'no-store').json(await previewAnswer(text.trim(), history, { retrieval_mode, baseline }));
};
