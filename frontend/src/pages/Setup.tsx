import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { api } from '../api';
import { NetworkPanel } from '../components/Network';
import { RemoteAccessPanel } from '../components/RemoteAccess';
import type { Drive, Settings, Status, SystemInfo } from '../types';
import { Button, CopyText, ErrorBox, Field, Notice, StatePill, TextInput, inputClass, useAction } from '../ui';
import { InstallCard } from './Overview';

const STEPS = ['Location', 'Download', 'Server', 'Mods', 'Network', 'Remote access', 'Launch'] as const;
const STEP_KEY = 'rustdeck.setupStep';

const levelIcon = { ok: '●', warn: '▲', bad: '■' } as const;
const levelColor = { ok: 'text-emerald-400', warn: 'text-amber-400', bad: 'text-red-400' } as const;

function StepTitle({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="mb-6">
      <h1 className="text-2xl font-semibold">{title}</h1>
      {children && <p className="mt-2 text-neutral-400">{children}</p>}
    </div>
  );
}

// ---------- 1. Location ----------

function LocationStep({ status, onReady }: { status: Status; onReady: (ok: boolean) => void }) {
  const [system, setSystem] = useState<SystemInfo | null>(null);
  const [data, setData] = useState<{ drives: Drive[]; home: string; homeFromEnv: boolean; extraServer?: boolean; minFreeGb: number } | null>(null);
  const [custom, setCustom] = useState('');
  const { busy, error, run } = useAction();

  const load = useCallback(() => {
    api.system().then(setSystem).catch(() => {});
    api.drives().then(setData).catch(() => {});
  }, []);
  useEffect(load, [load, status.home]);

  const homeDrive = data?.drives.find((d) => status.home.toLowerCase().startsWith(d.root.toLowerCase()));
  const enoughSpace = status.installed || (homeDrive ? homeDrive.freeGb >= (data?.minFreeGb ?? 20) : false);
  useEffect(() => onReady(enoughSpace), [enoughSpace, onReady]);

  const best = data?.drives.reduce<Drive | null>((a, d) => (!a || d.freeGb > a.freeGb ? d : a), null);
  const choose = (home: string) => run(() => api.setLocation(home)).then(load);

  return (
    <>
      <StepTitle title="Welcome! Let's set up your Rust server">
        First, a quick check of this machine, and where to put the server files (about 15 GB, plus room for saves and
        updates).
      </StepTitle>

      <section className="mb-8">
        <h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-neutral-400">This machine</h2>
        {!system ? (
          <p className="text-sm text-neutral-500">Checking…</p>
        ) : (
          <ul className="space-y-2 text-sm">
            {system.checks
              .filter((c) => c.label !== 'Disk space')
              .map((c) => (
                <li key={c.label}>
                  <span className={levelColor[c.level]} aria-label={c.level}>
                    {levelIcon[c.level]}
                  </span>{' '}
                  <span className="text-neutral-400">{c.label}:</span> {c.value}
                  {c.hint && <div className="ml-5 text-xs text-neutral-500">{c.hint}</div>}
                </li>
              ))}
          </ul>
        )}
      </section>

      <section>
        <h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-neutral-400">Where to install</h2>
        {data?.homeFromEnv && (
          <Notice tone="info">
            {data.extraServer ? `This server's folder, picked when it was added: ${status.home}` : `The folder is fixed by the RUSTDECK_HOME setting: ${status.home}`}
          </Notice>
        )}
        {data && !data.homeFromEnv && (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {data.drives.map((d) => {
              const selected = homeDrive?.root === d.root;
              const tooSmall = d.freeGb < data.minFreeGb && !d.hasRustDeck;
              return (
                <button
                  key={d.root}
                  type="button"
                  disabled={busy || tooSmall || selected}
                  onClick={() => void choose(`${d.root}RustDeck`)}
                  className={`rounded-xl border p-4 text-left transition disabled:cursor-not-allowed ${
                    selected ? 'border-rust-500 bg-rust-500/10' : 'border-neutral-800 hover:border-neutral-600'
                  } ${tooSmall ? 'opacity-40' : ''}`}
                >
                  <div className="flex items-center justify-between">
                    <span className="text-lg font-semibold">{d.root.replace(/\\$/, '')}</span>
                    {selected ? (
                      <span className="text-xs text-rust-500">Selected</span>
                    ) : d === best && !tooSmall ? (
                      <span className="text-xs text-emerald-400">Most space</span>
                    ) : null}
                  </div>
                  <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-neutral-800">
                    <div className="h-full bg-neutral-500" style={{ width: `${100 - (d.freeGb / d.totalGb) * 100}%` }} />
                  </div>
                  <div className="mt-2 text-sm text-neutral-400">
                    {d.freeGb} GB free of {d.totalGb} GB
                  </div>
                  {tooSmall && <div className="mt-1 text-xs text-red-300">Not enough space ({data.minFreeGb} GB needed)</div>}
                  {d.hasRustDeck && !selected && <div className="mt-1 text-xs text-sky-300">Has an existing RustDeck folder</div>}
                </button>
              );
            })}
          </div>
        )}
        <p className="mt-4 text-sm text-neutral-400">
          Installing to: <span className="font-mono text-neutral-200">{status.home}</span>
        </p>
        {data && !data.homeFromEnv && (
          <details className="mt-3 text-sm">
            <summary className="cursor-pointer text-neutral-500 hover:text-neutral-300">Use a different folder…</summary>
            <div className="mt-2 flex gap-2">
              <TextInput value={custom} onChange={(e) => setCustom(e.target.value)} placeholder="D:\Games\RustDeck" />
              <Button disabled={busy || !custom.trim()} onClick={() => void choose(custom)}>
                Use folder
              </Button>
            </div>
          </details>
        )}
        {!enoughSpace && homeDrive && (
          <div className="mt-4">
            <Notice tone="bad">
              This drive only has {homeDrive.freeGb} GB free. Pick a drive with at least {data?.minFreeGb} GB.
            </Notice>
          </div>
        )}
        <ErrorBox message={error} />
      </section>
    </>
  );
}

