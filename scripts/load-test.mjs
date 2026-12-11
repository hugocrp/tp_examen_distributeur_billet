// =============================================================================
// Test de charge : 300 demandes simultanées sur 3 canaux, dont des rejouées,
// pour un événement de 100 places.
//   npm run test:load            (options : --no-confirm)
// Attendu : exactement 100 places vendues, aucun doublon, décompte par canal.
// Résultats écrits dans ../loadtest/ (JSON détaillé + résumé Markdown).
// =============================================================================
import fs from 'node:fs';
import path from 'node:path';
import { admin, userClient, resellerCall, runId } from './lib.mjs';

const CAPACITY = 100;
const PER_CHANNEL = 100;       // demandes par canal
const REPLAYS = 20;            // dont rejouées (même request_id)
const UNIQUE = PER_CHANNEL - REPLAYS;
const CONFIRM = !process.argv.includes('--no-confirm');
const id = runId();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

console.log(`Préparation (run ${id})…`);
const org = await userClient(`orga-load-${id}@test.local`, 'organizer');
const { data: event, error: evErr } = await org.from('events').insert({
  title: `Test de charge ${id}`, venue: 'Grande salle', capacity: CAPACITY,
  starts_at: new Date(Date.now() + 30 * 864e5).toISOString(),
}).select().single();
if (evErr) throw evErr;

// 80 participants distincts pour le canal « site » (connexions par lots).
const participants = [];
for (let i = 0; i < UNIQUE; i += 20) {
  participants.push(...await Promise.all(Array.from({ length: Math.min(20, UNIQUE - i) },
    (_, k) => userClient(`p${i + k}-${id}@test.local`, 'participant'))));
}
console.log(`  événement ${event.id} (${CAPACITY} places), ${participants.length} participants connectés`);

// --- Construction des 300 demandes -------------------------------------------
const requests = [];
for (let i = 0; i < UNIQUE; i++) {
  requests.push({ channel: 'site', request_id: `site-${id}-${i}`, client: participants[i], replay: false });
  requests.push({ channel: 'revendeur-a', request_id: `ra-${id}-${i}`, replay: false });
  requests.push({ channel: 'revendeur-b', request_id: `rb-${id}-${i}`, replay: false });
}
for (let i = 0; i < REPLAYS; i++) {
  // Le revendeur (ou le navigateur) n'a pas reçu la réponse : il renvoie la même demande.
  requests.push({ channel: 'site', request_id: `site-${id}-${i}`, client: participants[i], replay: true });
  requests.push({ channel: 'revendeur-a', request_id: `ra-${id}-${i}`, replay: true });
  requests.push({ channel: 'revendeur-b', request_id: `rb-${id}-${i}`, replay: true });
}
requests.sort(() => Math.random() - 0.5); // ordre d'arrivée aléatoire

async function sendOnce(r) {
  const t0 = performance.now();
  try {
    if (r.channel === 'site') {
      const { data, error } = await r.client.rpc('reserve_seat', { p_event_id: event.id, p_request_id: r.request_id });
      if (error) throw new Error(error.message);
      return { ...r, http: 200, outcome: data.outcome, reservation_id: data.reservation_id, ms: performance.now() - t0 };
    }
    const res = await resellerCall(r.channel, 'POST', '/reservations',
      { event_id: event.id, request_id: r.request_id, buyer_email: `${r.request_id}@client.test` });
    return { ...r, http: res.status, outcome: res.body?.outcome ?? res.body?.error,
      reservation_id: res.body?.reservation_id, ms: performance.now() - t0 };
  } catch (e) {
    const cause = e.cause?.code ?? e.cause?.message ?? e.message;
    return { ...r, http: 0, outcome: `erreur réseau: ${cause}`, ms: performance.now() - t0 };
  }
}

