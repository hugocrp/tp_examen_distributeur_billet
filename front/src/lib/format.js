const tz = { timeZone: 'Europe/Paris' };

export const fmt = {
  day: (iso) => new Date(iso).toLocaleDateString('fr-FR', { ...tz, day: '2-digit' }),
  month: (iso) => new Date(iso).toLocaleDateString('fr-FR', { ...tz, month: 'short' }).replace('.', ''),
  weekday: (iso) => new Date(iso).toLocaleDateString('fr-FR', { ...tz, weekday: 'short' }).replace('.', ''),
  time: (iso) => new Date(iso).toLocaleTimeString('fr-FR', { ...tz, hour: '2-digit', minute: '2-digit' }),
  long: (iso) => new Date(iso).toLocaleDateString('fr-FR', { ...tz, weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }),
  dateTime: (iso) => new Date(iso).toLocaleString('fr-FR', { ...tz, day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }),
  monthYear: (iso) => new Date(iso).toLocaleDateString('fr-FR', { ...tz, month: 'long', year: 'numeric' }),
};

/** N° de billet lisible, dérivé de l'identifiant. */
export const ticketNumber = (id) => (id ?? '').replace(/-/g, '').slice(0, 8).toUpperCase().replace(/(.{4})/, '$1 ');

export const one = (x) => (Array.isArray(x) ? x[0] : x) ?? null;

export const CHANNELS = {
  site: { label: 'Site de l\'asso', short: 'Site' },
  'revendeur-a': { label: 'Revendeur A', short: 'Rev. A' },
  'revendeur-b': { label: 'Revendeur B', short: 'Rev. B' },
};

export const isActive = (r) =>
  r.status === 'confirmed' || (r.status === 'pending' && new Date(r.expires_at) > new Date());

export const effectiveStatus = (r) =>
  r.status === 'pending' && new Date(r.expires_at) <= new Date() ? 'expired' : r.status;

/** Pour <input type="datetime-local"> */
export const toLocalInput = (iso) => {
  const d = new Date(iso);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
};

export const plural = (n, one, many) => `${n} ${n > 1 ? many : one}`;
