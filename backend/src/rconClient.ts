import { EventEmitter } from 'node:events';
import WebSocket from 'ws';

interface Pending {
  resolve: (reply: string) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

export interface RconBroadcast {
  /** Rust message type: Generic, Log, Warning, Error, Chat, Report… */
  type: string;
  message: string;
}

const RETRY_MS = 5000;
const FIRST_ID = 1000;

/**
 * One long-lived Rust WebRCON connection (ws://127.0.0.1:port/password).
 * Replies are matched to requests by Identifier. Anything else (chat, console broadcasts)
 * is emitted as 'broadcast'. While a target is set it keeps reconnecting, which covers
 * the minutes the server spends loading before RCON opens.
 */
export class RconClient extends EventEmitter {
  connected = false;
  private ws: WebSocket | null = null;
  private target: { port: number; password: string } | null = null;
  private pending = new Map<number, Pending>();
  private nextId = FIRST_ID;
  private retryTimer: NodeJS.Timeout | null = null;

  connect(port: number, password: string): void {
    this.target = { port, password };
    this.open();
  }

  /** Retries right away instead of waiting for the next retry (e.g. the server just finished starting). */
  reconnectNow(): void {
    if (!this.target || this.ws) return;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.open();
  }

  disconnect(): void {
    this.target = null;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    const ws = this.ws;
    this.ws = null;
    ws?.terminate();
    this.setConnected(false);
    this.rejectAll(new Error('RCON disconnected'));
  }

  private setConnected(value: boolean): void {
    if (this.connected === value) return;
    this.connected = value;
    this.emit(value ? 'connected' : 'disconnected');
  }

  private open(): void {
    if (!this.target || this.ws) return;
    const { port, password } = this.target;
    const ws = new WebSocket(`ws://127.0.0.1:${port}/${encodeURIComponent(password)}`, { handshakeTimeout: 5000 });
    this.ws = ws;
    ws.on('open', () => this.setConnected(true));
    ws.on('message', (data) => this.onMessage(data.toString()));
    ws.on('error', () => {}); // a 'close' always follows, and the retry happens there
    ws.on('close', () => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.setConnected(false);
      this.rejectAll(new Error('RCON connection closed'));
      this.scheduleRetry();
    });
  }

  private scheduleRetry(): void {
    if (!this.target || this.retryTimer) return;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      this.open();
    }, RETRY_MS);
  }

  private rejectAll(err: Error): void {
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(err);
    }
    this.pending.clear();
  }

  private onMessage(raw: string): void {
    let msg: { Identifier?: number; Message?: string; Type?: string };
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    const pending = msg.Identifier !== undefined ? this.pending.get(msg.Identifier) : undefined;
    if (pending && msg.Identifier !== undefined) {
      this.pending.delete(msg.Identifier);
      clearTimeout(pending.timer);
      pending.resolve(msg.Message ?? '');
      return;
    }
    this.emit('broadcast', { type: msg.Type ?? 'Generic', message: msg.Message ?? '' } satisfies RconBroadcast);
  }

  private nextIdentifier(): number {
    const id = this.nextId++;
    if (this.nextId > 2_000_000_000) this.nextId = FIRST_ID;
    return id;
  }

  /** Runs a console command and resolves with its output. */
  command(command: string, timeoutMs = 10_000): Promise<string> {
    const ws = this.ws;
    if (!ws || !this.connected) return Promise.reject(new Error('Not connected to the server console (RCON).'));
    const id = this.nextIdentifier();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`No reply to "${command}" within ${Math.round(timeoutMs / 1000)}s.`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      ws.send(JSON.stringify({ Identifier: id, Message: command, Name: 'RustDeck' }));
    });
  }

  /** Sends a command without waiting for output, e.g. `quit`. Returns false if not connected. */
  send(command: string): boolean {
    if (!this.ws || !this.connected) return false;
    this.ws.send(JSON.stringify({ Identifier: this.nextIdentifier(), Message: command, Name: 'RustDeck' }));
    return true;
  }
}

export const rcon = new RconClient();