// Comportement d'un vrai client : sans réponse (erreur réseau), il renvoie la
// MÊME demande (même request_id), jusqu'à 3 fois. Les renvois sont comptés.
async function send(r) {
  const t0 = performance.now();
  const networkErrors = [];
  let res;
  for (let attempt = 1; attempt <= 3; attempt++) {
    res = await sendOnce(r);
    if (res.http !== 0) break;
    networkErrors.push(res.outcome);
    await sleep(100 * attempt);
  }
  return { ...res, attempts: networkErrors.length + 1, network_errors: networkErrors, ms: performance.now() - t0 };
}

// --- Tir : 300 demandes en même temps ------------------------------------------
console.log(`Envoi simultané de ${requests.length} demandes…`);
const t0 = performance.now();
const results = await Promise.all(requests.map(send));
const durationMs = performance.now() - t0;
results.forEach((r) => delete r.client);

// --- Vérifications (côté base, avec le service_role) ----------------------------
const { data: rows } = await admin.from('reservations')
  .select('id, channel_id, request_id, user_id, status').eq('event_id', event.id);
const { data: evAfter } = await admin.from('events').select('seats_taken, capacity').eq('id', event.id).single();

const active = rows.filter((r) => ['pending', 'confirmed'].includes(r.status));
const byChannel = {};
for (const ch of ['site', 'revendeur-a', 'revendeur-b']) {
  const res = results.filter((r) => r.channel === ch);
  byChannel[ch] = {
    demandes: res.length,
    rejouees: res.filter((r) => r.replay).length,
    places_en_base: active.filter((r) => r.channel_id === ch).length,
    reponses: Object.fromEntries(Object.entries(Object.groupBy(res, (r) => r.outcome)).map(([k, v]) => [k, v.length])),
  };
}

const keyCount = new Map();
rows.forEach((r) => keyCount.set(`${r.channel_id}|${r.request_id}`, (keyCount.get(`${r.channel_id}|${r.request_id}`) ?? 0) + 1));
const dupKeys = [...keyCount.values()].filter((n) => n > 1).length;
const userCount = new Map();
active.filter((r) => r.user_id).forEach((r) => userCount.set(r.user_id, (userCount.get(r.user_id) ?? 0) + 1));
const dupUsers = [...userCount.values()].filter((n) => n > 1).length;
// Chaque demande rejouée a-t-elle reçu la même réservation que l'originale ?
const resByKey = new Map();
let replayMismatch = 0;
for (const r of results.filter((x) => x.reservation_id)) {
  const k = `${r.channel}|${r.request_id}`;
  if (resByKey.has(k) && resByKey.get(k) !== r.reservation_id) replayMismatch++;
  resByKey.set(k, r.reservation_id);
}
const errors = results.filter((r) => r.http === 0 || r.http >= 500);
const lat = results.map((r) => r.ms).sort((a, b) => a - b);
const pct = (p) => Math.round(lat[Math.min(lat.length - 1, Math.floor(p * lat.length))]);

const checks = {
  'exactement 100 places vendues (réservations actives)': active.length === CAPACITY,
  'compteur seats_taken = 100 = capacité': evAfter.seats_taken === CAPACITY && evAfter.seats_taken === active.length,
  'aucun doublon (canal, request_id) en base': dupKeys === 0,
  'les demandes rejouées ont reçu la même réservation': replayMismatch === 0,
  'au plus une place par participant': dupUsers === 0,
  'aucune demande en échec final (après renvoi éventuel)': errors.length === 0,
};

// --- Phase 2 : confirmation des 100 ventes, génération des billets ---------------
let tickets = null;
if (CONFIRM && active.length) {
  console.log('Confirmation des ventes et génération des billets (OpenFaaS)…');
  const site = results.filter((r) => r.channel === 'site' && r.outcome === 'created');
  const resellers = results.filter((r) => r.channel !== 'site' && r.outcome === 'created');
  const siteClients = new Map(participants.map((p) => [p.userId, p]));
  const userOf = new Map(rows.map((r) => [r.id, r.user_id]));
  const t1 = performance.now();
  await Promise.all([
    ...site.map((r) => siteClients.get(userOf.get(r.reservation_id))
      .rpc('confirm_reservation', { p_reservation_id: r.reservation_id })),
    ...resellers.map((r) => resellerCall(r.channel, 'POST', `/reservations/${r.reservation_id}/confirm`)),
  ]);
  let ready = 0, total = 0;
  for (let i = 0; i < 120; i++) {
    const { data } = await admin.from('tickets').select('status, reservations!inner(event_id)')
      .eq('reservations.event_id', event.id);
    total = data.length;
    ready = data.filter((t) => t.status === 'ready').length;
    if (ready === CAPACITY) break;
    await sleep(1000);
  }
  tickets = { total, ready, seconds: ((performance.now() - t1) / 1000).toFixed(1) };
  checks['100 billets générés (un par vente, aucun en double)'] = total === CAPACITY && ready === CAPACITY;
}

