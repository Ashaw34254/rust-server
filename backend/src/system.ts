import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { missingTools } from './linux.js';
import { isWindows, paths } from './paths.js';

const GB = 1024 ** 3;

export interface Check {
  label: string;
  value: string;
  level: 'ok' | 'warn' | 'bad';
  hint?: string;
}

export function lanAddresses(): string[] {
  return Object.values(os.networkInterfaces())
    .flat()
    .filter((i): i is os.NetworkInterfaceInfo => !!i && i.family === 'IPv4' && !i.internal)
    .map((i) => i.address);
}

export async function systemInfo(installed: boolean) {
  const totalMem = os.totalmem();
  const freeMem = os.freemem();
  let diskFree: number | null = null;
  let diskTotal: number | null = null;
  try {
    const stat = await fs.promises.statfs(path.parse(paths.home).root);
    diskFree = stat.bavail * stat.bsize;
    diskTotal = stat.blocks * stat.bsize;
  } catch {
    // statfs is not supported on this platform or drive
  }

  const checks: Check[] = [
    {
      label: 'Memory (RAM)',
      value: `${(totalMem / GB).toFixed(1)} GB total, ${(freeMem / GB).toFixed(1)} GB free`,
      level: totalMem >= 16 * GB ? 'ok' : totalMem >= 12 * GB ? 'warn' : 'bad',
      hint:
        totalMem >= 16 * GB
          ? undefined
          : 'A Rust server needs about 12 GB of free RAM. Use a smaller map (3000 or less) and close other programs.',
    },
    {
      label: 'Disk space',
      value: diskFree === null ? 'unknown' : `${(diskFree / GB).toFixed(1)} GB free on ${path.parse(paths.home).root}`,
      level: diskFree === null ? 'warn' : diskFree >= (installed ? 5 : 25) * GB ? 'ok' : diskFree >= 15 * GB ? 'warn' : 'bad',
      hint:
        diskFree !== null && diskFree < (installed ? 5 : 25) * GB
          ? 'The server needs about 15 GB, plus room for saves, backups and updates.'
          : undefined,
    },
    {
      label: 'Processor',
      value: `${os.cpus().length} threads, ${os.cpus()[0]?.model.trim() ?? 'unknown CPU'}`,
      level: os.cpus().length >= 4 ? 'ok' : 'warn',
      hint: os.cpus().length >= 4 ? undefined : 'Rust runs best on a CPU with 4 or more threads.',
    },
  ];
  if (!isWindows) {
    const missing = missingTools();
    checks.push({
      label: 'Linux packages',
      value: missing.length ? `Missing: ${missing.map((m) => m.tool).join(', ')}` : 'zip, unzip and 32-bit libraries are installed',
      level: missing.length ? 'bad' : 'ok',
      hint: missing.length ? `Install them: sudo apt install ${[...new Set(missing.map((m) => m.pkg))].join(' ')}` : undefined,
    });
  }

  return {
    platform: `${os.type()} ${os.release()}`,
    home: paths.home,
    totalMem,
    freeMem,
    diskFree,
    diskTotal,
    lan: lanAddresses(),
    checks,
  };
}
