import fs from 'node:fs';
import { StringDecoder } from 'node:string_decoder';

const CHUNK = 1024 * 1024;

/** Follows a growing text file (like `tail -f`) by polling, which works reliably on Windows. */
export class LogTail {
  private pos = 0;
  private partial = '';
  private decoder = new StringDecoder('utf8');
  private timer: NodeJS.Timeout;
  private reading = false;
  receivedData = false;

  constructor(
    private file: string,
    startAtEnd: boolean,
    private onLine: (line: string) => void,
  ) {
    if (startAtEnd && fs.existsSync(file)) this.pos = fs.statSync(file).size;
    this.timer = setInterval(() => void this.poll(), 500);
  }

  private async poll(): Promise<void> {
    if (this.reading) return;
    this.reading = true;
    try {
      const stat = await fs.promises.stat(this.file).catch(() => null);
      if (!stat) return;
      if (stat.size < this.pos) this.pos = 0; // the file was truncated or replaced
      while (stat.size > this.pos) {
        const len = Math.min(CHUNK, stat.size - this.pos);
        const handle = await fs.promises.open(this.file, 'r');
        try {
          const buf = Buffer.alloc(len);
          const { bytesRead } = await handle.read(buf, 0, len, this.pos);
          if (bytesRead === 0) break;
          this.pos += bytesRead;
          this.consume(this.decoder.write(buf.subarray(0, bytesRead)));
        } finally {
          await handle.close();
        }
      }
    } finally {
      this.reading = false;
    }
  }

  private consume(text: string): void {
    const parts = (this.partial + text).split(/\r?\n/);
    this.partial = parts.pop() ?? '';
    for (const line of parts) this.emit(line);
  }

  private emit(line: string): void {
    // Unity adds blank lines and "(Filename: ...)" noise after many lines.
    if (!line.trim() || line.startsWith('(Filename:')) return;
    this.receivedData = true;
    this.onLine(line);
  }

  /** Reads whatever is left, then stops following. */
  async stop(): Promise<void> {
    clearInterval(this.timer);
    while (this.reading) await new Promise((r) => setTimeout(r, 50));
    await this.poll();
    if (this.partial) this.emit(this.partial);
    this.partial = '';
  }
}
