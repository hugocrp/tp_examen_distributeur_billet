import { useEffect, useRef } from 'react';
import { useNow } from '../hooks/data.js';

/** Temps restant avant remise en vente (10 min après la réservation). */
export default function Countdown({ until, onExpire }) {
  const now = useNow();
  const ms = new Date(until) - now;
  const fired = useRef(false);

  useEffect(() => {
    if (ms <= 0 && !fired.current) {
      fired.current = true;
      onExpire?.();
    }
  }, [ms, onExpire]);

  if (ms <= 0) return <span className="mono countdown countdown--over">00:00</span>;
  const m = Math.floor(ms / 60000);
  const s = Math.floor(ms / 1000) % 60;
  return (
    <span className={`mono countdown ${ms < 120000 ? 'countdown--late' : ''}`}>
      {String(m).padStart(2, '0')}:{String(s).padStart(2, '0')}
    </span>
  );
}
