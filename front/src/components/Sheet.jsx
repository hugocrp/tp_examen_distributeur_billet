import { useEffect, useRef } from 'react';
import { X } from 'lucide-react';

/** Panneau modal (dialog natif : focus piégé, Échap pour fermer). */
export default function Sheet({ open, onClose, title, children, variant = 'side' }) {
  const ref = useRef(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);

  return (
    <dialog ref={ref} className={`sheet sheet--${variant}`} onClose={onClose}
      onClick={(e) => { if (e.target === ref.current) onClose(); }}>
      <div className="sheet__inner">
        <header className="sheet__head">
          <h2>{title}</h2>
          <button className="icon-btn" onClick={onClose} aria-label="Fermer"><X size={18} strokeWidth={1.5} /></button>
        </header>
        {children}
      </div>
    </dialog>
  );
}
