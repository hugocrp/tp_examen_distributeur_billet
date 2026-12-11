import { useState } from 'react';
import { supabase } from '../lib/supabase.js';
import { effectiveStatus, fmt, plural, ticketNumber } from '../lib/format.js';
import Ticket from '../components/Ticket.jsx';
import Countdown from '../components/Countdown.jsx';
import Sheet from '../components/Sheet.jsx';
import { useToast } from '../components/Toasts.jsx';

export default function MyTicketsView({ user, mine, onNavigate }) {
  const { items, loading, reload } = mine;
  const [cancelling, setCancelling] = useState(null);
  const [busy, setBusy] = useState(null);
  const toast = useToast();

  const pending = items.filter((r) => effectiveStatus(r) === 'pending');
  const confirmed = items.filter((r) => r.status === 'confirmed')
    .sort((a, b) => a.event?.starts_at.localeCompare(b.event?.starts_at));
  const history = items.filter((r) => ['cancelled', 'expired'].includes(effectiveStatus(r)));

  async function confirm(r) {
    setBusy(r.id);
    const { data, error } = await supabase.rpc('confirm_reservation', { p_reservation_id: r.id });
    setBusy(null);
    if (error || data.outcome !== 'confirmed') {
      toast(error?.message ?? 'Le délai est dépassé, la place a été remise en vente', { tone: 'error' });
    } else {
      toast('Place confirmée, votre billet est en cours de génération');
    }
    reload();
  }

  async function cancel() {
    const r = cancelling;
    setBusy(r.id);
    const { data, error } = await supabase.rpc('cancel_reservation', { p_reservation_id: r.id });
    setBusy(null);
    setCancelling(null);
    if (error || data.outcome !== 'cancelled') toast(error?.message ?? 'Annulation impossible', { tone: 'error' });
    else toast('Réservation annulée, la place est remise en vente');
    reload();
  }

  return (
    <div className="page">
      <header className="page__head">
        <div>
          <h1 className="page__title">Mes billets</h1>
          <p className="page__sub">
            {loading ? 'Chargement…' : `${plural(confirmed.length, 'billet', 'billets')}${pending.length ? ` · ${pending.length} à confirmer` : ''}`}
          </p>
        </div>
      </header>

      {pending.length > 0 && (
        <section className="block">
          <h2 className="block__title">À confirmer</h2>
          <p className="block__sub">Une place réservée est bloquée 10 minutes. Sans confirmation, elle revient en vente.</p>
          <div className="tickets">
            {pending.map((r) => (
              <Ticket key={r.id} status="pending" title={r.event?.title} startsAt={r.event?.starts_at}
                venue={r.event?.venue} holder={user.email} number={ticketNumber(r.id)}
                footer={(
                  <>
                    <span className="hold-line">Expire dans <Countdown until={r.expires_at} onExpire={reload} /></span>
                    <span className="actions">
                      <button className="btn btn--accent" onClick={() => confirm(r)} disabled={busy === r.id}>Confirmer</button>
                      <button className="btn btn--text" onClick={() => setCancelling(r)}>Annuler</button>
                    </span>
                  </>
                )} />
            ))}
          </div>
        </section>
      )}

      <section className="block">
        {pending.length > 0 && <h2 className="block__title">Billets</h2>}
        {confirmed.length > 0 ? (
          <div className="tickets">
            {confirmed.map((r) => (
              <Ticket key={r.id} status={r.ticket?.status === 'ready' ? 'ready' : 'generating'}
                title={r.event?.title} startsAt={r.event?.starts_at} venue={r.event?.venue}
                holder={user.email} number={ticketNumber(r.ticket?.id ?? r.id)} qrUrl={r.qrUrl}
                footer={(
                  <>
                    <span className="muted">Confirmé le {fmt.dateTime(r.confirmed_at ?? r.created_at)}</span>
                    <button className="btn btn--text" onClick={() => setCancelling(r)}>Annuler la réservation</button>
                  </>
                )} />
            ))}
          </div>
        ) : !loading && pending.length === 0 && (
          <div className="empty">
            <p className="empty__title">Aucun billet pour l'instant</p>
            <p>Choisissez une date dans le programme : votre billet apparaîtra ici avec son QR code.</p>
            <button className="btn btn--primary" onClick={() => onNavigate('programme')}>Voir le programme</button>
          </div>
        )}
      </section>

      {history.length > 0 && (
        <details className="block history">
          <summary className="block__title">Historique <span className="mono muted">{history.length}</span></summary>
          <ul className="history__list">
            {history.map((r) => (
              <li key={r.id}>
                <span>{r.event?.title}</span>
                <span className="muted">{r.event && fmt.dateTime(r.event.starts_at)}</span>
                <span className={`tag tag--${effectiveStatus(r)}`}>{effectiveStatus(r) === 'cancelled' ? 'Annulée' : 'Expirée'}</span>
              </li>
            ))}
          </ul>
        </details>
      )}

      <Sheet open={!!cancelling} onClose={() => setCancelling(null)} title="Annuler la réservation" variant="center">
        {cancelling && (
          <div className="confirm">
            <p>
              Votre place pour <strong>{cancelling.event?.title}</strong> sera remise en vente
              {cancelling.status === 'confirmed' ? ' et le billet ne sera plus valable' : ''}.
            </p>
            <div className="actions">
              <button className="btn btn--danger" onClick={cancel} disabled={busy === cancelling.id}>Annuler la réservation</button>
              <button className="btn btn--ghost" onClick={() => setCancelling(null)}>Garder ma place</button>
            </div>
          </div>
        )}
      </Sheet>
    </div>
  );
}