// ---------- 3 & 4. Server + mods (both edit settings) ----------

function useSettingsDraft() {
  const [draft, setDraft] = useState<Settings | null>(null);
  useEffect(() => {
    api.settings().then(setDraft).catch(() => {});
  }, []);
  const set = <K extends keyof Settings>(k: K, v: Settings[K]) => setDraft((d) => (d ? { ...d, [k]: v } : d));
  return { draft, set };
}

function ServerStep({ draft, set }: ReturnType<typeof useSettingsDraft>) {
  if (!draft) return <p className="text-neutral-500">Loading…</p>;
  return (
    <>
      <StepTitle title="Your server">This is what players see in the Rust server browser. You can change all of it later.</StepTitle>
      <div className="grid gap-5 md:grid-cols-2">
        <Field label="Server name">
          <TextInput value={draft.hostname} maxLength={64} onChange={(e) => set('hostname', e.target.value)} />
        </Field>
        <Field label="Max players" hint="Start small. You can raise it any time.">
          <TextInput type="number" min={1} max={500} value={draft.maxPlayers} onChange={(e) => set('maxPlayers', Number(e.target.value))} />
        </Field>
        <div className="md:col-span-2">
          <Field label="Description" hint='Use "\n" for a new line.'>
            <textarea className={inputClass} rows={3} maxLength={500} value={draft.description} onChange={(e) => set('description', e.target.value)} />
          </Field>
        </div>
        <Field
          label={`Map size: ${draft.worldSize}`}
          hint="3000 = small (about 8 GB RAM), 4000 = medium (about 12 GB), 4500+ = large (16 GB or more)."
        >
          <input
            type="range"
            min={1000}
            max={6000}
            step={250}
            value={draft.worldSize}
            onChange={(e) => set('worldSize', Number(e.target.value))}
            className="w-full accent-rust-500"
          />
        </Field>
        <Field label="Map seed" hint="Each number makes a different map.">
          <div className="flex gap-2">
            <TextInput type="number" min={0} value={draft.seed} onChange={(e) => set('seed', Number(e.target.value))} />
            <Button onClick={() => set('seed', Math.floor(Math.random() * 2147483646) + 1)}>Random</Button>
          </div>
        </Field>
        <fieldset className="md:col-span-2">
          <legend className="mb-2 text-sm text-neutral-300">Game mode</legend>
          <div className="grid gap-3 sm:grid-cols-2">
            {[
              { pve: false, title: 'PvP', text: 'Classic Rust. Players can fight and raid each other.' },
              { pve: true, title: 'PvE', text: 'Players cannot hurt each other or their bases.' },
            ].map((o) => (
              <label
                key={o.title}
                className={`cursor-pointer rounded-xl border p-4 ${draft.pve === o.pve ? 'border-rust-500 bg-rust-500/10' : 'border-neutral-800 hover:border-neutral-600'}`}
              >
                <input type="radio" name="mode" className="sr-only" checked={draft.pve === o.pve} onChange={() => set('pve', o.pve)} />
                <div className="font-medium">{o.title}</div>
                <div className="mt-1 text-sm text-neutral-400">{o.text}</div>
              </label>
            ))}
          </div>
        </fieldset>
      </div>
    </>
  );
}

