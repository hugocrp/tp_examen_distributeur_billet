import { useState } from 'react';
import { CalendarPlus, Ticket as TicketIcon } from 'lucide-react';
import { supabase } from '../lib/supabase.js';
import { useToast } from '../components/Toasts.jsx';
import Ticket from '../components/Ticket.jsx';
import Logo from '../components/Logo.jsx';

const SAMPLE_DATE = (() => {
  const d = new Date();
  d.setDate(d.getDate() + 30);
  d.setHours(20, 0, 0, 0);
  return d.toISOString();
})();

export default function AuthView() {
  const [mode, setMode] = useState('login');
  const [role, setRole] = useState('participant');
  const [busy, setBusy] = useState(false);
  const toast = useToast();

  async function submit(e) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const email = f.get('email');
    const password = f.get('password');
    setBusy(true);
    const { error } = mode === 'login'
      ? await supabase.auth.signInWithPassword({ email, password })
      // Le rôle n'est lu qu'une fois, par le trigger d'inscription, puis figé en base.
      : await supabase.auth.signUp({ email, password, options: { data: { role } } });
    setBusy(false);
    if (error) {
      const msg = /invalid login/i.test(error.message) ? 'E-mail ou mot de passe incorrect'
        : /already registered/i.test(error.message) ? 'Un compte existe déjà avec cet e-mail'
          : error.message;
      toast(msg, { tone: 'error' });
    }
  }

  return (
    <div className="auth">
      <section className="auth__panel">
        <Logo />
        <div className="auth__intro">
          <h1 className="display">Une place pour chaque soirée de l'association</h1>
          <p className="lede">Concerts, conférences et ateliers : réservez en ligne, confirmez en un clic, présentez votre billet à l'entrée.</p>
        </div>

        <div className="segmented" role="tablist" aria-label="Connexion ou inscription">
          <button role="tab" aria-selected={mode === 'login'} onClick={() => setMode('login')}>Se connecter</button>
          <button role="tab" aria-selected={mode === 'signup'} onClick={() => setMode('signup')}>Créer un compte</button>
        </div>

        <form className="form" onSubmit={submit} key={mode}>
          <label className="field">
            <span>E-mail</span>
            <input name="email" type="email" required autoComplete="username" placeholder="prenom@exemple.fr" />
          </label>
          <label className="field">
            <span>Mot de passe</span>
            <input name="password" type="password" required minLength={6}
              autoComplete={mode === 'login' ? 'current-password' : 'new-password'} />
          </label>

          {mode === 'signup' && (
            <fieldset className="roles">
              <legend>Vous venez pour</legend>
              <RoleCard value="participant" current={role} onPick={setRole} icon={TicketIcon}
                title="Réserver des places" hint="Participant" />
              <RoleCard value="organizer" current={role} onPick={setRole} icon={CalendarPlus}
                title="Publier des événements" hint="Organisateur" />
              <p className="hint">Le rôle est définitif : il ne pourra pas être changé ensuite.</p>
            </fieldset>
          )}

          <button className="btn btn--primary btn--lg" disabled={busy}>
            {mode === 'login' ? 'Se connecter' : 'Créer mon compte'}
          </button>
        </form>
      </section>

      <section className="auth__visual" aria-hidden="true">
        <div className="auth__ticket">
          <Ticket status="sample" title="Concert de printemps" startsAt={SAMPLE_DATE} venue="Salle des fêtes"
            holder="Alice Martin" number="4F2A 91C0" tilt={-4} />
        </div>
      </section>
    </div>
  );
}

function RoleCard({ value, current, onPick, icon: Icon, title, hint }) {
  return (
    <label className={`role-card ${current === value ? 'is-on' : ''}`}>
      <input type="radio" name="role" value={value} checked={current === value} onChange={() => onPick(value)} />
      <Icon size={18} strokeWidth={1.5} />
      <span className="role-card__title">{title}</span>
      <span className="role-card__hint">{hint}</span>
    </label>
  );
}
