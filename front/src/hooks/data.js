import { useCallback, useEffect, useRef, useState } from 'react';
import { supabase } from '../lib/supabase.js';
import { one } from '../lib/format.js';

/** Session + rôle (lu dans `profiles`, jamais dans les user_metadata). */
export function useSession() {
  const [state, setState] = useState({ loading: true, user: null, role: null });

  useEffect(() => {
    let current;
    const apply = async (session) => {
      const user = session?.user ?? null;
      if (user?.id === current && user) return; // simple rafraîchissement de jeton
      current = user?.id;
      if (!user) return setState({ loading: false, user: null, role: null });
      const { data } = await supabase.from('profiles').select('role').eq('id', user.id).maybeSingle();
      if (!data) {
        // Session orpheline (compte supprimé, base recréée…) : on repart proprement.
        current = undefined;
        await supabase.auth.signOut({ scope: 'local' }); // le compte n'existe plus côté serveur
        return setState({ loading: false, user: null, role: null });
      }
      setState({ loading: false, user, role: data.role });
    };
    supabase.auth.getSession().then(({ data }) => apply(data.session));
    const { data: sub } = supabase.auth.onAuthStateChange((_e, session) => {
      // ne pas appeler Supabase de façon synchrone dans ce callback
      setTimeout(() => apply(session), 0);
    });
    return () => sub.subscription.unsubscribe();
  }, []);

  return state;
}

/** Événements à venir, tenus à jour par Supabase Realtime (RLS appliquée). */
export function useEvents(user) {
  const [events, setEvents] = useState([]);
  const [loading, setLoading] = useState(true);
  const [live, setLive] = useState(false);
  const [pulse, setPulse] = useState({}); // id -> horodatage du dernier changement

  const load = useCallback(async () => {
    const { data } = await supabase.from('events').select('*')
      .gt('starts_at', new Date().toISOString()).order('starts_at');
    setEvents(data ?? []);
    setLoading(false);
  }, []);

  useEffect(() => {
    if (!user) return undefined;
    load();
    const channel = supabase
      .channel('events-live')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'events' }, (payload) => {
        setEvents((list) => {
          if (payload.eventType === 'DELETE') return list.filter((e) => e.id !== payload.old.id);
          const ev = payload.new;
          const others = list.filter((e) => e.id !== ev.id);
          if (new Date(ev.starts_at) <= new Date()) return others;
          return [...others, ev].sort((a, b) => a.starts_at.localeCompare(b.starts_at));
        });
        if (payload.new?.id) setPulse((p) => ({ ...p, [payload.new.id]: Date.now() }));
      })
      .subscribe((status) => setLive(status === 'SUBSCRIBED'));
    return () => { supabase.removeChannel(channel); };
  }, [user, load]);

  return { events, loading, live, pulse, reload: load };
}

/** Réservations + billets du participant connecté (temps réel). */
export function useMyReservations(user, enabled) {
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const urls = useRef(new Map());

  const load = useCallback(async () => {
    if (!user) return;
    const { data } = await supabase
      .from('reservations')
      .select('id, event_id, status, expires_at, created_at, confirmed_at, events(title, starts_at, venue), tickets(id, status, qr_path)')
      .eq('user_id', user.id)
      .order('created_at', { ascending: false });
    const rows = data ?? [];
    // URL signée (1 h) pour chaque QR prêt : la policy Storage vérifie le titulaire.
    await Promise.all(rows.map(async (r) => {
      const t = one(r.tickets);
      if (t?.status === 'ready' && t.qr_path && !urls.current.has(t.qr_path)) {
        const { data: s } = await supabase.storage.from('tickets').createSignedUrl(t.qr_path, 3600);
        if (s) urls.current.set(t.qr_path, s.signedUrl);
      }
    }));
    setItems(rows.map((r) => {
      const t = one(r.tickets);
      return { ...r, event: one(r.events), ticket: t, qrUrl: t?.qr_path ? urls.current.get(t.qr_path) : null };
    }));
    setLoading(false);
  }, [user]);

  useEffect(() => {
    if (!user || !enabled) return undefined;
    load();
    const channel = supabase
      .channel('my-tickets')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'tickets', filter: `holder_id=eq.${user.id}` }, load)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'reservations', filter: `user_id=eq.${user.id}` }, load)
      .subscribe();
    return () => { supabase.removeChannel(channel); };
  }, [user, enabled, load]);

  return { items, loading, reload: load };
}

/** Réservations d'un événement de l'organisateur + décompte par canal (temps réel). */
export function useBookings(eventId) {
  const [rows, setRows] = useState([]);
  const [stats, setStats] = useState([]);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    if (!eventId) return;
    const [{ data: r }, { data: s }] = await Promise.all([
      supabase.from('reservations').select('id, channel_id, buyer_email, status, expires_at, created_at')
        .eq('event_id', eventId).order('created_at', { ascending: false }),
      supabase.from('event_sales_by_channel').select('*').eq('event_id', eventId),
    ]);
    setRows(r ?? []);
    setStats(s ?? []);
    setLoading(false);
  }, [eventId]);

  useEffect(() => {
    if (!eventId) return undefined;
    setLoading(true);
    load();
    const channel = supabase
      .channel(`bookings-${eventId}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'reservations', filter: `event_id=eq.${eventId}` }, load)
      .subscribe();
    return () => { supabase.removeChannel(channel); };
  }, [eventId, load]);

  return { rows, stats, loading };
}

/** Horloge partagée pour les comptes à rebours. */
export function useNow(ms = 1000) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}

/** Valeur qui glisse vers sa cible (compteur de places). */
export function useTween(value, duration = 500) {
  const [shown, setShown] = useState(value);
  const from = useRef(value);
  useEffect(() => {
    const start = performance.now();
    const a = from.current;
    if (a === value) return undefined;
    let raf;
    const step = (t) => {
      const k = Math.min(1, (t - start) / duration);
      const eased = 1 - (1 - k) ** 3;
      const v = Math.round(a + (value - a) * eased);
      setShown(v);
      from.current = v;
      if (k < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [value, duration]);
  return shown;
}
