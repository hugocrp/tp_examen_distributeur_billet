// Le front ne détient que l'URL et la clé PUBLIQUE (anon). Il n'est pas une
// barrière de sécurité : rôles, cloisonnement et stock sont contrôlés par
// Postgres (RLS + fonctions). Masquer un bouton ici n'empêche rien.
import { createClient } from '@supabase/supabase-js';

export const supabase = createClient(
  import.meta.env.VITE_SUPABASE_URL,
  import.meta.env.VITE_SUPABASE_ANON_KEY,
);
