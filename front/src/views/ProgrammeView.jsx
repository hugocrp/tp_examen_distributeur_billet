import { useMemo, useState } from 'react';
import { ArrowRight, Clock, MapPin, Settings2 } from 'lucide-react';
import { supabase } from '../lib/supabase.js';
import { fmt, isActive, plural } from '../lib/format.js';
import Gauge from '../components/Gauge.jsx';
import { useToast } from '../components/Toasts.jsx';
import HoldDialog from './HoldDialog.jsx';

const MESSAGES = {
  sold_out: 'Cet événement vient d\'afficher complet',
  already_booked: 'Vous avez déjà une place pour cet événement',
  event_past: 'Cet événement est passé',
  event_not_found: 'Événement introuvable',
};

export default function ProgrammeView({ user, role, eventsState, mine, onNavigate }) {
  const { events, loading, live, pulse } = eventsState;
  const [holdId, setHoldId] = useState(null);
  const [busyId, setBusyId] = useState(null);
  const toast = useToast();

  const activeByEvent = useMemo(() => {
    const m = new Map();
    (mine?.items ?? []).filter(isActive).forEach((r) => m.set(r.event_id, r));
    return m;
  }, [mine?.items]);

  const period = events.length
    ? [fmt.monthYear(events[0].starts_at), fmt.monthYear(events.at(-1).starts_at)]
      .filter((v, i, a) => a.indexOf(v) === i).join(' – ')
    : null;

  async function reserve(ev) {
    setBusyId(ev.id);
    // Clé d'idempotence générée une fois par clic : si le réseau coupe et qu'on
    // renvoie, la base reconnaît la demande et ne prend pas de seconde place.
    const requestId = crypto.randomUUID();
    let res;
    for (let attempt = 1; attempt <= 3; attempt++) {
      res = await supabase.rpc('reserve_seat', { p_event_id: ev.id, p_request_id: requestId });
      if (!res.error || !/fetch|network/i.test(res.error.message)) break;
    }
    setBusyId(null);
    if (res.error) return toast(res.error.message, { tone: 'error' });
    if (res.data.outcome === 'created' || res.data.outcome === 'replayed') {
      await mine.reload();
      setHoldId(res.data.reservation_id);
    } else {
      toast(MESSAGES[res.data.outcome] ?? res.data.outcome, { tone: 'error' });
    }
  }

  return (
    <div className="page">
      <header className="page__head">
        <div>
          <h1 className="page__title">Programme</h1>
          <p className="page__sub">
            {loading ? 'Chargement…' : period ? `${period} · ${plural(events.length, 'événement', 'événements')}` : 'Aucun événement à venir'}
          </p>
        </div>
        <span className={`live ${live ? 'is-on' : ''}`} title="Places mises à jour en temps réel">
          <span className="live__dot" />{live ? 'Places en direct' : 'Connexion…'}
        </span>
      </header>

      <ol className="events">
        {events.map((ev, i) => {
          const left = ev.capacity - ev.seats_taken;
          const mineHere = activeByEvent.get(ev.id);
          const own = ev.organizer_id === user.id;
          return (
            <li key={ev.id} className="event" style={{ '--i': Math.min(i, 6) }}>
              <div className="event__date">
                <span className="event__wd">{fmt.weekday(ev.starts_at)}</span>
                <span className="event__day">{fmt.day(ev.starts_at)}</span>
                <span className="event__month">{fmt.month(ev.starts_at)}</span>
              </div>
              <div className="event__body">
                <h2 className="event__title">{ev.title}</h2>
                <p className="event__meta">
                  <span><Clock size={16} strokeWidth={1.5} />{fmt.time(ev.starts_at)}</span>
                  <span><MapPin size={16} strokeWidth={1.5} />{ev.venue}</span>
                </p>
              </div>
              <Gauge capacity={ev.capacity} taken={ev.seats_taken} pulseKey={pulse[ev.id]} />
              <div className="event__action">
                {role === 'participant' && mineHere && (
                  <button className="btn btn--ghost" onClick={() => onNavigate('tickets')}>
                    {mineHere.status === 'pending' ? 'À confirmer' : 'Votre billet'}<ArrowRight size={16} strokeWidth={1.5} />
                  </button>
                )}
                {role === 'participant' && !mineHere && left > 0 && (
                  <button className="btn btn--primary" disabled={busyId === ev.id} onClick={() => reserve(ev)}>
                    {busyId === ev.id ? 'Réservation…' : 'Réserver'}
                  </button>
                )}
                {role === 'participant' && !mineHere && left <= 0 && <span className="stamp stamp--inline">Complet</span>}
                {role === 'organizer' && own && (
                  <button className="btn btn--ghost" onClick={() => onNavigate('organizer', ev.id)}>
                    <Settings2 size={16} strokeWidth={1.5} />Gérer
                  </button>
                )}
              </div>
            </li>
          );
        })}
      </ol>

      {!loading && events.length === 0 && (
        <div className="empty">
          <p className="empty__title">Le programme est vide pour l'instant</p>
          <p>{role === 'organizer' ? 'Publiez le premier événement depuis « Mes événements ».' : 'Revenez bientôt : les prochaines dates arrivent.'}</p>
        </div>
      )}

      {holdId && <HoldDialog reservationId={holdId} mine={mine} user={user}
        onClose={() => setHoldId(null)} onNavigate={onNavigate} />}
    </div>
  );
}
