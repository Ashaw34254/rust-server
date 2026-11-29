# RustDeck

An easy dashboard for installing and running a Rust dedicated server, built for a **Windows Server VPS**
(and it also works on a home Windows PC). See [PLAN.md](PLAN.md) for the roadmap.

## Put it on a Windows Server VPS

1. Connect to the VPS with **Remote Desktop**.
2. Install **Node.js 22 or newer** (LTS) from nodejs.org.
3. Copy this project folder onto the VPS (or `git clone` it), then open **PowerShell as Administrator** in it:
   ```powershell
   npm install
   npm run build
   npm start
   ```
4. In the VPS's browser, open **http://localhost:8080**. The setup wizard walks you through:
   1. **Location**: picks a drive with enough space (20 GB or more)
   2. **Download**: SteamCMD and the Rust server
   3. **Server**: name, size, map, PvP/PvE
   4. **Mods**: vanilla, Oxide or Carbon (installed for you, and reinstalled after every Rust update)
   5. **Network**: one click to open the Windows Firewall, plus which ports to open in your VPS provider's firewall
   6. **Remote access**: set an admin password and turn on the HTTPS dashboard
   7. **Launch**: start the server, auto-start, and start RustDeck when Windows boots
5. From then on, manage everything from your own computer at **https://YOUR-VPS-IP:8443**.
   The first time, your browser warns about the self-made certificate. Check that the fingerprint matches
   the one shown in the dashboard, then continue.

Running PowerShell **as Administrator** lets RustDeck change the firewall and add the boot task without extra prompts.

## Dashboard tabs

- **Overview**: start/stop/restart, live stats, 24-hour charts, who's online
- **Players**: kick, ban (permanent or timed), unban, owners/moderators, and a searchable history of everyone who has joined.
  Bans and admins can be managed even while the server is off.
- **Console**: live server log, chat, and a command box
- **Plugins**: switch between Vanilla, Oxide and Carbon; upload `.cs` plugins or install them from uMod
  (checksum-verified); enable/disable, reload, edit configs, check for updates
- **Settings**: server options, firewall, login and remote access

## Security

- The dashboard on port 8080 only accepts connections from the VPS itself.
- The remote dashboard is HTTPS-only and needs the admin password. Wrong passwords lock out an address for 15 minutes after 5 tries.
- Sessions are signed cookies (HttpOnly, Secure, SameSite=Strict). "Sign out everywhere" and password changes end every session.
- RCON only listens on 127.0.0.1 and is never exposed.
- Machine-wide config (login hash, certificate, data folder choice) lives in `C:\ProgramData\RustDeck`.

## Development

```powershell
npm run dev          # API on :8080, dashboard with hot reload on :5173
```
`RUSTDECK_DEV_FAKE_SERVER=1` swaps in [dev/fake-rust-server.mjs](dev/fake-rust-server.mjs), a pretend Rust server
that speaks WebRCON. Use it to work on the dashboard without the 10 GB download. `RUSTDECK_HOME` and
`RUSTDECK_CONFIG_DIR` override the data and config folders.

## Project layout

```
backend/src/
  index.ts          startup: local listener, remote listener, auto-start
  app.ts            routes, auth/CSRF hooks, WebSocket, remote HTTPS listener
  access.ts         admin password, sessions, lockout, self-signed certificate
  network.ts        Windows Firewall, port checks, public IP, Steam listing, boot task
  setup.ts          drive listing and data-folder choice
  installer.ts      SteamCMD download + Rust install/update job
  serverManager.ts  start/stop/restart, crash detection, re-attach
  rconClient.ts     persistent WebRCON connection
  stats.ts          serverinfo/playerlist polling + 24h history
  mods.ts           Oxide/Carbon install, switch, update, reinstall after Rust updates
  plugins.ts        plugin files, configs, uMod search/install with checksum check
  players.ts        player history, bans (incl. timed), owners/moderators
frontend/src/
  pages/            Setup (wizard), Login, Overview, Players, Console, Plugins, Settings
  components/       Network, RemoteAccess panels
```
