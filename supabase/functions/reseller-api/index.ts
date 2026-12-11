// =============================================================================
// API des revendeurs partenaires (Supabase Edge Function, Deno)
// =============================================================================
// Authentification : en-tête `x-api-key` (clé propre à chaque revendeur).
// Seul le hash SHA-256 de la clé est stocké en base. Le canal de vente est
// DÉDUIT de la clé : un revendeur ne voit et ne modifie que ses ventes.
//
//   GET    /events                         événements à venir + places restantes
//   POST   /reservations                   { event_id, request_id, buyer_email }
//                                          (ou en-tête Idempotency-Key)
//   GET    /reservations                   mes ventes
//   POST   /reservations/:id/confirm       confirmer (dans les 10 minutes)
//   DELETE /reservations/:id               annuler (remet la place en vente)
//   GET    /reservations/:id/ticket        URL signée (60 s) du QR code
//
// La logique de stock n'est PAS ici : elle est dans Postgres (fonctions
// atomiques). Cette fonction ne fait qu'authentifier et traduire en HTTP.
// =============================================================================
import { createClient } from 'npm:@supabase/supabase-js@2';

const db = createClient(
  Deno.env.get('SUPABASE_URL')!,
  Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, // injectée par Supabase, jamais dans le code
  { auth: { persistSession: false } },
);

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });

async function sha256(text: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function authenticate(req: Request): Promise<string | null> {
  const key = req.headers.get('x-api-key');
  if (!key || key.length < 16 || key.length > 200) return null;
  const { data, error } = await db.rpc('reseller_channel_for_key', { p_api_key_hash: await sha256(key) });
  if (error) throw error;
  return data ?? null;
}

// Traduction des résultats métier en codes HTTP.
const STATUS_BY_OUTCOME: Record<string, number> = {
  created: 201,
  replayed: 200,
  confirmed: 200,
  already_confirmed: 200,
  cancelled: 200,
  sold_out: 409,
  not_confirmable: 409,
  not_cancellable: 409,
  already_booked: 409,
  event_not_found: 404,
  not_found: 404,
  event_past: 410,
};

function fromOutcome(result: { outcome: string }) {
  const status = STATUS_BY_OUTCOME[result.outcome] ?? 500;
  const headers: Record<string, string> = {};
  if (result.outcome === 'replayed' || result.outcome === 'already_confirmed') {
    headers['Idempotent-Replayed'] = 'true';
  }
  return json(status, result, headers);
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

Deno.serve(async (req) => {
  try {
    const channel = await authenticate(req);
    if (!channel) return json(401, { error: 'clé API absente ou invalide' });

    // /reseller-api/xxx  ->  xxx
    const path = new URL(req.url).pathname.replace(/^.*?\/reseller-api/, '').replace(/\/+$/, '') || '/';
    const parts = path.split('/').filter(Boolean);

    // GET /events
    if (req.method === 'GET' && path === '/events') {
      const { data, error } = await db.rpc('reseller_events');
      if (error) throw error;
      return json(200, data);
    }

    // POST /reservations
    if (req.method === 'POST' && path === '/reservations') {
      const body = await req.json().catch(() => ({}));
      const requestId = req.headers.get('idempotency-key') ?? body.request_id;
      if (!requestId || typeof requestId !== 'string' || requestId.length > 200) {
        return json(400, { error: 'request_id (ou en-tête Idempotency-Key) obligatoire' });
      }
      if (!UUID.test(body.event_id ?? '')) return json(400, { error: 'event_id invalide' });
      const { data, error } = await db.rpc('reseller_reserve', {
        p_channel_id: channel,
        p_request_id: requestId,
        p_event_id: body.event_id,
        p_buyer_email: typeof body.buyer_email === 'string' ? body.buyer_email.slice(0, 320) : null,
      });
      if (error) throw error;
      return fromOutcome(data);
    }

    // GET /reservations
    if (req.method === 'GET' && path === '/reservations') {
      const { data, error } = await db.rpc('reseller_sales', { p_channel_id: channel });
      if (error) throw error;
      return json(200, data);
    }

    // /reservations/:id[/confirm|/ticket]
    if (parts[0] === 'reservations' && parts[1]) {
      const id = parts[1];
      if (!UUID.test(id)) return json(400, { error: 'identifiant invalide' });

      if (req.method === 'POST' && parts[2] === 'confirm' && parts.length === 3) {
        const { data, error } = await db.rpc('reseller_confirm', { p_channel_id: channel, p_reservation_id: id });
        if (error) throw error;
        return fromOutcome(data);
      }

      if (req.method === 'DELETE' && parts.length === 2) {
        const { data, error } = await db.rpc('reseller_cancel', { p_channel_id: channel, p_reservation_id: id });
        if (error) throw error;
        return fromOutcome(data);
      }

      if (req.method === 'GET' && parts[2] === 'ticket' && parts.length === 3) {
        const { data, error } = await db
          .from('tickets')
          .select('id, status, qr_path, reservations!inner(channel_id)')
          .eq('reservation_id', id)
          .eq('reservations.channel_id', channel) // cloisonnement par canal
          .maybeSingle();
        if (error) throw error;
        if (!data) return json(404, { error: 'billet introuvable' });
        if (data.status !== 'ready') return json(202, { status: data.status });
        const { data: signed, error: e2 } = await db.storage.from('tickets').createSignedUrl(data.qr_path!, 60);
        if (e2) throw e2;
        return json(200, { status: 'ready', ticket_id: data.id, qr_url: signed.signedUrl });
      }
    }

    return json(404, { error: 'route inconnue' });
  } catch (err) {
    console.error(err);
    return json(500, { error: 'erreur interne' });
  }
});
