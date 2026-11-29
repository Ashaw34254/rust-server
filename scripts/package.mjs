// Builds the Windows release: release/RustDeck-<version>-win-x64.zip
//
// The zip is self-contained: a copy of the Node.js runtime this script runs on (node/node.exe),
// the built backend with only its production dependencies, the built dashboard, and
// install.ps1 / uninstall.ps1 / RustDeck.cmd. The VPS needs nothing else installed.
//
// Usage: npm run package
import { execFileSync, execSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.platform !== 'win32') {
  console.error('Packaging bundles node.exe, so run it on Windows.');
  process.exit(1);
}

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const backendPkg = JSON.parse(fs.readFileSync(path.join(root, 'backend/package.json'), 'utf8'));
const version = backendPkg.version;
const name = `RustDeck-${version}-win-x64`;

const step = (t) => console.log(`\n> ${t}`);

step('Building');
execSync('npm run build', { cwd: root, stdio: 'inherit' });

// Stage outside the repo so npm doesn't treat it as part of the workspace.
const stageParent = fs.mkdtempSync(path.join(os.tmpdir(), 'rustdeck-release-'));
const stage = path.join(stageParent, 'RustDeck');
fs.mkdirSync(stage);

step('Copying the backend + installing production dependencies');
fs.cpSync(path.join(root, 'backend/dist'), path.join(stage, 'backend/dist'), { recursive: true });
fs.writeFileSync(
  path.join(stage, 'backend/package.json'),
  JSON.stringify(
    { name: backendPkg.name, version, private: true, type: 'module', repository: backendPkg.repository, dependencies: backendPkg.dependencies },
    null,
    2,
  ),
);
execSync('npm install --omit=dev --no-audit --no-fund --no-package-lock --loglevel=error', {
  cwd: path.join(stage, 'backend'),
  stdio: 'inherit',
});

step('Copying the dashboard');
fs.cpSync(path.join(root, 'frontend/dist'), path.join(stage, 'frontend/dist'), { recursive: true });

step(`Bundling Node.js ${process.version}`);
fs.mkdirSync(path.join(stage, 'node'));
fs.copyFileSync(process.execPath, path.join(stage, 'node/node.exe'));
const nodeLicense = path.join(path.dirname(process.execPath), 'LICENSE');
if (fs.existsSync(nodeLicense)) {
  fs.copyFileSync(nodeLicense, path.join(stage, 'LICENSE-node.txt'));
} else {
  // Node.js is MIT-licensed. Ship the notice even if this install has no LICENSE file.
  fs.writeFileSync(
    path.join(stage, 'LICENSE-node.txt'),
    [
      `node\\node.exe is Node.js ${process.version}, (c) Node.js contributors, licensed under the MIT License:`,
      '',
      'Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated',
      'documentation files (the "Software"), to deal in the Software without restriction, including without limitation',
      'the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and',
      'to permit persons to whom the Software is furnished to do so, subject to the following conditions:',
      '',
      'The above copyright notice and this permission notice shall be included in all copies or substantial portions',
      'of the Software.',
      '',
      'THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO',
      'THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT.',
      '',
      `Full license, including the third-party code bundled in Node.js: https://github.com/nodejs/node/blob/${process.version}/LICENSE`,
      '',
    ].join('\r\n'),
  );
}

step('Adding installer scripts');
for (const f of fs.readdirSync(path.join(root, 'packaging'))) {
  let text = fs.readFileSync(path.join(root, 'packaging', f));
  // Windows tools expect CRLF line endings in .cmd/.ps1/.txt files.
  if (/\.(cmd|ps1|txt)$/.test(f)) text = Buffer.from(text.toString('utf8').replace(/\r?\n/g, '\r\n'));
  fs.writeFileSync(path.join(stage, f), text);
}

step('Zipping');
const releaseDir = path.join(root, 'release');
fs.mkdirSync(releaseDir, { recursive: true });
const zip = path.join(releaseDir, `${name}.zip`);
fs.rmSync(zip, { force: true });
// .NET's ZipFile: tar.exe (bsdtar) crashes on this many files plus the large node.exe.
const ps = (s) => `'${s.replace(/'/g, "''")}'`;
execFileSync(
  'powershell.exe',
  [
    '-NoProfile',
    '-NonInteractive',
    '-Command',
    // Entries are added one by one with forward-slash names (the zip standard). Windows
    // PowerShell's CreateFromDirectory writes backslashes, which other unzip tools mishandle.
    `Add-Type -AssemblyName System.IO.Compression, System.IO.Compression.FileSystem
     $base = ${ps(stageParent)}
     $zip = [IO.Compression.ZipFile]::Open(${ps(zip)}, 'Create')
     try {
       Get-ChildItem -LiteralPath ${ps(stage)} -Recurse -File | ForEach-Object {
         $name = $_.FullName.Substring($base.Length + 1).Replace('\\', '/')
         [void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, $_.FullName, $name, 'Optimal')
       }
     } finally { $zip.Dispose() }`,
  ],
  { stdio: 'inherit' },
);
fs.rmSync(stageParent, { recursive: true, force: true });

const mb = (fs.statSync(zip).size / 1024 ** 2).toFixed(1);
console.log(`\nDone: ${path.relative(root, zip)} (${mb} MB)`);