function ModsStep({ draft, set }: ReturnType<typeof useSettingsDraft>) {
  if (!draft) return <p className="text-neutral-500">Loading…</p>;
  const options = [
    { id: 'vanilla', title: 'Vanilla', text: 'Plain Rust, exactly as Facepunch makes it. The simplest choice.' },
    { id: 'oxide', title: 'Oxide (uMod)', text: 'The classic plugin system with the biggest plugin library.' },
    { id: 'carbon', title: 'Carbon', text: 'A newer, faster plugin system that runs most Oxide plugins.' },
  ] as const;
  return (
    <>
      <StepTitle title="Plugins (mods)">
        Plugins add things like kits, teleports and admin tools. If you're not sure, start with Vanilla. You can switch
        later.
      </StepTitle>
      <div className="grid gap-3 md:grid-cols-3">
        {options.map((o) => (
          <label
            key={o.id}
            className={`cursor-pointer rounded-xl border p-4 ${draft.modFramework === o.id ? 'border-rust-500 bg-rust-500/10' : 'border-neutral-800 hover:border-neutral-600'}`}
          >
            <input type="radio" name="mods" className="sr-only" checked={draft.modFramework === o.id} onChange={() => set('modFramework', o.id)} />
            <div className="font-medium">{o.title}</div>
            <div className="mt-1 text-sm text-neutral-400">{o.text}</div>
          </label>
        ))}
      </div>
      {draft.modFramework !== 'vanilla' && (
        <div className="mt-4">
          <Notice tone="info">
            RustDeck installs the latest {draft.modFramework === 'oxide' ? 'Oxide' : 'Carbon'} for you after the server
            download, and again after every Rust update. Add plugins later from the Plugins tab.
          </Notice>
        </div>
      )}
    </>
  );
}

// ---------- 5. Network ----------

function NetworkStep({ draft, set }: ReturnType<typeof useSettingsDraft>) {
  const [onInterface, setOnInterface] = useState<boolean | null>(null);
  useEffect(() => {
    api.publicIp().then((r) => setOnInterface(r.onInterface)).catch(() => {});
  }, []);
  if (!draft) return <p className="text-neutral-500">Loading…</p>;
  return (
    <>
      <StepTitle title="Let players connect">Players need a way in through the firewalls between them and this server.</StepTitle>
      <fieldset className="mb-6">
        <legend className="mb-2 text-sm text-neutral-300">Where is RustDeck running?</legend>
        <div className="grid gap-3 sm:grid-cols-2">
          {[
            { id: 'vps', title: 'A VPS or rented server', text: 'In a data center, reached over the internet.' },
            { id: 'home', title: 'A PC at home', text: 'Behind your home router.' },
          ].map((o) => (
            <label
              key={o.id}
              className={`cursor-pointer rounded-xl border p-4 ${draft.hostType === o.id ? 'border-rust-500 bg-rust-500/10' : 'border-neutral-800 hover:border-neutral-600'}`}
            >
              <input
                type="radio"
                name="host"
                className="sr-only"
                checked={draft.hostType === o.id}
                onChange={() => set('hostType', o.id as Settings['hostType'])}
              />
              <div className="font-medium">{o.title}</div>
              <div className="mt-1 text-sm text-neutral-400">{o.text}</div>
            </label>
          ))}
        </div>
        {onInterface === true && draft.hostType === 'home' && (
          <p className="mt-2 text-xs text-amber-300">
            ▲ This machine has a public IP directly on its network card, which usually means it's a VPS.
          </p>
        )}
      </fieldset>
      <NetworkPanel hostType={draft.hostType} />
    </>
  );
}

