import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

/** Port of the local (127.0.0.1) dashboard listener. The Rust server also uses it for ban checks. */
export const dashboardPort = Number(process.env.PORT ?? 8080);

/** RustDeck's version, from backend/package.json (shipped in the release zip too). */
export const version: string = (() => {
  try {
    return (JSON.parse(fs.readFileSync(fileURLToPath(new URL('../package.json', import.meta.url)), 'utf8')) as { version: string }).version;
  } catch {
    return 'dev';
  }
})();
