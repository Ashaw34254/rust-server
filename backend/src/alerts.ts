import { errorMessage } from './errors.js';
import { integrations, type AlertEvent } from './integrations.js';
import { log } from './logs.js';
import { getSettings } from './settings.js';

/**
 * Discord webhook alerts. Messages are queued and sent one at a time, slower than Discord's
 * webhook limit (about 30 per minute), and 429 replies are retried after the time Discord asks for.
 */
const COLORS = { info: 0x338ced, good: 0x0aac23, warn: 0xfbb315, bad: 0xdc3c3d } as const;

interface Pending {
  title: string;
  description: string;
  tone: keyof typeof COLORS;
  fields?: { name: string; value: string; inline?: boolean }[];
}

const queue: (Pending & { url: string })[] = [];
let sending = false;

/** Sends an alert if Discord is set up and this kind of event is switched on. */
export function alert(event: AlertEvent, msg: Pending): void {
  const i = integrations();
  if (!i.discordWebhook || !i.alerts[event]) return;
  if (queue.length > 50) return; // don't pile up if Discord is down
  queue.push({ ...msg, url: i.discordWebhook });
  void pump();
}

/** Posts to the PUBLIC announcements webhook (players see it), e.g. wipe news. */
export function announcePublic(msg: Pending): boolean {
  const url = integrations().publicWebhook;
  if (!url || queue.length > 50) return false;
  queue.push({ ...msg, url });
  void pump();
  return true;
}

/** Sends right away and reports errors (used by the "Send test" buttons). */
export async function sendTest(which: 'staff' | 'public' = 'staff'): Promise<void> {
  const url = which === 'public' ? integrations().publicWebhook : integrations().discordWebhook;
  if (!url) throw new Error('Add the webhook URL first.');
  await post(
    url,
    which === 'public'
      ? { title: 'RustDeck test', description: 'Wipe announcements for players will show up here. 📣', tone: 'info' }
      : { title: 'RustDeck test', description: 'Alerts from your Rust server will show up here. ✅', tone: 'good' },
  );
}

async function post(url: string, msg: Pending): Promise<void> {
  const body = {
    username: 'RustDeck',
    embeds: [
      {
        title: msg.title.slice(0, 256),
        description: msg.description.slice(0, 4000),
        color: COLORS[msg.tone],
        fields: msg.fields?.slice(0, 10).map((f) => ({ ...f, value: f.value.slice(0, 1000) || '—' })),
        footer: { text: getSettings().hostname.slice(0, 100) },
        timestamp: new Date().toISOString(),
      },
    ],
    allowed_mentions: { parse: [] }, // never ping @everyone from player-controlled text
  };
  for (let attempt = 0; attempt < 3; attempt++) {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    });
    if (res.ok) {
      await res.body?.cancel().catch(() => {});
      return;
    }
    if (res.status === 429) {
      const wait = Number(((await res.json().catch(() => ({}))) as { retry_after?: number }).retry_after ?? 2);
      await new Promise((r) => setTimeout(r, Math.min(30, wait) * 1000));
      continue;
    }
    await res.body?.cancel().catch(() => {});
    throw new Error(`Discord answered HTTP ${res.status}${res.status === 404 ? ' (the webhook was deleted?)' : ''}`);
  }
  throw new Error('Discord kept rate-limiting the webhook.');
}

async function pump(): Promise<void> {
  if (sending) return;
  sending = true;
  try {
    while (queue.length) {
      const msg = queue.shift()!;
      try {
        await post(msg.url, msg);
      } catch (err) {
        log('rustdeck', `Discord alert failed: ${errorMessage(err)}`);
      }
      await new Promise((r) => setTimeout(r, 2500));
    }
  } finally {
    sending = false;
  }
}

/** Player-supplied text (names, reasons) must not be able to format or mention in Discord. */
export const plain = (s: string) => s.replace(/[*_`~|>@#\\[\]()]/g, (c) => `\\${c}`);
