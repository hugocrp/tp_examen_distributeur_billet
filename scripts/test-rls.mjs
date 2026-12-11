// Vérification du cloisonnement des données : chaque test joue une action
// interdite avec la clé publique + le JWT d'un utilisateur, exactement comme
// un front malveillant pourrait le faire. C'est la base qui doit refuser.
//   npm run test:rls
import { admin, anonClient, userClient, runId, resellerCall, SUPABASE_URL } from './lib.mjs';

const id = runId();
let ok = 0, ko = 0;
function check(label, cond, detail = '') {
  if (cond) { ok++; console.log(`  ✓ ${label}`); }
  else { ko++; console.log(`  ✗ ${label} ${detail}`); }
}
const uuid = () => crypto.randomUUID();

console.log('Création des comptes de test…');
const orgA = await userClient(`orga-a-${id}@test.local`, 'organizer');
const orgB = await userClient(`orga-b-${id}@test.local`, 'organizer');
const alice = await userClient(`alice-${id}@test.local`, 'participant');
const bob = await userClient(`bob-${id}@test.local`, 'participant');
// Tentative de s'inscrire avec un rôle inventé
const { error: badRole } = await anonClient().auth.signUp({
  email: `pirate-${id}@test.local`, password: 'motdepasse-test', options: { data: { role: 'admin' } },
});

console.log('\n1. Rôles');
check('inscription avec un rôle inconnu refusée', !!badRole);
{
  const { data } = await alice.from('profiles').update({ role: 'organizer' }).eq('id', alice.userId).select();
  const { data: p } = await alice.from('profiles').select('role').eq('id', alice.userId).single();
  check('un participant ne peut pas se promouvoir organisateur', (data ?? []).length === 0 && p.role === 'participant');
  await alice.auth.updateUser({ data: { role: 'organizer' } });       // métadonnées modifiables…
  const { error } = await alice.from('events').insert({ title: 'x', venue: 'x', capacity: 1, starts_at: '2030-01-01' });
  check('…et modifier ses user_metadata ne donne aucun droit', !!error);
  const { data: others } = await alice.from('profiles').select('id');
  check('un utilisateur ne voit que son propre profil', others.length === 1);
}

console.log('\n2. Événements');
const { data: evA, error: eA } = await orgA.from('events')
  .insert({ title: `Concert ${id}`, venue: 'Salle A', capacity: 3, starts_at: '2030-06-01T20:00:00Z' })
  .select().single();
check('un organisateur crée un événement', !eA && evA.organizer_id === orgA.userId, eA?.message);
{
  const { error } = await alice.from('events').insert({ title: 'x', venue: 'x', capacity: 5, starts_at: '2030-01-01' });
  check('un participant ne peut pas créer d\'événement', !!error);
  const { data } = await orgB.from('events').update({ title: 'piraté' }).eq('id', evA.id).select();
  check('un organisateur ne modifie pas l\'événement d\'un autre', (data ?? []).length === 0);
  const { error: e1 } = await orgA.from('events').update({ seats_taken: 0, capacity: 3 }).eq('id', evA.id);
  check('personne ne peut écrire seats_taken directement', !!e1);
  const { error: e2 } = await orgA.from('events')
    .insert({ title: 'usurpation', venue: 'x', capacity: 5, starts_at: '2030-01-01', organizer_id: orgB.userId });
  check('impossible de créer un événement au nom d\'un autre', !!e2);
  const { data: list } = await bob.from('events').select('id').eq('id', evA.id);
  check('un participant voit les événements', list.length === 1);
  const { data: anonList } = await anonClient().from('events').select('id');
  check('un visiteur non connecté ne voit rien', (anonList ?? []).length === 0);
}

