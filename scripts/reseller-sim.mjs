// Simulateur d'un revendeur partenaire. Il ne connaît que SA clé API et
// l'URL de l'API revendeur : aucun accès à la base.
//
//   npm run reseller -- <revendeur-a|revendeur-b> events
//   npm run reseller -- <revendeur>  buy <event_id> [nombre] [--confirm]
//   npm run reseller -- <revendeur>  sales
//   npm run reseller -- <revendeur>  confirm <reservation_id>
//   npm run reseller -- <revendeur>  cancel  <reservation_id>
//   npm run reseller -- <revendeur>  ticket  <reservation_id>
import { resellerCall, RESELLER_KEYS } from './lib.mjs';

const [channel, cmd, arg, nArg] = process.argv.slice(2);
const confirm = process.argv.includes('--confirm');
if (!RESELLER_KEYS[channel] || !cmd) {
  console.log('usage : npm run reseller -- <revendeur-a|revendeur-b> <events|buy|sales|confirm|cancel|ticket> [args]');
  process.exit(1);
}
const show = ({ status, body }) => console.log(`HTTP ${status}`, JSON.stringify(body, null, 2));

switch (cmd) {
  case 'events': show(await resellerCall(channel, 'GET', '/events')); break;
  case 'sales': show(await resellerCall(channel, 'GET', '/reservations')); break;
  case 'confirm': show(await resellerCall(channel, 'POST', `/reservations/${arg}/confirm`)); break;
  case 'cancel': show(await resellerCall(channel, 'DELETE', `/reservations/${arg}`)); break;
  case 'ticket': show(await resellerCall(channel, 'GET', `/reservations/${arg}/ticket`)); break;
  case 'buy': {
    const n = Number(nArg ?? 1);
    for (let i = 0; i < n; i++) {
      // Chaque vente a son identifiant de demande : en cas de timeout, le
      // revendeur renvoie la MÊME demande (même request_id) sans risque.
      const request_id = `${channel}-${crypto.randomUUID()}`;
      let res;
      for (let attempt = 1; attempt <= 3; attempt++) {
        try {
          res = await resellerCall(channel, 'POST', '/reservations',
            { event_id: arg, request_id, buyer_email: `client${i}@${channel}.test` });
          break;
        } catch (e) {
          console.warn(`  pas de réponse (essai ${attempt}), on renvoie la même demande…`);
        }
      }
      console.log(`vente ${i + 1}/${n} : HTTP ${res?.status} ${res?.body?.outcome ?? ''} ${res?.body?.reservation_id ?? ''}`);
      if (confirm && res?.status === 201) {
        const c = await resellerCall(channel, 'POST', `/reservations/${res.body.reservation_id}/confirm`);
        console.log(`  confirmation : HTTP ${c.status} ${c.body?.outcome}`);
      }
    }
    break;
  }
  default: console.log('commande inconnue');
}
