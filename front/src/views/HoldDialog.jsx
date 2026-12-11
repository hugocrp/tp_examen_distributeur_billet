import { useState } from 'react';
import { supabase } from '../lib/supabase.js';
import { ticketNumber } from '../lib/format.js';
import Sheet from '../components/Sheet.jsx';
import Ticket from '../components/Ticket.jsx';
import Countdown from '../components/Countdown.jsx';
import { useToast } from '../components/Toasts.jsx';

/**
 * Juste après « Réserver » : la place est bloquée 10 minutes. On propose de
 * confirmer tout de suite ; le billet se génère ensuite sous les yeux de
 * l'utilisateur (statut poussé par Realtime).
 */
export default function HoldDialog({ reservationId, mine, user, onClose, onNavigate }) {
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const r = mine.items.find((x) => x.id === reservationId);
  if (!r) return null;

  const expired = r.status === 'pending' && new Date(r.expires_at) <= new Date();
  const status = r.status === 'pending' ? 'pending' : r.ticket?.status === 'ready' ? 'ready' : 'generating';

  async function confirm() {
    setBusy(true);
    const { data, error } = await supabase.rpc('confirm_reservation', { p_reservation_id: r.id });
    setBusy(false);
    if (error || !['confirmed', 'already_confirmed'].includes(data.outcome)) {
      toast(error?.message ?? 'Le délai est dépassé, la place a été remise en vente', { tone: 'error' });
      return;
    }
    await mine.reload();
  }

  const title = r.status === 'pending' ? 'Votre place est bloquée'
    : status === 'ready' ? 'Votre billet est prêt' : 'Place confirmée';

  return (
    <Sheet open onClose={onClose} title={title} variant="center">
      <div className="hold">
        <Ticket status={status} title={r.event?.title} startsAt={r.event?.starts_at} venue={r.event?.venue}
          holder={user.email} number={ticketNumber(r.ticket?.id ?? r.id)} qrUrl={r.qrUrl} />

        {r.status === 'pending' && !expired && (
          <>
            <p className="hold__text">
              Il vous reste <Countdown until={r.expires_at} onExpire={mine.reload} /> pour confirmer.
              Passé ce délai, la place revient automatiquement en vente.
            </p>
            <div className="actions">
              <button className="btn btn--accent btn--lg" onClick={confirm} disabled={busy}>
                {busy ? 'Confirmation…' : 'Confirmer ma place'}
              </button>
              <button className="btn btn--ghost btn--lg" onClick={onClose}>Plus tard</button>
            </div>
          </>
        )}
        {expired && <p className="hold__text">Le délai est dépassé : la place a été remise en vente.</p>}
        {r.status === 'confirmed' && (
          <>
            <p className="hold__text">
              {status === 'ready'
                ? 'Présentez ce QR code à l\'entrée. Vous le retrouvez à tout moment dans « Mes billets ».'
                : 'Le QR code est en cours de génération, il s\'affiche ici dans quelques secondes.'}
            </p>
            <div className="actions">
              <button className="btn btn--primary btn--lg" onClick={() => { onClose(); onNavigate('tickets'); }}>
                Voir mes billets
              </button>
              <button className="btn btn--ghost btn--lg" onClick={onClose}>Fermer</button>
            </div>
          </>
        )}
      </div>
    </Sheet>
  );
}
