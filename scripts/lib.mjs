// Outils communs aux scripts (tests, simulateur revendeur, test de charge).
// Les secrets viennent de ../.env (chargé par `node --env-file`), jamais du code.
import { createClient } from '@supabase/supabase-js';

export const SUPABASE_URL = process.env.SUPABASE_URL;
const ANON = process.env.SUPABASE_ANON_KEY;
const SERVICE = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!SUPABASE_URL || !ANON || !SERVICE) {
  console.error('Variables manquantes : lancer ./scripts/setup.sh');
  process.exit(1);
}

export const RESELLER_API = `${SUPABASE_URL}/functions/v1/reseller-api`;
export const RESELLER_KEYS = {
  'revendeur-a': process.env.RESELLER_A_API_KEY,
  'revendeur-b': process.env.RESELLER_B_API_KEY,
};

const opts = { auth: { persistSession: false, autoRefreshToken: false } };

/** Client administrateur (service_role) : réservé aux scripts, jamais au front. */
export const admin = createClient(SUPABASE_URL, SERVICE, opts);

/** Client anonyme, exactement ce que possède le front avant connexion. */
export const anonClient = () => createClient(SUPABASE_URL, ANON, opts);

/** Crée (ou réutilise) un utilisateur confirmé et renvoie un client connecté. */
export async function userClient(email, role, password = 'motdepasse-test') {
  const { error } = await admin.auth.admin.createUser({
    email, password, email_confirm: true, user_metadata: { role },
  });
  if (error && !/already/i.test(error.message)) throw error;
  const client = anonClient();
  const { data, error: e2 } = await client.auth.signInWithPassword({ email, password });
  if (e2) throw e2;
  client.userId = data.user.id;
  client.email = email;
  return client;
}

/** Appel de l'API revendeur, comme le ferait un partenaire. */
export async function resellerCall(channel, method, path, body) {
  const res = await fetch(`${RESELLER_API}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', 'x-api-key': RESELLER_KEYS[channel] },
    body: body ? JSON.stringify(body) : undefined,
  });
  let json = null;
  try { json = await res.json(); } catch { /* corps vide */ }
  return { status: res.status, body: json };
}

export const runId = () => Date.now().toString(36);
