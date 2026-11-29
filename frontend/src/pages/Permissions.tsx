import { useCallback, useEffect, useMemo, useState } from 'react';
import { api } from '../api';
import type { PermGroup, PermUser, PlayersOverview, Status } from '../types';
import { Badge, Button, Card, ErrorBox, Notice, TextInput, useAction } from '../ui';

type Catalog = { groups: string[]; permissions: Record<string, string[]> };

/** Checkboxes for every registered permission, grouped by plugin, with a filter. */
function PermissionGrid({
  catalog,
  granted,
  busy,
  onToggle,
}: {
  catalog: Catalog;
  granted: Set<string>;
  busy: boolean;
  onToggle: (perm: string, on: boolean) => void;
}) {
  const [filter, setFilter] = useState('');
  const [onlyGranted, setOnlyGranted] = useState(false);
  const q = filter.trim().toLowerCase();
  const plugins = Object.entries(catalog.permissions)
    .map(([plugin, perms]) => [plugin, perms.filter((p) => (!q || p.includes(q)) && (!onlyGranted || granted.has(p)))] as const)
    .filter(([, perms]) => perms.length > 0);

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <TextInput value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Filter permissions…" className="max-w-xs" />
        <label className="flex items-center gap-2 text-sm text-neutral-400">
          <input type="checkbox" checked={onlyGranted} onChange={(e) => setOnlyGranted(e.target.checked)} />
          Only granted ({granted.size})
        </label>
      </div>
      {plugins.length === 0 ? (
        <p className="text-sm text-neutral-500">
          {Object.keys(catalog.permissions).length === 0 ? 'No plugins have registered permissions yet.' : 'Nothing matches.'}
        </p>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {plugins.map(([plugin, perms]) => (
            <fieldset key={plugin} className="rounded-xl border border-neutral-800 p-3">
              <legend className="px-1 text-xs font-semibold uppercase tracking-wide text-neutral-400">{plugin}</legend>
              {perms.map((p) => (
                <label key={p} className="flex items-center gap-2 py-0.5 font-mono text-xs">
                  <input type="checkbox" checked={granted.has(p)} disabled={busy} onChange={(e) => onToggle(p, e.target.checked)} />
                  {p}
                </label>
              ))}
            </fieldset>
          ))}
        </div>
      )}
    </div>
  );
}

function GroupEditor({ name, catalog, names, onDeleted }: { name: string; catalog: Catalog; names: Map<string, string>; onDeleted: () => void }) {
  const [group, setGroup] = useState<PermGroup | null>(null);
  const [addId, setAddId] = useState('');
  const { busy, error, run } = useAction();

  useEffect(() => {
    setGroup(null);
    void run(async () => setGroup(await api.permGroup(name)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [name]);

  if (!group) return <p className="text-sm text-neutral-500">{error ?? 'Loading…'}</p>;
  const builtIn = name === 'default' || name === 'admin';
  const validId = /^7656119\d{10}$/.test(addId.trim());

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-3">
        <h3 className="text-lg font-semibold">{name}</h3>
        {name === 'default' && <Badge>Every player is in this group</Badge>}
        {name === 'admin' && <Badge tone="warn">Server owners (ownerid) are in this group</Badge>}
        {!builtIn && (
          <Button
            variant="danger"
            className="ml-auto"
            disabled={busy}
            onClick={() => confirm(`Delete the group "${name}"? Its members lose its permissions.`) && void run(() => api.deletePermGroup(name)).then((ok) => ok && onDeleted())}
          >
            Delete group
          </Button>
        )}
      </div>

      {name !== 'default' && (
        <section>
          <h4 className="mb-2 text-sm font-medium text-neutral-300">Members ({group.members.length})</h4>
          <div className="flex flex-wrap gap-2">
            {group.members.map((id) => (
              <span key={id} className="inline-flex items-center gap-2 rounded-lg bg-neutral-800 px-2.5 py-1 text-sm">
                {names.get(id) ?? id}
                <button
                  className="text-neutral-500 hover:text-red-300"
                  aria-label={`Remove ${names.get(id) ?? id}`}
                  disabled={busy}
                  onClick={() => void run(async () => setGroup(await api.setGroupMember(name, id, false)))}
                >
                  ✕
                </button>
              </span>
            ))}
            {group.members.length === 0 && <span className="text-sm text-neutral-500">No members yet.</span>}
          </div>
          <form
            className="mt-3 flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (validId) void run(async () => setGroup(await api.setGroupMember(name, addId.trim(), true))).then(() => setAddId(''));
            }}
          >
            <TextInput value={addId} onChange={(e) => setAddId(e.target.value)} placeholder="SteamID64 or pick a player" list="perm-players" className="max-w-sm" />
            <Button type="submit" disabled={busy || !validId}>
              Add member
            </Button>
          </form>
        </section>
      )}

      <section>
        <h4 className="mb-2 text-sm font-medium text-neutral-300">Permissions</h4>
        <PermissionGrid
          catalog={catalog}
          granted={new Set(group.permissions)}
          busy={busy}
          onToggle={(perm, on) => void run(async () => setGroup(await api.setGroupPerm(name, perm, on)))}
        />
      </section>
      <ErrorBox message={error} />
    </div>
  );
}

