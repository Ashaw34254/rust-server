import { useCallback, useEffect, useState } from 'react';
import { api } from './api';
import { ConsolePage } from './pages/Console';
import { LoginPage } from './pages/Login';
import { OverviewPage } from './pages/Overview';
import { PlayersPage } from './pages/Players';
import { PluginsPage } from './pages/Plugins';
import { SettingsPage } from './pages/Settings';
import { SetupWizard } from './pages/Setup';
import type { AuthState } from './types';
import { StatePill } from './ui';
import { useLive } from './useLive';

const tabs = ['Overview', 'Players', 'Console', 'Plugins', 'Settings'] as const;
type Tab = (typeof tabs)[number];

function Splash({ text }: { text: string }) {
  return <p className="grid min-h-screen place-items-center text-neutral-400">{text}</p>;
}

function Logo() {
  return (
    <div className="flex items-center gap-2 text-lg font-bold">
      <span className="grid h-8 w-8 place-items-center rounded-lg bg-rust-500 text-white">R</span>
      RustDeck
    </div>
  );
}

function Dashboard({ auth, onAuthChange }: { auth: AuthState; onAuthChange: () => void }) {
  const { status, logs, stats, history, connected } = useLive();
  const [tab, setTab] = useState<Tab>('Overview');

  const signOut = auth.passwordSet ? (
    <button
      onClick={() => void api.logout().finally(onAuthChange)}
      className="rounded-lg px-3 py-1.5 text-sm text-neutral-400 hover:text-white"
    >
      Sign out
    </button>
  ) : null;

  if (!status) return <Splash text="Connecting to RustDeck…" />;

  if (!status.setupComplete) {
    return (
      <div className="min-h-screen">
        <header className="border-b border-neutral-800 bg-neutral-900/80">
          <div className="mx-auto flex max-w-4xl items-center gap-4 px-6 py-3">
            <Logo />
            <span className="text-sm text-neutral-500">Setup</span>
            <div className="ml-auto">{signOut}</div>
          </div>
        </header>
        <SetupWizard status={status} onAuthChange={onAuthChange} />
      </div>
    );
  }

  return (
    <div className="min-h-screen">
      <header className="border-b border-neutral-800 bg-neutral-900/80">
        <div className="mx-auto flex max-w-6xl items-center gap-6 px-6 py-3">
          <Logo />
          <nav className="flex gap-1">
            {tabs.map((t) => (
              <button
                key={t}
                onClick={() => setTab(t)}
                className={`rounded-lg px-3 py-1.5 text-sm ${tab === t ? 'bg-neutral-800 text-white' : 'text-neutral-400 hover:text-white'}`}
              >
                {t}
              </button>
            ))}
          </nav>
          <div className="ml-auto flex items-center gap-3">
            {!connected && <span className="text-sm text-red-400">Reconnecting…</span>}
            <StatePill state={status.server.state} />
            {signOut}
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-6xl px-6 py-6">
        {tab === 'Overview' ? (
          <OverviewPage status={status} logs={logs} stats={stats} history={history} onOpenConsole={() => setTab('Console')} />
        ) : tab === 'Players' ? (
          <PlayersPage />
        ) : tab === 'Console' ? (
          <ConsolePage logs={logs} status={status} />
        ) : tab === 'Plugins' ? (
          <PluginsPage status={status} />
        ) : (
          <SettingsPage status={status} onAuthChange={onAuthChange} />
        )}
      </main>
    </div>
  );
}

export function App() {
  const [auth, setAuth] = useState<AuthState | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(() => {
    api
      .authState()
      .then((a) => {
        setAuth(a);
        setError(null);
      })
      .catch((e: Error) => setError(`Can't reach RustDeck: ${e.message}`));
  }, []);

  useEffect(() => {
    refresh();
    window.addEventListener('rustdeck:unauthorized', refresh);
    return () => window.removeEventListener('rustdeck:unauthorized', refresh);
  }, [refresh]);

  if (!auth) return <Splash text={error ?? 'Connecting to RustDeck…'} />;
  if (auth.passwordSet && !auth.loggedIn) return <LoginPage onLoggedIn={refresh} />;
  // Remount the dashboard when sign-in state changes, so the WebSocket reconnects with the new cookie.
  return <Dashboard key={String(auth.loggedIn)} auth={auth} onAuthChange={refresh} />;
}