// --- Rapport --------------------------------------------------------------------
const summary = {
  run: id, date: new Date().toISOString(), event_id: event.id, capacity: CAPACITY,
  requests: results.length, unique_requests: UNIQUE * 3, replayed_requests: REPLAYS * 3,
  duration_ms: Math.round(durationMs),
  network_retries: results.reduce((n, r) => n + r.network_errors.length, 0),
  network_error_causes: [...new Set(results.flatMap((r) => r.network_errors))],
  latency_ms: { p50: pct(0.5), p95: pct(0.95), max: Math.round(lat.at(-1)) },
  seats_taken: evAfter.seats_taken, active_reservations: active.length,
  rows_in_db: rows.length, by_channel: byChannel, tickets, checks,
  passed: Object.values(checks).every(Boolean),
};

const outDir = path.resolve(import.meta.dirname, '../loadtest');
fs.mkdirSync(path.join(outDir, 'runs'), { recursive: true });
fs.writeFileSync(path.join(outDir, 'runs', `${summary.date.replace(/[:.]/g, '-')}.json`),
  JSON.stringify({ summary, results }, null, 2));

const label = { site: 'Site (association)', 'revendeur-a': 'Revendeur A', 'revendeur-b': 'Revendeur B' };
const md = `# Résultats du test de charge

- Date : ${summary.date} — run \`${id}\`
- Événement : ${CAPACITY} places — **${results.length} demandes simultanées** (${summary.unique_requests} uniques + ${summary.replayed_requests} rejouées), 3 canaux
- Durée totale de la rafale : ${summary.duration_ms} ms — latence p50 ${summary.latency_ms.p50} ms, p95 ${summary.latency_ms.p95} ms, max ${summary.latency_ms.max} ms
- Renvois après erreur réseau (même request_id) : ${summary.network_retries}${summary.network_retries ? ` (causes : ${summary.network_error_causes.join(', ')})` : ''}

## Places vendues

**${active.length} / ${CAPACITY}** (compteur \`seats_taken\` = ${evAfter.seats_taken}, ${rows.length} lignes en base)

| Canal | Demandes | dont rejouées | Places obtenues | Réponses |
|---|---|---|---|---|
${Object.entries(byChannel).map(([ch, s]) => `| ${label[ch]} | ${s.demandes} | ${s.rejouees} | **${s.places_en_base}** | ${Object.entries(s.reponses).map(([k, v]) => `${k}: ${v}`).join(', ')} |`).join('\n')}
| **Total** | ${results.length} | ${summary.replayed_requests} | **${active.length}** | |

${tickets ? `## Billets\n\n${tickets.ready} billets prêts / ${tickets.total} créés, en ${tickets.seconds} s après confirmation (OpenFaaS asynchrone).\n` : ''}
## Vérifications

${Object.entries(checks).map(([k, v]) => `- ${v ? '✅' : '❌'} ${k}`).join('\n')}

Légende des réponses : \`created\` = place obtenue ; \`replayed\` = demande rejouée reconnue (même réservation renvoyée, aucune place en plus) ; \`sold_out\` = complet.

Détail de chaque requête : \`loadtest/runs/${summary.date.replace(/[:.]/g, '-')}.json\`
`;
fs.writeFileSync(path.join(outDir, 'RESULTS.md'), md);

console.log(md);
process.exit(summary.passed ? 0 : 1);