function PlayerPermissions({ catalog, names }: { catalog: Catalog; names: Map<string, string> }) {
  const [id, setId] = useState('');
  const [user, setUser] = useState<PermUser | null>(null);
  const { busy, error, run } = useAction();
  const valid = /^7656119\d{10}$/.test(id.trim());

  return (
    <Card title="One player's permissions">
      <form
        className="flex flex-wrap gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (valid) void run(async () => setUser(await api.permUser(id.trim())));
        }}
      >
        <TextInput value={id} onChange={(e) => setId(e.target.value)} placeholder="SteamID64 or pick a player" list="perm-players" className="max-w-sm" />
        <Button type="submit" disabled={busy || !valid}>
          Show
        </Button>
      </form>
      {user && (
        <div className="mt-5 space-y-4">
          <div className="text-sm">
            <span className="font-medium">{names.get(user.steamId) ?? user.steamId}</span> is in:{' '}
            {catalog.groups.map((g) => {
              const inGroup = user.groups.includes(g);
              return (
                <button
                  key={g}
                  disabled={busy || g === 'default'}
                  onClick={() =>
                    void run(async () => {
                      await api.setGroupMember(g, user.steamId, !inGroup);
                      setUser(await api.permUser(user.steamId));
                    })
                  }
                  className={`mr-1.5 rounded-lg px-2.5 py-1 text-xs ${inGroup ? 'bg-rust-500 text-white' : 'bg-neutral-800 text-neutral-400 hover:text-white'}`}
                  aria-pressed={inGroup}
                  title={g === 'default' ? 'Everyone is in default' : inGroup ? `Remove from ${g}` : `Add to ${g}`}
                >
                  {g}
                </button>
              );
            })}
          </div>
          <p className="text-xs text-neutral-500">
            Below are permissions given to this player directly. They also get everything their groups have.
          </p>
          <PermissionGrid
            catalog={catalog}
            granted={new Set(user.permissions)}
            busy={busy}
            onToggle={(perm, on) => void run(async () => setUser(await api.setUserPerm(user.steamId, perm, on)))}
          />
        </div>
      )}
      <ErrorBox message={error} />
    </Card>
  );
}

export function PermissionsPage({ status }: { status: Status }) {
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [selected, setSelected] = useState('default');
  const [players, setPlayers] = useState<PlayersOverview | null>(null);
  const [newGroup, setNewGroup] = useState('');
  const { busy, error, run } = useAction();
  const online = status.server.state === 'online' && status.server.rconConnected;
  const fw = status.mods.desired;

  const load = useCallback(() => {
    void run(async () => setCatalog(await api.perms()));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (online && fw !== 'vanilla') load();
    api.players().then(setPlayers).catch(() => {});
  }, [online, fw, load]);

  const names = useMemo(() => {
    const m = new Map<string, string>();
    for (const h of players?.history ?? []) m.set(h.steamId, h.name);
    for (const p of players?.online ?? []) m.set(p.steamId, p.name);
    return m;
  }, [players]);

  if (fw === 'vanilla') return <Notice tone="info">Permissions come from Oxide or Carbon. Choose one on the Plugins tab first.</Notice>;
  if (!online) return <Notice tone="info">Start the server to edit permissions. {fw === 'oxide' ? 'Oxide' : 'Carbon'} keeps them, and it only runs while the server is online.</Notice>;
  if (!catalog) return <p className="text-neutral-400">{error ?? 'Loading permissions…'}</p>;

  return (
    <div className="space-y-6">
      <datalist id="perm-players">
        {[...names].map(([id, name]) => (
          <option key={id} value={id}>
            {name}
          </option>
        ))}
      </datalist>

      <div className="grid gap-6 lg:grid-cols-[220px_1fr]">
        <Card title="Groups">
          <ul className="space-y-1">
            {catalog.groups.map((g) => (
              <li key={g}>
                <button
                  onClick={() => setSelected(g)}
                  aria-current={selected === g ? 'true' : undefined}
                  className={`w-full rounded-lg px-3 py-1.5 text-left text-sm ${selected === g ? 'bg-neutral-800 text-white' : 'text-neutral-400 hover:text-white'}`}
                >
                  {g}
                </button>
              </li>
            ))}
          </ul>
          <form
            className="mt-4 space-y-2"
            onSubmit={(e) => {
              e.preventDefault();
              const name = newGroup.trim();
              void run(() => api.createPermGroup(name, name)).then((ok) => {
                if (ok) {
                  setNewGroup('');
                  setSelected(name);
                  load();
                }
              });
            }}
          >
            <TextInput value={newGroup} onChange={(e) => setNewGroup(e.target.value)} placeholder="new-group (e.g. vip)" maxLength={32} />
            <Button type="submit" className="w-full" disabled={busy || !/^[A-Za-z0-9_-]{1,32}$/.test(newGroup.trim())}>
              Create group
            </Button>
          </form>
          <ErrorBox message={error} />
        </Card>
        <Card title="Group">
          <GroupEditor
            key={selected}
            name={selected}
            catalog={catalog}
            names={names}
            onDeleted={() => {
              setSelected('default');
              load();
            }}
          />
        </Card>
      </div>
      <PlayerPermissions catalog={catalog} names={names} />
    </div>
  );
}
