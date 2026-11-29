import { useCallback, useEffect, useState } from 'react';
import { api, selectedServer, selectServer } from './api';
import { ServerSwitcher } from './components/Servers';
import { PlayerProfileView } from './components/PlayerProfile';
import { MyAccountPanel, RoleBadge } from './components/Team';
import { BackupsPage } from './pages/Backups';
import { ChatPage } from './pages/Chat';
import { ConsolePage } from './pages/Console';
import { LoginPage } from './pages/Login';
import { MapPage } from './pages/Map';
import { OverviewPage } from './pages/Overview';
import { PlayersPage } from './pages/Players';
import { ConfigPage } from './pages/Config';
import { PermissionsPage } from './pages/Permissions';
import { PluginsPage } from './pages/Plugins';
import { OpBanner, SchedulePage } from './pages/Schedule';
import { SecurityPage } from './pages/Security';
import { SettingsPage } from './pages/Settings';
import { SetupWizard } from './pages/Setup';
import { ROLE_RANK, type AuthState, type UserRole } from './types';
import { Card, StatePill } from './ui';
import { useLive } from './useLive';

/** Tabs and the lowest role that sees each. Moderators get "Account" instead of Settings. */
const TABS: { id: string; min: UserRole }[] = [
  { id: 'Overview', min: 'moderator' },
  { id: 'Players', min: 'moderator' },
  { id: 'Security', min: 'moderator' },
  { id: 'Console', min: 'moderator' },
  { id: 'Chat', min: 'moderator' },
  { id: 'Map', min: 'moderator' },
  { id: 'Plugins', min: 'admin' },
  { id: 'Permissions', min: 'admin' },
  { id: 'Config', min: 'admin' },
  { id: 'Schedule', min: 'admin' },
  { id: 'Backups', min: 'admin' },
  { id: 'Settings', min: 'admin' },
  { id: 'Account', min: 'moderator' },
];

function Splash({ text }: { text: string }) {
  return <p className="grid min-h-screen place-items-center px-4 text-center text-neutral-400">{text}</p>;
}

function Logo() {
  return (
    <div className="flex shrink-0 items-center gap-2 text-lg font-bold">
      <span className="grid h-8 w-8 place-items-center rounded-lg bg-rust-500 text-white">R</span>
      <span className="hidden sm:inline">RustDeck</span>
    </div>
  );
}

