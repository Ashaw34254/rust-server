# RustDeck

An easy dashboard for installing and running a Rust dedicated server, built for a **Windows Server VPS**
(and it also works on a home Windows PC). See [PLAN.md](PLAN.md) for the roadmap.

## Put it on a Windows Server VPS

1. Build the release on your PC with `npm run package`. This makes `release/RustDeck-<version>-win-x64.zip` (about 41 MB, Node.js included).
2. Copy the zip to the VPS over **Remote Desktop** and unzip it.
3. Open **PowerShell as Administrator** in the unzipped `RustDeck` folder and run:

   ```powershell
   powershell -ExecutionPolicy Bypass -File .\install.ps1
   ```

   This installs to `C:\Program Files\RustDeck`, starts RustDeck now and at every boot (restarting it if it
   ever stops), adds a desktop shortcut, and opens **http://localhost:8080**.
4. The setup wizard walks you through:
   1. **Location**: picks a drive with enough space (20 GB or more)
   2. **Download**: SteamCMD and the Rust server
   3. **Server**: name, size, map, PvP/PvE
   4. **Mods**: vanilla, Oxide or Carbon (installed for you, and reinstalled after every Rust update)
   5. **Network**: one click to open the Windows Firewall, plus which ports to open in your VPS provider's firewall
   6. **Remote access**: create your owner account and turn on the HTTPS dashboard
   7. **Launch**: start the server and turn on auto-start
5. From then on, manage everything from your own computer at **https://YOUR-VPS-IP:8443**.
   The first time, your browser warns about the self-made certificate. Check that the fingerprint matches
   the one shown in the dashboard, then continue. Add your moderators under **Settings → Team**.

**Upgrading:** unzip the new release and run `install.ps1` again. Settings, accounts, server files and backups
are kept, and a running Rust server keeps running. **Uninstalling:** run
`C:\Program Files\RustDeck\uninstall.ps1`. Your server files and backups are left in place.

| What | Where |
|---|---|
| Program | `C:\Program Files\RustDeck` |
| Accounts, certificate, keys, RustDeck log | `C:\ProgramData\RustDeck` (`rustdeck.log`) |
| Rust server, saves, backups | the data folder chosen in the wizard |
| Port | `PORT=` in `C:\Program Files\RustDeck\.env` (or `install.ps1 -Port 8090`) |

## Dashboard tabs

- **Overview**: start/stop/restart, live stats, 24-hour charts, who's online
- **Map**: view the current procedural map without joining the Rust server. Configure a RustMaps API key under Security; custom map URLs are identified rather than shown as a mismatched seed preview.
- **Players**: kick, ban (permanent or timed), unban, owners/moderators, and a searchable history of everyone who has joined.
  Bans and admins can be managed even while the server is off.
- **Console**: live server log, chat, and a command box
- **Security**:
  - Flagged players: Steam game/VAC bans and account age, ban-list hits, AntiHack violations, with combat log review
  - Shared ban lists through Rust's official centralized-ban check: your other RustDeck servers via a private pinned link, Server Armour or any Rust-format URL, JSON list URLs, and bans.cfg/CSV/JSON imports
  - Steam Web API key, RustMaps map-viewer key, Discord alerts, and an optional Discord server bot for global chat, staff slash commands, and a live status message
- **Schedule / Backups**: restarts, wipes (including automatic force-wipe day), update checks, backups and restores
- **Plugins**: switch between Vanilla, Oxide and Carbon; upload `.cs` plugins or install them from uMod
  (checksum-verified); enable/disable, reload, edit configs, check for updates
- **Settings**: server options, firewall, login and remote access

## Security

- The dashboard on port 8080 only accepts connections from the VPS itself.
- Team accounts with roles:
  - **Owner**: everything
  - **Admin**: runs the server, but can't manage accounts, remote access or Steam/Discord keys
  - **Moderator**: watches the server, kicks/bans/unbans and makes announcements; can't use the console, settings or see the RCON password
- Every change is recorded in the activity log, along with who made it.
- The remote dashboard is HTTPS-only and needs a sign-in. 5 failed sign-ins lock out an address for 15 minutes.
- Sessions are signed cookies (HttpOnly, Secure, SameSite=Strict). A password or role change, or "sign out on all devices", ends that user's sessions.
- Ban-list share links carry the sharing server's certificate fingerprint. The token is only sent after that fingerprint checks out.
- RCON only listens on 127.0.0.1 and is never exposed.
- Machine-wide config (login hash, certificate, data folder choice) lives in `C:\ProgramData\RustDeck`.
- The optional Discord bot is configured by the owner under **Security → Discord server bot**. Its token is stored in the machine-wide integrations file and is never returned to the dashboard. Set the guild, chat/status channels and staff role IDs there; enable Discord's Message Content Intent for chat relay. `/kick`, `/ban` and `/restart` require the configured staff role; `/status` is available in the configured guild.
The **Map** tab uses the owner's RustMaps API key to look up the current seed and size. RustDeck caches successful lookups briefly and does not request map generation. A configured custom map URL cannot be previewed by that seed-based lookup.

## Development

```powershell
npm install
npm run dev          # API on :8080, dashboard with hot reload on :5173
npm run build        # production build (npm start runs it)
npm run package      # release zip in release/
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
