import { LoaderCircle } from 'lucide-react';
import { fmt } from '../lib/format.js';

/**
 * Le billet papier : partie principale + talon détachable (perforation),
 * QR code sur le talon, tampon « Confirmé » quand le billet est prêt.
 *
 * status : 'ready' | 'generating' | 'pending' | 'sample'
 */
export default function Ticket({ title, startsAt, venue, holder, number, status, qrUrl, footer, tilt = 0 }) {
  return (
    <article className="ticket-box" style={tilt ? { transform: `rotate(${tilt}deg)` } : undefined}>
    <div className={`ticket ticket--${status}`}>
      <div className="ticket__main">
        <div className="ticket__kicker">Billetterie de l'association</div>
        <h3 className="ticket__title">{title}</h3>
        <dl className="ticket__facts">
          <div><dt>Date</dt><dd className="cap">{fmt.long(startsAt)}</dd></div>
          <div><dt>Ouverture</dt><dd className="mono">{fmt.time(startsAt)}</dd></div>
          <div><dt>Lieu</dt><dd>{venue}</dd></div>
          {holder && <div><dt>Titulaire</dt><dd>{holder}</dd></div>}
        </dl>
        {footer && <div className="ticket__footer">{footer}</div>}
      </div>

      <div className="ticket__stub">
        <div className="ticket__qr">
          {(status === 'ready' || status === 'sample') && qrUrl && <img src={qrUrl} alt={`QR code du billet ${number}`} />}
          {status === 'sample' && !qrUrl && <SampleQr />}
          {status === 'generating' && (
            <div className="ticket__qr-wait">
              <LoaderCircle className="spin" size={18} strokeWidth={1.5} />
              <span>Génération du QR</span>
            </div>
          )}
          {status === 'pending' && <div className="ticket__qr-wait"><span>QR après confirmation</span></div>}
        </div>
        <div className="ticket__stub-meta">
          <span className="mono">N° {number}</span>
          <span>Admis 1 personne</span>
        </div>
      </div>
      {(status === 'ready' || status === 'sample') && <span className="stamp" aria-hidden="true">Confirmé</span>}
    </div>
    </article>
  );
}

/** QR décoratif pour le billet d'exemple de l'écran de connexion. */
function SampleQr() {
  // motif déterministe, généré une fois
  const n = 21;
  const cells = [];
  let seed = 7;
  const rnd = () => { seed = (seed * 9301 + 49297) % 233280; return seed / 233280; };
  const finder = (x, y) => [[0, 0], [n - 7, 0], [0, n - 7]].some(([fx, fy]) =>
    x >= fx && x < fx + 7 && y >= fy && y < fy + 7);
  const finderOn = (x, y) => {
    for (const [fx, fy] of [[0, 0], [n - 7, 0], [0, n - 7]]) {
      const dx = x - fx, dy = y - fy;
      if (dx >= 0 && dx < 7 && dy >= 0 && dy < 7) {
        const ring = Math.min(dx, dy, 6 - dx, 6 - dy);
        return ring !== 1;
      }
    }
    return false;
  };
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const on = finder(x, y) ? finderOn(x, y) : rnd() > 0.52;
    if (on) cells.push(<rect key={`${x}-${y}`} x={x} y={y} width="1" height="1" />);
  }
  return <svg viewBox={`-1 -1 ${n + 2} ${n + 2}`} role="img" aria-label="Exemple de QR code">{cells}</svg>;
}
