import { useTween } from '../hooks/data.js';

/** Jauge de places : compteur qui glisse vers sa nouvelle valeur en temps réel. */
export default function Gauge({ capacity, taken, pulseKey, compact = false }) {
  const left = Math.max(0, capacity - taken);
  const shown = useTween(left);
  const ratio = capacity ? taken / capacity : 0;
  const low = left > 0 && left <= Math.max(3, Math.ceil(capacity * 0.1));

  return (
    <div className={`gauge ${compact ? 'gauge--compact' : ''} ${left === 0 ? 'gauge--full' : ''} ${low ? 'gauge--low' : ''}`}>
      <div className={`gauge__figure ${pulseKey ? 'is-pulsed' : ''}`} key={pulseKey}>
        <span className="gauge__num mono">{shown}</span>
        <span className="gauge__label">{left === 0 ? 'complet' : `place${shown > 1 ? 's' : ''} sur ${capacity}`}</span>
      </div>
      <div className="gauge__bar" role="meter" aria-valuemin={0} aria-valuemax={capacity} aria-valuenow={taken}
        aria-label={`${left} places restantes sur ${capacity}`}>
        <span style={{ transform: `scaleX(${ratio})` }} />
      </div>
    </div>
  );
}
