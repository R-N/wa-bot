import { getTelegramStatus } from '../telegram.js';

export const method = 'post';
export const path = '/telegram-status';

export default (_req, res) => {
  res.set('Cache-Control', 'no-store').json(getTelegramStatus());
};
