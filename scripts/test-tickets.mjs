// Billets : génération asynchrone, accès réservé au titulaire, idempotence.
//   npm run test:tickets
import { admin, userClient, runId } from './lib.mjs';

const OPENFAAS = process.env.OPENFAAS_URL ?? 'http://127.0.0.1:8080';
const id = runId();
let ok = 0, ko = 0;
const check = (label, cond, detail = '') => {
  if (cond) { ok++; console.log(`  ✓ ${label}`); } else { ko++; console.log(`  ✗ ${label} ${detail}`); }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const org = await userClient(`orga-t-${id}@test.local`, 'organizer');
const dana = await userClient(`dana-${id}@test.local`, 'participant');
const eve = await userClient(`eve-${id}@test.local`, 'participant');
const { data: ev } = await org.from('events')
  .insert({ title: `Atelier ${id}`, venue: 'Salle B', capacity: 10, starts_at: '2030-03-01T18:00:00Z' })
  .select().single();

console.log('1. Génération asynchrone');
const { data: r } = await dana.rpc('reserve_seat', { p_event_id: ev.id, p_request_id: crypto.randomUUID() });
const t0 = Date.now();
await dana.rpc('confirm_reservation', { p_reservation_id: r.reservation_id });
let { data: [ticket] } = await dana.from('tickets').select('*').eq('reservation_id', r.reservation_id);
check('billet immédiatement visible « en cours de génération »', ticket?.status === 'generating', ticket?.status);
for (let i = 0; i < 60 && ticket.status !== 'ready'; i++) {
  await sleep(500);
  ({ data: [ticket] } = await dana.from('tickets').select('*').eq('reservation_id', r.reservation_id));
}
check(`billet prêt en ${((Date.now() - t0) / 1000).toFixed(1)} s (OpenFaaS asynchrone)`, ticket.status === 'ready');

console.log('2. Accès au QR code');
const { data: blob, error: e1 } = await dana.storage.from('tickets').download(ticket.qr_path);
const bytes = blob ? new Uint8Array(await blob.arrayBuffer()) : null;
check('le titulaire télécharge son QR (PNG)', !e1 && bytes?.[1] === 0x50 && bytes?.[2] === 0x4e, e1?.message);
const { error: e2 } = await eve.storage.from('tickets').download(ticket.qr_path);
check('un autre participant ne peut pas le télécharger', !!e2);
const { error: e3 } = await org.storage.from('tickets').download(ticket.qr_path);
check('l\'organisateur non plus', !!e3);
const { error: e4 } = await eve.storage.from('tickets').upload(`${eve.userId}/faux.png`, new Uint8Array([1]),
  { contentType: 'image/png' });
check('personne ne peut déposer de faux billet dans le bucket', !!e4);

console.log('3. Idempotence : le même déclenchement reçu plusieurs fois');
const secret = process.env.TICKET_WEBHOOK_SECRET;
const payload = JSON.stringify({ type: 'ticket.requested', ticket_id: ticket.id, reservation_id: r.reservation_id });
const fire = (path) => fetch(`${OPENFAAS}${path}`, {
  method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Webhook-Secret': secret }, body: payload });
const replies = await Promise.all([fire('/function/generate-ticket'), fire('/function/generate-ticket'),
  fire('/async-function/generate-ticket')]);
const sync = await replies[0].json();
check('déclenchements en double acceptés sans erreur', replies.every((x) => x.ok), replies.map((x) => x.status).join(','));
check('la fonction détecte le doublon', sync.duplicate === true, JSON.stringify(sync));
await sleep(2000);
const { count } = await admin.from('tickets').select('*', { count: 'exact', head: true })
  .eq('reservation_id', r.reservation_id);
check('toujours un seul billet pour la réservation', count === 1, `count=${count}`);
const { data: files } = await admin.storage.from('tickets').list(dana.userId);
check('un seul fichier QR pour la réservation',
  files.filter((f) => f.name.startsWith(r.reservation_id)).length === 1);
const { data: again } = await admin.from('tickets').select('id, ready_at').eq('id', ticket.id).single();
check('le billet n\'a pas été régénéré', again.ready_at === ticket.ready_at);

console.log('4. Annulation');
await dana.rpc('cancel_reservation', { p_reservation_id: r.reservation_id });
const { data: tc } = await dana.from('tickets').select('status').eq('id', ticket.id).single();
check('le billet est annulé avec la réservation', tc.status === 'cancelled');
const { error: e5 } = await dana.storage.from('tickets').download(ticket.qr_path);
check('le QR d\'un billet annulé n\'est plus téléchargeable', !!e5);

console.log(`\n${ok} vérifications réussies, ${ko} échec(s)`);
process.exit(ko ? 1 : 0);
