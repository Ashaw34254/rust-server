import { useCallback, useEffect, useState } from 'react';
import { api } from '../api';
import type { AuditEntry, TeamUser, UserRole } from '../types';
import { Badge, Button, ErrorBox, Field, Modal, TextInput, useAction } from '../ui';

export const ROLE_INFO: Record<UserRole, { label: string; text: string; tone: 'warn' | 'info' | 'neutral' }> = {
  owner: { label: 'Owner', text: 'Everything, including team accounts, remote access, Steam/Discord keys and machine setup.', tone: 'warn' },
  admin: { label: 'Admin', text: 'Runs the server: start/stop, settings, plugins, console, wipes, backups, ban lists.', tone: 'info' },
  moderator: { label: 'Moderator', text: 'Watches the server and handles players: kick, ban, unban, announcements, cheater review.', tone: 'neutral' },
};

function randomPassword(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  return btoa(String.fromCharCode(...bytes)).replace(/[+/=]/g, '').slice(0, 16);
}

function AddUserDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [username, setUsername] = useState('');
  const [role, setRole] = useState<UserRole>('moderator');
  const [password] = useState(randomPassword);
  const [created, setCreated] = useState(false);
  const { busy, error, run } = useAction();

  if (created) {
    return (
      <Modal title="Account created" onClose={onClose}>
        <div className="space-y-3 text-sm">
          <p>Send these sign-in details to {username} privately (not in a public channel):</p>
          <pre className="rounded-lg bg-black/60 p-3 font-mono text-xs">
            Username: {username}
            {'\n'}Password: {password}
          </pre>
          <p className="text-neutral-400">They can change the password after signing in (Settings → My account).</p>
          <div className="flex justify-end">
            <Button variant="primary" onClick={onClose}>
              Done
            </Button>
          </div>
        </div>
      </Modal>
    );
  }

  return (
    <Modal title="Add a team member" onClose={onClose}>
      <div className="space-y-4 text-sm">
        <Field label="Username">
          <TextInput autoFocus autoCapitalize="none" value={username} maxLength={32} onChange={(e) => setUsername(e.target.value)} />
        </Field>
        <fieldset className="space-y-2">
          <legend className="mb-1 text-neutral-300">Role</legend>
          {(Object.keys(ROLE_INFO) as UserRole[]).reverse().map((r) => (
            <label key={r} className={`block cursor-pointer rounded-xl border p-3 ${role === r ? 'border-rust-500 bg-rust-500/10' : 'border-neutral-800 hover:border-neutral-600'}`}>
              <input type="radio" className="sr-only" checked={role === r} onChange={() => setRole(r)} />
              <div className="font-medium">{ROLE_INFO[r].label}</div>
              <div className="text-neutral-400">{ROLE_INFO[r].text}</div>
            </label>
          ))}
        </fieldset>
        <p className="text-neutral-400">A strong temporary password is generated for them.</p>
        <div className="flex justify-end gap-2">
          <Button onClick={onClose}>Cancel</Button>
          <Button
            variant="primary"
            disabled={busy || username.trim().length < 2}
            onClick={() =>
              void run(() => api.addUser(username.trim(), password, role)).then((ok) => {
                if (ok) {
                  setCreated(true);
                  onDone();
                }
              })
            }
          >
            Create account
          </Button>
        </div>
        <ErrorBox message={error} />
      </div>
    </Modal>
  );
}