// ---------- 7. Launch ----------

function LaunchStep({
  status,
  draft,
  set,
}: { status: Status } & ReturnType<typeof useSettingsDraft>) {
  const [ip, setIp] = useState<string | null>(null);
  const [bootTask, setBootTask] = useState<boolean | null>(null);
  const [steam, setSteam] = useState<string | null>(null);
  const start = useAction();
  const boot = useAction();
  const steamCheck = useAction();

  useEffect(() => {
    api.publicIp().then((r) => setIp(r.ip)).catch(() => {});
    api.network().then((n) => setBootTask(n.bootTask)).catch(() => {});
  }, []);

  if (!draft) return <p className="text-neutral-500">Loading…</p>;
  const state = status.server.state;
  const running = state === 'starting' || state === 'online' || state === 'stopping';

  const saveAutoStart = (v: boolean) => {
    set('autoStart', v);
    void api.saveSettings({ autoStart: v });
  };

  return (
    <>
      <StepTitle title="Launch!">Start your server. The first start builds the map, which takes 5–15 minutes.</StepTitle>

      <div className="space-y-4">
        <div className="rounded-xl border border-neutral-800 p-4">
          <div className="flex flex-wrap items-center gap-3">
            <StatePill state={state} />
            <Button
              variant="primary"
              disabled={start.busy || running || !status.installed || !!status.job}
              onClick={() => void start.run(api.start)}
            >
              Start server
            </Button>
            {!status.installed && (
              <span className="text-sm text-amber-300">{status.job ? 'Still downloading. Wait for it to finish.' : 'Install the server first (step 2).'}</span>
            )}
          </div>
          {state === 'starting' && (
            <p className="mt-3 text-sm text-neutral-400">Building the world… You can finish the wizard. It keeps going in the background.</p>
          )}
          <ErrorBox message={start.error} />

          {state === 'online' && (
            <div className="mt-4 space-y-3 border-t border-neutral-800 pt-4 text-sm">
              <div>Your server is online! Players join by pressing F1 in Rust and pasting:</div>
              <div className="flex flex-wrap gap-2">
                {ip && <CopyText text={`client.connect ${ip}:${draft.port}`} />}
                {status.hostType === 'home' && status.connect.lan[0] && (
                  <CopyText text={`client.connect ${status.connect.lan[0]}:${draft.port}`} />
                )}
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <Button
                  disabled={steamCheck.busy}
                  onClick={() =>
                    void steamCheck.run(async () => {
                      const r = await api.steamCheck();
                      setSteam(
                        r.listed
                          ? `✓ Steam lists your server at ${r.address}. It should show in the in-game server browser soon.`
                          : 'Steam doesn’t list it yet. It can take a few minutes after the server comes online. If it never appears, check the firewall steps.',
                      );
                    })
                  }
                >
                  Check the Steam server list
                </Button>
                {steam && <span className="text-neutral-300">{steam}</span>}
              </div>
              <ErrorBox message={steamCheck.error} />
            </div>
          )}
        </div>

        <div className="space-y-3 rounded-xl border border-neutral-800 p-4">
          <div className="font-medium">Keep it running</div>
          <label className="flex items-center gap-3 text-sm">
            <input type="checkbox" checked={draft.autoStart} onChange={(e) => saveAutoStart(e.target.checked)} />
            Start the game server automatically whenever RustDeck starts
          </label>
          <div className="flex flex-wrap items-center gap-3 text-sm">
            <span>
              Start RustDeck when this machine boots:{' '}
              <b>{bootTask === null ? '…' : bootTask ? 'On' : 'Off'}</b>
            </span>
            {bootTask !== null && (
              <Button
                disabled={boot.busy}
                onClick={() => void boot.run(async () => setBootTask((await api.setBootTask(!bootTask)).bootTask))}
              >
                {bootTask ? 'Turn off' : 'Turn on'}
              </Button>
            )}
          </div>
          <p className="text-xs text-neutral-500">
            With both on, your server comes back by itself after the VPS restarts (for example after system updates).
          </p>
          <ErrorBox message={boot.error} />
        </div>
      </div>
    </>
  );
}

