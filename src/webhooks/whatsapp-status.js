import { getWhatsAppStatus } from '../whatsapp-state.js';

export const method = 'post';
export const path = '/whatsapp-status';

export default (_req, res) => {
  res.set('Cache-Control', 'no-store').json(getWhatsAppStatus());
};