/** Owner-only: list, add, change role, reset password, remove. */
export function TeamPanel({ me }: { me: string }) {
  const [users, setUsers] = useState<TeamUser[] | null>(null);
  const [adding, setAdding] = useState(false);
  const [reset, setReset] = useState<{ username: string; password: string } | null>(null);
  const { busy, error, run } = useAction();
  const load = useCallback(() => {
    api.users().then(setUsers).catch(() => {});
  }, []);
  useEffect(load, [load]);

  if (!users) return <p className="text-sm text-neutral-500">Loading…</p>;

  return (
    <div className="space-y-3">
      <div className="overflow-x-auto">
        <table className="w-full min-w-[520px] text-sm">
          <thead className="text-left text-xs text-neutral-500">
            <tr>
              <th className="pb-2 font-normal">User</th>
              <th className="pb-2 font-normal">Role</th>
              <th className="pb-2 font-normal">Last sign-in</th>
              <th className="pb-2" />
            </tr>
          </thead>
          <tbody>
            {users.map((u) => (
              <tr key={u.username} className="border-t border-neutral-800">
                <td className="py-2">
                  {u.username} {u.username === me && <span className="text-xs text-neutral-500">(you)</span>}
                </td>
                <td className="py-2">
                  <select
                    value={u.role}
                    disabled={busy}
                    onChange={(e) => void run(() => api.updateUser(u.username, { role: e.target.value as UserRole })).then(load)}
                    className="rounded-lg border border-neutral-800 bg-neutral-950 px-2 py-1"
                    aria-label={`Role for ${u.username}`}
                  >
                    {(Object.keys(ROLE_INFO) as UserRole[]).map((r) => (
                      <option key={r} value={r}>
                        {ROLE_INFO[r].label}
                      </option>
                    ))}
                  </select>
                </td>
                <td className="py-2 text-neutral-400">{u.lastLogin ? new Date(u.lastLogin).toLocaleString() : 'never'}</td>
                <td className="py-2">
                  <div className="flex justify-end gap-1.5">
                    {u.username !== me && (
                      <Button
                        disabled={busy}
                        onClick={() => {
                          const password = randomPassword();
                          void run(() => api.updateUser(u.username, { password })).then((ok) => ok && setReset({ username: u.username, password }));
                        }}
                      >
                        Reset password
                      </Button>
                    )}
                    <Button
                      variant="danger"
                      disabled={busy}
                      onClick={() => confirm(`Remove ${u.username}? They are signed out immediately.`) && void run(() => api.deleteUser(u.username)).then(load)}
                    >
                      Remove
                    </Button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Button variant="primary" onClick={() => setAdding(true)}>
        Add team member
      </Button>
      <ErrorBox message={error} />
      {adding && <AddUserDialog onClose={() => setAdding(false)} onDone={load} />}
      {reset && (
        <Modal title="Password reset" onClose={() => setReset(null)}>
          <p className="text-sm">New password for {reset.username} (send it privately). Their old sessions were signed out.</p>
          <pre className="mt-3 rounded-lg bg-black/60 p-3 font-mono text-xs">{reset.password}</pre>
          <div className="mt-4 flex justify-end">
            <Button variant="primary" onClick={() => setReset(null)}>
              Done
            </Button>
          </div>
        </Modal>
      )}
    </div>
  );
}

export function RoleBadge({ role }: { role: UserRole }) {
  return <Badge tone={ROLE_INFO[role].tone}>{ROLE_INFO[role].label}</Badge>;
}

/** Everyone: change own password, sign out other devices. */
export function MyAccountPanel({ username, role, onAuthChange }: { username: string; role: UserRole; onAuthChange: () => void }) {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  const { busy, error, run } = useAction();
  return (
    <div className="space-y-4 text-sm">
      <p>
        Signed in as <b>{username}</b> <RoleBadge role={role} />
      </p>
      <p className="text-neutral-400">{ROLE_INFO[role].text}</p>
      <form
        className="grid gap-3 sm:grid-cols-3"
        onSubmit={(e) => {
          e.preventDefault();
          void run(() => api.changeMyPassword(current, next)).then((ok) => {
            if (ok) {
              setCurrent('');
              setNext('');
              setMsg('Password changed. Your other devices were signed out.');
            }
          });
        }}
      >
        <TextInput type="password" autoComplete="current-password" placeholder="Current password" value={current} onChange={(e) => setCurrent(e.target.value)} />
        <TextInput type="password" autoComplete="new-password" placeholder="New password (10+ characters)" value={next} onChange={(e) => setNext(e.target.value)} />
        <Button type="submit" disabled={busy || !current || next.length < 10}>
          Change password
        </Button>
      </form>
      <Button disabled={busy} onClick={() => void run(api.signOutAll).then(onAuthChange)}>
        Sign out on all devices
      </Button>
      {msg && <p className="text-emerald-300">{msg}</p>}
      <ErrorBox message={error} />
    </div>
  );
}

export function AuditPanel() {
  const [entries, setEntries] = useState<AuditEntry[] | null>(null);
  useEffect(() => {
    api.audit().then(setEntries).catch(() => setEntries([]));
  }, []);
  if (!entries) return <p className="text-sm text-neutral-500">Loading…</p>;
  if (!entries.length) return <p className="text-sm text-neutral-500">Nothing yet.</p>;
  return (
    <div className="max-h-80 overflow-auto">
      <table className="w-full min-w-[520px] text-xs">
        <thead className="sticky top-0 bg-neutral-900 text-left text-neutral-500">
          <tr>
            <th className="pb-2 font-normal">When</th>
            <th className="pb-2 font-normal">Who</th>
            <th className="pb-2 font-normal">What</th>
            <th className="pb-2 font-normal">From</th>
          </tr>
        </thead>
        <tbody>
          {entries.map((e, i) => (
            <tr key={i} className={`border-t border-neutral-800 ${e.ok ? '' : 'text-red-300'}`}>
              <td className="py-1.5 pr-3 text-neutral-400">{new Date(e.ts).toLocaleString()}</td>
              <td className="py-1.5 pr-3">{e.user}</td>
              <td className="py-1.5 pr-3 font-mono">{e.action}</td>
              <td className="py-1.5 text-neutral-500">{e.ip}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