console.log('\n3. Réservations');
const { data: r1 } = await alice.rpc('reserve_seat', { p_event_id: evA.id, p_request_id: uuid() });
check('un participant réserve une place', r1?.outcome === 'created', JSON.stringify(r1));
{
  const { data } = await alice.rpc('reserve_seat', { p_event_id: evA.id, p_request_id: uuid() });
  check('une seule place par participant et par événement', data?.outcome === 'already_booked', JSON.stringify(data));
  const { error } = await orgA.rpc('reserve_seat', { p_event_id: evA.id, p_request_id: uuid() });
  check('un organisateur ne peut pas réserver', !!error);
  const { error: eIns } = await bob.from('reservations').insert({
    event_id: evA.id, channel_id: 'site', request_id: uuid(), user_id: bob.userId, status: 'confirmed' });
  check('insertion directe dans reservations interdite', !!eIns);
  const { data: upd } = await alice.from('reservations').update({ status: 'confirmed' }).eq('id', r1.reservation_id).select();
  check('modification directe d\'une réservation interdite', (upd ?? []).length === 0);
  const { data: seen } = await bob.from('reservations').select('id');
  check('un participant ne voit pas les réservations des autres', seen.length === 0);
  const { data: c } = await bob.rpc('cancel_reservation', { p_reservation_id: r1.reservation_id });
  check('un participant ne peut pas annuler la réservation d\'un autre', c?.outcome === 'not_found');
  const { data: c2 } = await bob.rpc('confirm_reservation', { p_reservation_id: r1.reservation_id });
  check('ni la confirmer', c2?.outcome === 'not_found');
  const { data: seenA } = await orgA.from('reservations').select('id').eq('event_id', evA.id);
  check('l\'organisateur voit les réservations de son événement', seenA.length === 1);
  const { data: seenB } = await orgB.from('reservations').select('id').eq('event_id', evA.id);
  check('un autre organisateur ne les voit pas', seenB.length === 0);
  const { data: stB } = await orgB.from('event_sales_by_channel').select('*').eq('event_id', evA.id);
  check('ni les statistiques par canal', stB.length === 0);
  const { error: eRes } = await alice.rpc('reseller_reserve', {
    p_channel_id: 'revendeur-a', p_request_id: uuid(), p_event_id: evA.id, p_buyer_email: 'x' });
  check('les fonctions revendeur ne sont pas appelables depuis le front', !!eRes);
}

console.log('\n4. Billets');
{
  const { data } = await alice.rpc('confirm_reservation', { p_reservation_id: r1.reservation_id });
  check('le participant confirme sa réservation', data?.outcome === 'confirmed', JSON.stringify(data));
  const { data: tA } = await alice.from('tickets').select('id, reservation_id');
  check('un billet est créé pour la réservation confirmée', tA.length === 1);
  const { data: tB } = await bob.from('tickets').select('id');
  check('un autre participant ne voit pas ce billet', tB.length === 0);
  const { data: tO } = await orgA.from('tickets').select('id');
  check('l\'organisateur non plus (billet réservé au titulaire)', tO.length === 0);
  const { error: eT } = await alice.from('tickets').insert({ reservation_id: r1.reservation_id });
  check('création manuelle de billet interdite', !!eT);
  // Le QR (si déjà généré) n'est téléchargeable que par son titulaire.
  const { data: files } = await admin.storage.from('tickets').list(alice.userId);
  if (files?.length) {
    const path = `${alice.userId}/${files[0].name}`;
    const { error: dlBob } = await bob.storage.from('tickets').download(path);
    check('le QR d\'Alice n\'est pas téléchargeable par Bob', !!dlBob);
  }
}

