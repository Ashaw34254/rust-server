// Publishes a GitHub Release with the Windows zip, which installed RustDecks offer as an update.
//   npm run release
// Needs: a clean, pushed main branch, and the GitHub CLI signed in (gh auth login).
import { execFileSync, execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const sh = (cmd) => execSync(cmd, { cwd: root, encoding: 'utf8' }).trim();
const version = JSON.parse(fs.readFileSync(path.join(root, 'backend/package.json'), 'utf8')).version;
const tag = `v${version}`;

if (sh('git status --porcelain')) {
  console.error('Commit your changes first: the release is built from the committed code.');
  process.exit(1);
}
sh('git fetch origin');
if (sh('git rev-parse HEAD') !== sh('git rev-parse origin/main')) {
  console.error('Push main to GitHub first (git push), so the release tag points at the same code.');
  process.exit(1);
}
if (sh(`git tag -l ${tag}`) || sh(`git ls-remote --tags origin ${tag}`)) {
  console.error(`${tag} already exists. Bump the version first: npm pkg set version=X.Y.Z --workspaces && npm pkg set version=X.Y.Z`);
  process.exit(1);
}

execSync('npm run package', { cwd: root, stdio: 'inherit' });
const zip = path.join(root, 'release', `RustDeck-${version}-win-x64.zip`);
console.log(`\n> Publishing ${tag} on GitHub`);
execFileSync('gh', ['release', 'create', tag, zip, '--title', `RustDeck ${version}`, '--generate-notes', '--target', 'main'], {
  cwd: root,
  stdio: 'inherit',
});
console.log(`\nDone. Installed RustDecks will offer ${version} as an update.`);
