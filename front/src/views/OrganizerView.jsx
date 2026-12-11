import { useEffect, useState } from 'react';
import { Clock, MapPin, Pencil, Plus } from 'lucide-react';
import { supabase } from '../lib/supabase.js';
import { CHANNELS, effectiveStatus, fmt, plural, toLocalInput } from '../lib/format.js';
import { useBookings } from '../hooks/data.js';
import Gauge from '../components/Gauge.jsx';
import Sheet from '../components/Sheet.jsx';
import { useToast } from '../components/Toasts.jsx';

export default function OrganizerView({ user, eventsState, selectedId, onSelect }) {
  const { events, pulse, reload } = eventsState;
  const mine = events.filter((e) => e.organizer_id === user.id);
  const selected = mine.find((e) => e.id === selectedId) ?? mine[0];
  const [editing, setEditing] = useState(null); // null | 'new' | event

  return (
    <div className="page">
      <header className="page__head">
        <div>
          <h1 className="page__title">Mes événements</h1>
          <p className="page__sub">{plural(mine.length, 'événement à venir', 'événements à venir')} · ventes de tous les canaux</p>
        </div>
        <button className="btn btn--primary" onClick={() => setEditing('new')}>
          <Plus size={16} strokeWidth={1.5} />Nouvel événement
        </button>
      </header>

      {mine.length === 0 ? (
        <div className="empty">
          <p className="empty__title">Aucun événement publié</p>
          <p>Créez votre premier événement : il apparaîtra aussitôt dans le programme et chez les revendeurs.</p>
          <button className="btn btn--primary" onClick={() => setEditing('new')}>Nouvel événement</button>
        </div>
      ) : (
        <div className="split">
          <ul className="picker" aria-label="Mes événements">
            {mine.map((ev) => (
              <li key={ev.id}>
                <button className={`picker__item ${ev.id === selected?.id ? 'is-on' : ''}`} onClick={() => onSelect(ev.id)}>
                  <span className="picker__date mono">{fmt.day(ev.starts_at)} {fmt.month(ev.starts_at)}</span>
                  <span className="picker__title">{ev.title}</span>
                  <Gauge capacity={ev.capacity} taken={ev.seats_taken} pulseKey={pulse[ev.id]} compact />
                </button>
              </li>
            ))}
          </ul>
          {selected && <EventDetail key={selected.id} ev={selected} pulseKey={pulse[selected.id]} onEdit={() => setEditing(selected)} />}
        </div>
      )}

      <Sheet open={!!editing} onClose={() => setEditing(null)}
        title={editing === 'new' ? 'Nouvel événement' : 'Modifier l\'événement'}>
        {editing && (
          <EventForm event={editing === 'new' ? null : editing}
            onDone={(id) => { setEditing(null); reload(); if (id) onSelect(id); }} />
        )}
      </Sheet>
    </div>
  );
}

