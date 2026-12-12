import { indexStatus } from '../handlers/messages/llm.js';

export default async (req, res) => {
  const { refresh = false } = req.body || {};
  if (typeof refresh !== 'boolean') return res.status(400).send('Invalid index refresh');
  res.set('Cache-Control', 'no-store').json(await indexStatus(refresh));
};