function Dashboard({ auth, onAuthChange, onSwitchServer }: { auth: AuthState; onAuthChange: () => void; onSwitchServer: (id: string) => void }) {
  const { status, logs, stats, history, connected } = useLive();
  const [tab, setTab] = useState(() => sessionStorage.getItem('rustdeck.tab') ?? 'Overview');
  const user = auth.user ?? { username: 'local', role: 'owner' as UserRole };
  const role = user.role;
  const tabs = TABS.filter((t) => ROLE_RANK[role] >= ROLE_RANK[t.min] && !(t.id === 'Account' && ROLE_RANK[role] >= ROLE_RANK.admin));
  const current = tabs.some((t) => t.id === tab) ? tab : 'Overview';
  const go = (t: string) => {
    setTab(t);
    sessionStorage.setItem('rustdeck.tab', t);
    window.scrollTo(0, 0);
  };
  // Any page can open a player's profile (it lives on the Players tab).
  const [profileId, setProfileId] = useState<string | null>(null);
  useEffect(() => {
    const open = (e: Event) => {
      setProfileId((e as CustomEvent<string>).detail);
      setTab('Players');
      sessionStorage.setItem('rustdeck.tab', 'Players');
      window.scrollTo(0, 0);
    };
    window.addEventListener('rustdeck:profile', open);
    return () => window.removeEventListener('rustdeck:profile', open);
  }, []);

  const signOut = auth.passwordSet ? (
    <button onClick={() => void api.logout().finally(onAuthChange)} className="shrink-0 rounded-lg px-2 py-1.5 text-sm text-neutral-400 hover:text-white">
      Sign out
    </button>
  ) : null;

  if (!status) return <Splash text="Connecting to RustDeck…" />;

  if (!status.setupComplete) {
    if (role !== 'owner') return <Splash text="The server owner hasn't finished setting up RustDeck yet." />;
    return (
      <div className="min-h-screen">
        <header className="border-b border-neutral-800 bg-neutral-900/80">
          <div className="mx-auto flex max-w-4xl items-center gap-4 px-4 py-3 sm:px-6">
            <Logo />
            <span className="text-sm text-neutral-500">Setup</span>
            <ServerSwitcher onSwitch={onSwitchServer} />
            <div className="ml-auto">{signOut}</div>
          </div>
        </header>
        <SetupWizard status={status} onAuthChange={onAuthChange} />
      </div>
    );
  }

  return (
    <div className="min-h-screen">
      <header className="sticky top-0 z-40 border-b border-neutral-800 bg-neutral-900/95 backdrop-blur">
        <div className="mx-auto flex max-w-6xl items-center gap-3 px-4 py-2.5 sm:px-6">
          <Logo />
          <ServerSwitcher onSwitch={onSwitchServer} />
          <div className="ml-auto flex items-center gap-2">
            {!connected && <span className="text-xs text-red-400">Reconnecting…</span>}
            <StatePill state={status.server.state} />
            {auth.user && (
              <span className="hidden items-center gap-2 text-sm text-neutral-400 md:flex">
                {auth.user.username} <RoleBadge role={role} />
              </span>
            )}
            {signOut}
          </div>
        </div>
        {/* Scrolls sideways on narrow screens instead of wrapping. */}
        <nav className="mx-auto flex max-w-6xl gap-1 overflow-x-auto px-3 pb-2 sm:px-5" aria-label="Sections">
          {tabs.map((t) => (
            <button
              key={t.id}
              onClick={() => {
                if (t.id === 'Players') setProfileId(null); // clicking the tab again returns to the list
                go(t.id);
              }}
              aria-current={current === t.id ? 'page' : undefined}
              className={`shrink-0 rounded-lg px-3 py-1.5 text-sm ${current === t.id ? 'bg-neutral-800 text-white' : 'text-neutral-400 hover:text-white'}`}
            >
              {t.id}
            </button>
          ))}
        </nav>
      </header>
      <OpBanner status={status} />

      <main className="mx-auto max-w-6xl px-4 py-5 sm:px-6 sm:py-6">
        {current === 'Overview' ? (
          <OverviewPage status={status} logs={logs} stats={stats} history={history} onOpenConsole={() => go('Console')} />
        ) : current === 'Players' ? (
          profileId ? (
            <PlayerProfileView steamId={profileId} role={role} onBack={() => setProfileId(null)} />
          ) : (
            <PlayersPage role={role} />
          )
        ) : current === 'Security' ? (
          <SecurityPage role={role} serverOnline={status.server.state === 'online'} />
        ) : current === 'Console' ? (
          <ConsolePage logs={logs} status={status} canSend={ROLE_RANK[role] >= ROLE_RANK.admin} />
        ) : current === 'Chat' ? (
          <ChatPage role={role} />
        ) : current === 'Map' ? (
          <MapPage role={role} />
        ) : current === 'Plugins' ? (
          <PluginsPage status={status} />
        ) : current === 'Permissions' ? (
          <PermissionsPage status={status} />
        ) : current === 'Config' ? (
          <ConfigPage status={status} />
        ) : current === 'Schedule' ? (
          <SchedulePage status={status} />
        ) : current === 'Backups' ? (
          <BackupsPage status={status} role={role} />
        ) : current === 'Settings' ? (
          <SettingsPage status={status} onAuthChange={onAuthChange} user={user} onSwitchServer={onSwitchServer} />
        ) : (
          <Card title="My account">
            <MyAccountPanel username={user.username} role={role} onAuthChange={onAuthChange} />
          </Card>
        )}
        <footer className="mt-10 pb-24 text-center text-xs text-neutral-600">RustDeck {status.version}</footer>
      </main>
    </div>
  );
}

export function App() {
  const [auth, setAuth] = useState<AuthState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [server, setServer] = useState(selectedServer);
  const switchServer = useCallback((id: string) => {
    selectServer(id);
    setServer(id);
    window.scrollTo(0, 0);
  }, []);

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
  // Remount the dashboard when the signed-in user changes, so the WebSocket reconnects with the new cookie.
  // Switching servers remounts the dashboard too: its WebSocket and data then come from that server.
  return <Dashboard key={`${auth.loggedIn}:${auth.user?.username ?? ''}:${server}`} auth={auth} onAuthChange={refresh} onSwitchServer={switchServer} />;
}
