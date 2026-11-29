import fs from 'node:fs';
import path from 'node:path';
import { HttpError } from './errors.js';
import { mountPoints } from './linux.js';
import { isWindows, paths } from './paths.js';

export const MIN_FREE_GB = 20;
const GB = 1024 ** 3;

export interface Drive {
  root: string;
  freeGb: number;
  totalGb: number;
  /** A RustDeck folder already exists here. */
  hasRustDeck: boolean;
}

export async function listDrives(): Promise<Drive[]> {
  const roots = isWindows
    ? 'CDEFGHIJKLMNOPQRSTUVWXYZ'.split('').map((l) => `${l}:\\`).filter((r) => fs.existsSync(r))
    : mountPoints();
  const drives = await Promise.all(
    roots.map(async (root) => {
      try {
        const s = await fs.promises.statfs(root);
        return {
          root,
          freeGb: Math.round(((s.bavail * s.bsize) / GB) * 10) / 10,
          totalGb: Math.round(((s.blocks * s.bsize) / GB) * 10) / 10,
          hasRustDeck: fs.existsSync(path.join(root, 'RustDeck', 'rustdeck.settings.json')),
        };
      } catch {
        return null; // e.g. an empty card reader slot
      }
    }),
  );
  return drives.filter((d): d is Drive => d !== null && d.totalGb > 1);
}

/** Checks a folder the user picked and creates it. Returns the normalised path. */
export function prepareHome(input: unknown): string {
  if (typeof input !== 'string' || !input.trim()) throw new HttpError(400, 'Choose a folder.');
  const home = path.resolve(input.trim());
  if (!path.isAbsolute(input.trim())) throw new HttpError(400, isWindows ? 'Use a full path, like D:\\RustDeck.' : 'Use a full path, like /home/rustdeck/RustDeck.');
  if (isWindows && !/^[A-Za-z]:\\/.test(home)) throw new HttpError(400, 'Use a folder on a local drive, like D:\\RustDeck.');
  if (isWindows && path.parse(home).root === home) throw new HttpError(400, 'Pick a folder, not the whole drive (e.g. D:\\RustDeck).');
  try {
    fs.mkdirSync(home, { recursive: true });
    fs.accessSync(home, fs.constants.W_OK);
  } catch {
    throw new HttpError(400, `RustDeck cannot create or write to ${home}.`);
  }
  return home;
}

export function homeIsInstalled(): boolean {
  return fs.existsSync(paths.serverExe);
}
