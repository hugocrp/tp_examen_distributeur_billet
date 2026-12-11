// Données de démonstration (comptes de TEST locaux, à ne jamais réutiliser ailleurs).
//   npm run seed:demo
//
// La programmation utilise de vrais artistes et de vraies salles pour rendre la
// démo parlante, mais les dates, capacités et ventes sont FICTIVES : ce ne
// sont pas des dates de tournée réelles.
import { admin, userClient, resellerCall } from './lib.mjs';

export const DEMO_PASSWORD = 'demo-billetterie';
const accounts = [
  ['orga@demo.local', 'organizer'],
  ['orga2@demo.local', 'organizer'],
  ['alice@demo.local', 'participant'],
  ['bob@demo.local', 'participant'],
];

const clients = {};
for (const [email, role] of accounts) clients[email] = await userClient(email, role, DEMO_PASSWORD);
const orga = clients['orga@demo.local'];
const orga2 = clients['orga2@demo.local'];

// Date fictive : dans `days` jours, à `hour` heure de Paris (hiver, UTC+1).
const at = (days, hour, min = 0) => {
  const d = new Date(Date.now() + days * 864e5);
  d.setUTCHours(hour - 1, min, 0, 0);
  return d.toISOString();
};

// [organisateur, titre, lieu, capacité, date, places à vendre via les revendeurs]
const PROGRAMME = [
  // Vie de l'association
  [orga, 'Atelier sérigraphie', 'Local associatif', 5, at(12, 15), 0],
  [orga2, 'Conférence climat', 'Amphi B', 50, at(20, 19), 0],
  [orga, 'Concert de printemps', 'Salle des fêtes', 100, at(30, 20), 0],
  // Concerts (artistes réels, dates et ventes fictives)
  [orga, 'Tiakola · showcase acoustique', 'La Boule Noire, Paris', 60, at(9, 20), 56],
  [orga, 'Angèle', 'L\'Olympia, Paris', 120, at(16, 20), 74],
  [orga, 'Tiakola', 'Accor Arena, Paris', 400, at(23, 20), 212],
  [orga2, 'Ninho', 'Zénith de Paris', 300, at(37, 20), 96],
  [orga, 'Beyoncé', 'Stade de France, Saint-Denis', 1000, at(52, 21), 318],
  [orga2, 'Aya Nakamura', 'Paris La Défense Arena', 500, at(61, 20, 30), 140],
  [orga, 'Gims', 'Orange Vélodrome, Marseille', 800, at(74, 21), 95],
  [orga2, 'SDM', 'Zénith Toulouse Métropole', 250, at(88, 20), 31],
];

let created = 0;
const toSell = [];
for (const [client, title, venue, capacity, starts_at, sell] of PROGRAMME) {
  const { data: existing } = await admin.from('events').select('id').eq('title', title).eq('organizer_id', client.userId).maybeSingle();
  if (existing) continue;
  const { data, error } = await client.from('events').insert({ title, venue, capacity, starts_at }).select('id').single();
  if (error) throw error;
  created++;
  if (sell) toSell.push({ id: data.id, title, sell });
}

// Ventes simulées par les deux revendeurs, via leur API (aucun accès direct à la base).
for (const { id, title, sell } of toSell) {
  const jobs = Array.from({ length: sell }, (_, i) => async () => {
    const channel = i % 3 === 0 ? 'revendeur-b' : 'revendeur-a';
    const res = await resellerCall(channel, 'POST', '/reservations',
      { event_id: id, request_id: `demo-${id}-${i}`, buyer_email: `client${i}@${channel}.test` });
    // ~85 % des ventes sont confirmées, les autres restent en attente (10 min)
    if (res.status === 201 && i % 7 !== 0) {
      await resellerCall(channel, 'POST', `/reservations/${res.body.reservation_id}/confirm`);
    }
  });
  for (let k = 0; k < jobs.length; k += 25) await Promise.all(jobs.slice(k, k + 25).map((j) => j()));
  console.log(`  ${title} : ${sell} places vendues par les revendeurs`);
}

console.log(`${created} événement(s) créé(s).`);
console.log('Comptes de démo (mot de passe :', DEMO_PASSWORD + ')');
for (const [email, role] of accounts) console.log(`  ${role.padEnd(12)} ${email}`);