console.log('\n5. API revendeurs');
{
  const req = uuid();
  const buy = () => resellerCall('revendeur-a', 'POST', '/reservations',
    { event_id: evA.id, request_id: req, buyer_email: 'client@revendeur-a.test' });
  const first = await buy();
  const replay = await buy();   // le revendeur n'a pas reçu la réponse et renvoie
  check('vente revendeur A créée (201)', first.status === 201, JSON.stringify(first));
  check('demande rejouée : même réservation, pas de 2e place (200)',
    replay.status === 200 && replay.body.reservation_id === first.body.reservation_id);
  const resId = first.body.reservation_id;
  const salesB = await resellerCall('revendeur-b', 'GET', '/reservations');
  check('le revendeur B ne voit pas les ventes de A',
    salesB.status === 200 && !salesB.body.some((s) => s.reservation_id === resId));
  const confB = await resellerCall('revendeur-b', 'POST', `/reservations/${resId}/confirm`);
  check('le revendeur B ne peut pas confirmer une vente de A', confB.status === 404);
  const delB = await resellerCall('revendeur-b', 'DELETE', `/reservations/${resId}`);
  check('ni l\'annuler', delB.status === 404);
  const salesA = await resellerCall('revendeur-a', 'GET', '/reservations');
  check('le revendeur A voit sa vente', salesA.body.some((s) => s.reservation_id === resId));
  const conf = await resellerCall('revendeur-a', 'POST', `/reservations/${resId}/confirm`);
  const conf2 = await resellerCall('revendeur-a', 'POST', `/reservations/${resId}/confirm`);
  check('confirmation, puis confirmation rejouée sans effet', conf.status === 200 && conf2.status === 200
    && conf2.body.outcome === 'already_confirmed');
  const { data: st } = await orgA.from('event_sales_by_channel').select('*').eq('event_id', evA.id);
  const byCh = Object.fromEntries(st.map((s) => [s.channel_id, s.confirmed]));
  check('l\'organisateur voit les ventes par canal', byCh.site === 1 && byCh['revendeur-a'] === 1, JSON.stringify(st));
  const { data: e } = await bob.from('events').select('seats_taken, capacity').eq('id', evA.id).single();
  check('stock : 2 places prises sur 3 (et non 3)', e.seats_taken === 2, JSON.stringify(e));
  const direct = await fetch(`${SUPABASE_URL}/rest/v1/reservations?select=*`, {
    headers: { apikey: process.env.RESELLER_A_API_KEY, Authorization: `Bearer ${process.env.RESELLER_A_API_KEY}` } });
  check('la clé revendeur ne donne aucun accès direct à la base', direct.status === 401, `HTTP ${direct.status}`);
}

console.log('\n6. Remise en vente après 10 minutes');
{
  const { data: r } = await bob.rpc('reserve_seat', { p_event_id: evA.id, p_request_id: uuid() });
  check('Bob prend la dernière place (en attente)', r?.outcome === 'created', JSON.stringify(r));
  const carol = await userClient(`carol-${id}@test.local`, 'participant');
  const { data: full } = await carol.rpc('reserve_seat', { p_event_id: evA.id, p_request_id: uuid() });
  check('événement complet pour Carol', full?.outcome === 'sold_out', JSON.stringify(full));
  // On simule l'écoulement de 10 minutes (seul l'admin peut toucher expires_at).
  await admin.from('reservations').update({ expires_at: new Date(Date.now() - 1000).toISOString() })
    .eq('id', r.reservation_id);
  const { data: again } = await carol.rpc('reserve_seat', { p_event_id: evA.id, p_request_id: uuid() });
  check('la place non confirmée revient en vente : Carol l\'obtient', again?.outcome === 'created', JSON.stringify(again));
  const { data: late } = await bob.rpc('confirm_reservation', { p_reservation_id: r.reservation_id });
  check('Bob ne peut plus confirmer sa réservation expirée', late?.outcome === 'not_confirmable', JSON.stringify(late));
  const { data: c } = await alice.rpc('cancel_reservation', { p_reservation_id: r1.reservation_id });
  const { data: e } = await bob.from('events').select('seats_taken').eq('id', evA.id).single();
  check('annulation par Alice : la place est libérée', c?.outcome === 'cancelled' && e.seats_taken === 2, JSON.stringify(e));
}

console.log(`\n${ok} vérifications réussies, ${ko} échec(s)`);
process.exit(ko ? 1 : 0);
