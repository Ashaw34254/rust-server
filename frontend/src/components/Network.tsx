import { useCallback, useEffect, useState } from 'react';
import { api } from '../api';
import type { NetworkInfo } from '../types';
import { Button, CopyText, ErrorBox, Notice, useAction } from '../ui';

function PortTable({ info }: { info: NetworkInfo }) {
  return (
    <table className="w-full text-sm">
      <thead className="text-left text-xs text-neutral-500">
        <tr>
          <th className="pb-2 font-normal">Port</th>
          <th className="pb-2 font-normal">Protocol</th>
          <th className="pb-2 font-normal">Used for</th>
        </tr>
      </thead>
      <tbody className="tabular-nums">
        {info.needed.map((p) => (
          <tr key={`${p.protocol}${p.port}`} className="border-t border-neutral-800">
            <td className="py-1.5 font-mono">{p.port}</td>
            <td className="py-1.5">{p.protocol}</td>
            <td className="py-1.5 text-neutral-400">{p.purpose}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function FirewallCard({ info, reload }: { info: NetworkInfo; reload: () => void }) {
  const { busy, error, run } = useAction();
  const fw = info.firewall;
  const linux = fw.kind === 'ufw';
  const name = linux ? 'ufw' : 'Windows Firewall';
  if (!fw.supported) {
    if (!linux) return null;
    return (
      <div className="space-y-3 rounded-xl border border-neutral-800 p-4">
        <div className="font-medium">1. Firewall on this machine (ufw)</div>
        <Notice tone="info">
          {fw.installed
            ? 'RustDeck may not read or change ufw. Run packaging/install-linux.sh (it allows this), or open the ports below with sudo ufw allow.'
            : "ufw isn't installed, so this machine isn't blocking any ports with it. If you use another firewall (iptables, nftables), open the ports below in it."}
        </Notice>
      </div>
    );
  }
  return (
    <div className="space-y-3 rounded-xl border border-neutral-800 p-4">
      <div className="font-medium">1. {name} (on this machine)</div>
      {fw.firewallOff ? (
        <Notice tone={linux ? 'info' : 'warn'}>
          {linux
            ? "ufw is off, so it isn't blocking players. RustDeck won't turn it on for you (that could lock you out of SSH). If you turn it on yourself, allow SSH first, then use the button that appears here."
            : "Windows Firewall is switched off, so it won't block players. (Your VPS provider's firewall still applies.)"}
        </Notice>
      ) : fw.ok ? (
        <Notice tone="ok">{name} lets players in on all the ports below.</Notice>
      ) : (
        <Notice tone="warn">
          {fw.missing.length > 0 && (
            <div>
              {name} is blocking: {fw.missing.map((m) => `${m.protocol} ${m.port}`).join(', ')}.
            </div>
          )}
          {fw.blockingRules > 0 && (
            <div>There {fw.blockingRules === 1 ? 'is a rule' : `are ${fw.blockingRules} rules`} blocking RustDedicated.exe (from a cancelled Windows prompt).</div>
          )}
        </Notice>
      )}
      {!fw.firewallOff && (
        <div className="flex flex-wrap items-center gap-3">
          <Button variant={fw.ok ? 'secondary' : 'primary'} disabled={busy} onClick={() => void run(api.applyFirewall).then(reload)}>
            {busy ? 'Updating firewall…' : fw.ok ? 'Re-apply firewall rules' : `Fix ${name} for me`}
          </Button>
          {!info.admin && !linux && <span className="text-xs text-neutral-500">Windows will ask for administrator permission.</span>}
        </div>
      )}
      <ErrorBox message={error} />
    </div>
  );
}

/** Firewall status plus cloud-firewall (VPS) or port-forwarding (home) guidance. */
export function NetworkPanel({ hostType }: { hostType: 'vps' | 'home' }) {
  const [info, setInfo] = useState<NetworkInfo | null>(null);
  const [ip, setIp] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const reload = useCallback(() => {
    setLoadError(null);
    api.network().then(setInfo).catch((e: Error) => setLoadError(e.message));
  }, []);
  useEffect(() => {
    reload();
    api.publicIp().then((r) => setIp(r.ip)).catch(() => {});
  }, [reload]);

  if (loadError) return <ErrorBox message={loadError} />;
  if (!info) return <p className="text-sm text-neutral-500">Checking the network… (this takes a few seconds)</p>;

  return (
    <div className="space-y-5">
      {info.portsInUse.length > 0 && (
        <Notice tone="bad">
          Another program is already using {info.portsInUse.map((p) => `${p.protocol} ${p.port}`).join(', ')}. Close it, or pick
          different ports in Settings → Network.
        </Notice>
      )}

      <FirewallCard info={info} reload={reload} />

      {hostType === 'vps' ? (
        <div className="space-y-3 rounded-xl border border-neutral-800 p-4">
          <div className="font-medium">2. Your VPS provider's firewall</div>
          <p className="text-sm text-neutral-300">
            Most VPS providers have their own firewall in front of the server. It may be called a <i>Firewall</i>,{' '}
            <i>Security Group</i> or <i>Network rules</i> in their control panel. Add <b>inbound allow</b> rules for these
            ports (source: anywhere):
          </p>
          <PortTable info={info} />
          <p className="text-xs text-neutral-500">
            If your provider has no firewall in their panel, there's nothing to do here. Don't open the RCON port. RustDeck
            keeps it private to this machine.
          </p>
        </div>
      ) : (
        <div className="space-y-3 rounded-xl border border-neutral-800 p-4">
          <div className="font-medium">2. Port forwarding on your router</div>
          <ol className="list-decimal space-y-2 pl-5 text-sm text-neutral-300">
            <li>
              Open your router's settings:{' '}
              {info.gateway ? (
                <a className="text-sky-300 underline" href={`http://${info.gateway}`} target="_blank" rel="noreferrer">
                  http://{info.gateway}
                </a>
              ) : (
                'usually http://192.168.0.1 or http://192.168.1.1'
              )}{' '}
              (the login is often on a sticker on the router).
            </li>
            <li>
              Find <i>Port Forwarding</i> (also called <i>Virtual Server</i>, <i>NAT</i> or <i>Port Mapping</i>). On TP-Link
              it's under Advanced → NAT Forwarding, on Netgear under Advanced → Port Forwarding, on ASUS under WAN → Virtual
              Server.
            </li>
            <li>
              Forward each port below to this PC: <CopyText text={info.primaryLan ?? 'this PC'} />
            </li>
          </ol>
          <PortTable info={info} />
          <p className="text-xs text-neutral-500">
            Tip: many routers can't connect you to your own public IP from inside your home. Use the LAN address to join
            yourself, and ask a friend to test the public one.
          </p>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="text-neutral-400">This server's public IP:</span>
        {ip ? <CopyText text={ip} /> : <span className="text-neutral-500">unknown</span>}
        <Button className="ml-auto" onClick={reload}>
          Check again
        </Button>
      </div>
    </div>
  );
}
