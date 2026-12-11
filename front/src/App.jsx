import { useState } from 'react';
import { LogOut } from 'lucide-react';
import { supabase } from './lib/supabase.js';
import { effectiveStatus } from './lib/format.js';
import { useEvents, useMyReservations, useSession } from './hooks/data.js';
import { ToastProvider } from './components/Toasts.jsx';
import Logo from './components/Logo.jsx';
import AuthView from './views/AuthView.jsx';
import ProgrammeView from './views/ProgrammeView.jsx';
import MyTicketsView from './views/MyTicketsView.jsx';
import OrganizerView from './views/OrganizerView.jsx';

export default function App() {
  return (
    <ToastProvider>
      <Shell />
    </ToastProvider>
  );
}

function Shell() {
  const { loading, user, role } = useSession();
  const eventsState = useEvents(user);
  const mine = useMyReservations(user, role === 'participant');
  const [view, setView] = useState('programme');
  const [selectedId, setSelectedId] = useState(null);

  if (loading) return <div className="boot"><Logo /></div>;
  if (!user) return <AuthView />;

  const navigate = (v, id) => {
    setView(v);
    if (id) setSelectedId(id);
    window.scrollTo({ top: 0 });
  };
  const toConfirm = mine.items.filter((r) => effectiveStatus(r) === 'pending').length;

  const tabs = [
    ['programme', 'Programme'],
    ...(role === 'participant' ? [['tickets', 'Mes billets']] : []),
    ...(role === 'organizer' ? [['organizer', 'Mes événements']] : []),
  ];

  return (
    <div className="app">
      <header className="topbar">
        <div className="topbar__inner">
          <Logo />
          <nav className="tabs" aria-label="Navigation principale">
            {tabs.map(([id, label]) => (
              <button key={id} className={`tabs__item ${view === id ? 'is-on' : ''}`}
                aria-current={view === id ? 'page' : undefined} onClick={() => navigate(id)}>
                {label}
                {id === 'tickets' && toConfirm > 0 && <span className="tabs__count mono">{toConfirm}</span>}
              </button>
            ))}
          </nav>
          <div className="account">
            <span className="account__who">
              <span className="account__email">{user.email}</span>
              <span className="account__role">{role === 'organizer' ? 'Organisateur' : 'Participant'}</span>
            </span>
            <button className="icon-btn" onClick={() => supabase.auth.signOut()} aria-label="Se déconnecter" title="Se déconnecter">
              <LogOut size={18} strokeWidth={1.5} />
            </button>
          </div>
        </div>
      </header>

      <main className="main" key={view}>
        {view === 'programme' && (
          <ProgrammeView user={user} role={role} eventsState={eventsState} mine={mine} onNavigate={navigate} />
        )}
        {view === 'tickets' && role === 'participant' && <MyTicketsView user={user} mine={mine} onNavigate={navigate} />}
        {view === 'organizer' && role === 'organizer' && (
          <OrganizerView user={user} eventsState={eventsState} selectedId={selectedId} onSelect={setSelectedId} />
        )}
      </main>
    </div>
  );
}
