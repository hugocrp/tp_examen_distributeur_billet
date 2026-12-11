'use strict';
// =============================================================================
// OpenFaaS : génération asynchrone d'un billet avec QR code
// =============================================================================
// Déclenchée par le webhook Postgres (pg_net) sur /async-function/generate-ticket
// à la création d'un billet (status 'generating').
//
// IDEMPOTENTE : un même déclenchement reçu deux fois (relance, double livraison
// du queue-worker...) ne crée jamais deux billets :
//   - la ligne `tickets` est unique par réservation (contrainte en base) ;
//   - un billet déjà 'ready' est ignoré ;
//   - le PNG est écrit à un chemin déterministe (upsert) ;
//   - le passage à 'ready' est conditionnel (status = 'generating').
//
// Secrets lus dans /var/openfaas/secrets (secret Kubernetes), jamais dans le code.
// =============================================================================
const fs = require('fs');
const crypto = require('crypto');
const QRCode = require('qrcode');
const { createClient } = require('@supabase/supabase-js');

const readSecret = (name) => {
  const p = `/var/openfaas/secrets/${name}`;
  return fs.existsSync(p) ? fs.readFileSync(p, 'utf8').trim() : process.env[name.toUpperCase().replace(/-/g, '_')];
};

const WEBHOOK_SECRET = readSecret('ticket-webhook-secret');
const SIGNING_SECRET = readSecret('ticket-signing-secret');
const db = createClient(process.env.SUPABASE_URL, readSecret('supabase-service-role-key'), {
  auth: { persistSession: false },
});

function safeEqual(a, b) {
  const x = Buffer.from(String(a ?? ''));
  const y = Buffer.from(String(b ?? ''));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

/** Contenu du QR : données du billet + signature HMAC (vérifiable à l'entrée). */
function qrPayload(ticket, reservation) {
  const data = { t: ticket.id, r: reservation.id, e: reservation.event_id };
  const sig = crypto.createHmac('sha256', SIGNING_SECRET).update(JSON.stringify(data)).digest('base64url');
  return JSON.stringify({ ...data, sig });
}

const log = (msg, extra = {}) => console.log(JSON.stringify({ fn: 'generate-ticket', msg, ...extra }));

module.exports = async (event, context) => {
  if (!safeEqual(event.headers['x-webhook-secret'], WEBHOOK_SECRET)) {
    log('appel refusé : secret webhook invalide');
    return context.status(401).succeed({ error: 'unauthorized' });
  }

  const ticketId = event.body && event.body.ticket_id;
  if (!ticketId) return context.status(400).succeed({ error: 'ticket_id manquant' });

  const { data: ticket, error } = await db
    .from('tickets')
    .select('id, status, holder_id, reservation_id, reservations(id, event_id, channel_id, status)')
    .eq('id', ticketId)
    .maybeSingle();
  if (error) throw error;
  if (!ticket) return context.status(404).succeed({ error: 'billet inconnu' });

  // Idempotence : déjà traité (ou annulé entre-temps) => rien à faire.
  if (ticket.status !== 'generating') {
    log('déclenchement en double ignoré', { ticket_id: ticket.id, status: ticket.status });
    return context.status(200).succeed({ ticket_id: ticket.id, status: ticket.status, duplicate: true });
  }

  const reservation = ticket.reservations;
  const png = await QRCode.toBuffer(qrPayload(ticket, reservation), {
    type: 'png', errorCorrectionLevel: 'M', width: 400, margin: 2,
  });

  // Chemin déterministe : un second passage écrase le même fichier.
  const path = ticket.holder_id
    ? `${ticket.holder_id}/${reservation.id}.png`
    : `reseller/${reservation.channel_id}/${reservation.id}.png`;

  const { error: upErr } = await db.storage
    .from('tickets')
    .upload(path, png, { contentType: 'image/png', upsert: true });
  if (upErr) throw upErr;

  const { data: updated, error: updErr } = await db
    .from('tickets')
    .update({ status: 'ready', qr_path: path, ready_at: new Date().toISOString() })
    .eq('id', ticket.id)
    .eq('status', 'generating') // une exécution concurrente a pu passer avant
    .select('id');
  if (updErr) throw updErr;

  log(updated.length ? 'billet prêt' : 'billet déjà finalisé par une exécution concurrente',
    { ticket_id: ticket.id, path });
  return context.status(200).succeed({ ticket_id: ticket.id, status: 'ready', qr_path: path });
};