function EventDetail({ ev, pulseKey, onEdit }) {
  const { rows, stats, loading } = useBookings(ev.id);
  const [filter, setFilter] = useState('all');

  const byChannel = Object.keys(CHANNELS).map((id) => {
    const s = stats.find((x) => x.channel_id === id) ?? { confirmed: 0, pending: 0, cancelled: 0, expired: 0 };
    return { id, ...s };
  });
  const confirmed = byChannel.reduce((n, c) => n + c.confirmed, 0);
  const pending = byChannel.reduce((n, c) => n + c.pending, 0);
  const shown = filter === 'all' ? rows : rows.filter((r) => r.channel_id === filter);

  return (
    <section className="detail">
      <header className="detail__head">
        <div>
          <h2 className="detail__title">{ev.title}</h2>
          <p className="event__meta">
            <span><Clock size={16} strokeWidth={1.5} />{fmt.long(ev.starts_at)}, {fmt.time(ev.starts_at)}</span>
            <span><MapPin size={16} strokeWidth={1.5} />{ev.venue}</span>
          </p>
        </div>
        <button className="btn btn--ghost" onClick={onEdit}><Pencil size={16} strokeWidth={1.5} />Modifier</button>
      </header>

      <div className="figures">
        <div className="figure figure--gauge">
          <span className="figure__label">Places restantes</span>
          <Gauge capacity={ev.capacity} taken={ev.seats_taken} pulseKey={pulseKey} />
        </div>
        <div className="figure">
          <span className="figure__label">Confirmées</span>
          <span className="figure__value mono">{confirmed}</span>
        </div>
        <div className="figure">
          <span className="figure__label">En attente</span>
          <span className="figure__value mono">{pending}</span>
        </div>
      </div>

      <div className="channels">
        <h3 className="block__title">Ventes par canal</h3>
        <div className="stack" role="img" aria-label="Répartition des places par canal">
          {byChannel.map((c) => (
            <span key={c.id} className={`stack__seg ch-${c.id}`}
              style={{ flexGrow: c.confirmed + c.pending, '--pending': c.confirmed + c.pending ? c.pending / (c.confirmed + c.pending) : 0 }} />
          ))}
          <span className="stack__free" style={{ flexGrow: Math.max(0, ev.capacity - ev.seats_taken) }} />
        </div>
        <table className="legend">
          <thead><tr><th>Canal</th><th>Confirmées</th><th>En attente</th><th>Annulées</th><th>Expirées</th></tr></thead>
          <tbody>
            {byChannel.map((c) => (
              <tr key={c.id}>
                <td><span className={`swatch ch-${c.id}`} />{CHANNELS[c.id].label}</td>
                <td className="mono">{c.confirmed}</td>
                <td className="mono">{c.pending}</td>
                <td className="mono muted">{c.cancelled}</td>
                <td className="mono muted">{c.expired}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="bookings">
        <div className="bookings__head">
          <h3 className="block__title">Réservations <span className="mono muted">{shown.length}</span></h3>
          <div className="segmented segmented--sm" role="tablist" aria-label="Filtrer par canal">
            <button role="tab" aria-selected={filter === 'all'} onClick={() => setFilter('all')}>Tous</button>
            {Object.entries(CHANNELS).map(([id, c]) => (
              <button key={id} role="tab" aria-selected={filter === id} onClick={() => setFilter(id)}>{c.short}</button>
            ))}
          </div>
        </div>
        <div className="table-wrap">
          <table className="table">
            <thead><tr><th>Acheteur</th><th>Canal</th><th>Statut</th><th className="num">Réservée le</th></tr></thead>
            <tbody>
              {shown.map((r) => {
                const st = effectiveStatus(r);
                return (
                  <tr key={r.id}>
                    <td>{r.buyer_email ?? <span className="muted">—</span>}</td>
                    <td><span className={`swatch ch-${r.channel_id}`} />{CHANNELS[r.channel_id]?.short ?? r.channel_id}</td>
                    <td><span className={`tag tag--${st}`}>{STATUS[st]}</span></td>
                    <td className="num mono muted">{fmt.dateTime(r.created_at)}</td>
                  </tr>
                );
              })}
              {!loading && shown.length === 0 && (
                <tr><td colSpan={4} className="muted table__empty">Aucune réservation pour le moment</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  );
}

const STATUS = { pending: 'En attente', confirmed: 'Confirmée', cancelled: 'Annulée', expired: 'Expirée' };

function EventForm({ event, onDone }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const toast = useToast();
  useEffect(() => setError(null), [event]);

  async function submit(e) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const fields = {
      title: f.get('title').trim(),
      venue: f.get('venue').trim(),
      capacity: Number(f.get('capacity')),
      starts_at: new Date(f.get('starts_at')).toISOString(),
    };
    setBusy(true);
    const res = event
      ? await supabase.from('events').update(fields).eq('id', event.id).select('id').single()
      : await supabase.from('events').insert(fields).select('id').single();
    setBusy(false);
    if (res.error) {
      return setError(/seats_within_capacity/.test(res.error.message)
        ? `La capacité ne peut pas descendre sous les ${event.seats_taken} places déjà prises`
        : res.error.message);
    }
    toast(event ? 'Événement mis à jour' : 'Événement publié dans le programme');
    onDone(res.data.id);
  }

  return (
    <form className="form" onSubmit={submit}>
      <label className="field">
        <span>Titre</span>
        <input name="title" required maxLength={200} defaultValue={event?.title} placeholder="Concert de printemps" />
      </label>
      <label className="field">
        <span>Date et heure</span>
        <input name="starts_at" type="datetime-local" required defaultValue={event ? toLocalInput(event.starts_at) : ''} />
      </label>
      <label className="field">
        <span>Lieu</span>
        <input name="venue" required maxLength={200} defaultValue={event?.venue} placeholder="Salle des fêtes" />
      </label>
      <label className="field">
        <span>Capacité</span>
        <input name="capacity" type="number" min={event?.seats_taken || 1} required defaultValue={event?.capacity} />
        {event && <small className="hint">{event.seats_taken} places déjà prises, tous canaux confondus</small>}
      </label>
      {error && <p className="form__error" role="alert">{error}</p>}
      <div className="actions">
        <button className="btn btn--primary btn--lg" disabled={busy}>{event ? 'Enregistrer' : 'Publier l\'événement'}</button>
      </div>
    </form>
  );
}
