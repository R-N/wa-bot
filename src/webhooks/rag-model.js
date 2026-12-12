import { probeModel } from '../handlers/messages/llm.js';

export default async (req, res) => {
  const { stage } = req.body || {};
  if (stage !== 'query' && stage !== 'reply') return res.status(400).send('Invalid model stage');
  res.set('Cache-Control', 'no-store').json(await probeModel(stage));
};