// ---------- wizard shell ----------

export function SetupWizard({ status, onAuthChange }: { status: Status; onAuthChange: () => void }) {
  const [step, setStep] = useState(() => Math.min(Number(localStorage.getItem(STEP_KEY) ?? 0) || 0, STEPS.length - 1));
  const [locationOk, setLocationOk] = useState(false);
  const settings = useSettingsDraft();
  const save = useAction();

  useEffect(() => localStorage.setItem(STEP_KEY, String(step)), [step]);

  const saveDraft = async () => {
    if (!settings.draft) return;
    const { hostname, description, maxPlayers, worldSize, seed, pve, modFramework, hostType } = settings.draft;
    await api.saveSettings({ hostname, description, maxPlayers, worldSize, seed, pve, modFramework, hostType });
  };

  const next = async () => {
    if ([2, 3, 4].includes(step) && !(await save.run(saveDraft))) return;
    setStep((s) => Math.min(s + 1, STEPS.length - 1));
    window.scrollTo(0, 0);
  };

  const finish = async () => {
    if (await save.run(async () => {
      await saveDraft();
      await api.saveSettings({ setupComplete: true });
    })) localStorage.removeItem(STEP_KEY);
  };

  const canNext = step === 0 ? locationOk : step === 1 ? status.installed || !!status.job : true;

  return (
    <div className="mx-auto max-w-4xl px-6 py-8 pb-28">
      <ol className="mb-10 flex flex-wrap gap-2 text-xs">
        {STEPS.map((s, i) => (
          <li key={s}>
            <button
              type="button"
              onClick={() => i < step && setStep(i)}
              disabled={i >= step}
              className={`rounded-full px-3 py-1 ${
                i === step ? 'bg-rust-500 text-white' : i < step ? 'bg-neutral-800 text-neutral-200 hover:bg-neutral-700' : 'bg-neutral-900 text-neutral-500'
              }`}
              aria-current={i === step ? 'step' : undefined}
            >
              {i < step ? '✓ ' : `${i + 1}. `}
              {s}
            </button>
          </li>
        ))}
      </ol>

      {step === 0 && <LocationStep status={status} onReady={setLocationOk} />}
      {step === 1 && (
        <>
          <StepTitle title="Download the Rust server">
            RustDeck downloads the official server from Steam. You can continue the wizard while it downloads.
          </StepTitle>
          <InstallCard status={status} />
        </>
      )}
      {step === 2 && <ServerStep {...settings} />}
      {step === 3 && <ModsStep {...settings} />}
      {step === 4 && <NetworkStep {...settings} />}
      {step === 5 && (
        <>
          <StepTitle title="Manage it from anywhere">
            {settings.draft?.hostType === 'vps'
              ? 'Recommended for a VPS: turn on the remote dashboard so you can manage the server from your own computer instead of remote desktop.'
              : 'Optional: manage your server from another device.'}
          </StepTitle>
          <RemoteAccessPanel onAuthChange={onAuthChange} />
        </>
      )}
      {step === 6 && <LaunchStep status={status} {...settings} />}

      <div className="fixed inset-x-0 bottom-0 border-t border-neutral-800 bg-neutral-900/95 backdrop-blur">
        <div className="mx-auto flex max-w-4xl items-center gap-3 px-6 py-3">
          <Button disabled={step === 0} onClick={() => setStep((s) => Math.max(0, s - 1))}>
            Back
          </Button>
          <button
            type="button"
            className="text-sm text-neutral-500 hover:text-neutral-300"
            onClick={() => void finish()}
            title="Skip the rest and go to the dashboard"
          >
            Skip setup
          </button>
          {save.error && <span className="text-sm text-red-300">{save.error}</span>}
          <div className="ml-auto">
            {step < STEPS.length - 1 ? (
              <Button variant="primary" disabled={!canNext || save.busy} onClick={() => void next()}>
                {step === 1 && status.job ? 'Next (download continues)' : 'Next'}
              </Button>
            ) : (
              <Button variant="primary" disabled={save.busy} onClick={() => void finish()}>
                Finish, go to dashboard
              </Button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
