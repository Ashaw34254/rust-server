import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

/** Port of the local (127.0.0.1) dashboard listener. The Rust server also uses it for ban checks. */
export const dashboardPort = Number(process.env.PORT ?? 8080);

const pkg: { version?: string; repository?: { url?: string } | string } = (() => {
  try {
    return JSON.parse(fs.readFileSync(fileURLToPath(new URL('../package.json', import.meta.url)), 'utf8'));
  } catch {
    return {};
  }
})();

/** RustDeck's version, from backend/package.json (shipped in the release zip too). */
export const version: string = pkg.version ?? 'dev';

/** "owner/repo" on GitHub that releases come from (package.json "repository"). */
export const updateRepo: string | null = (() => {
  const url = typeof pkg.repository === 'string' ? pkg.repository : pkg.repository?.url;
  return /github\.com[/:]([\w.-]+\/[\w.-]+?)(\.git)?$/.exec(url ?? '')?.[1] ?? null;
})();

/** The folder RustDeck runs from: …/backend/dist/../.. */
export const appRoot = fileURLToPath(new URL('../../', import.meta.url));
