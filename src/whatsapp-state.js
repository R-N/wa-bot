let connection = 'connecting';
let pairing = null;

export function updateWhatsAppStatus(update) {
  if (update.connection) {
    connection = update.connection;
    pairing = null;
  }
  if (update.qr && connection === 'connecting') {
    pairing = { value: update.qr, expires: Date.now() + 60_000 };
  }
}

export function getWhatsAppStatus() {
  if (pairing && Date.now() >= pairing.expires) pairing = null;
  return { connection, qr: pairing?.value ?? null };
}
