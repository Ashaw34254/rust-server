# RustDeck

An easy dashboard for installing and running a Rust dedicated server, built for a **Windows Server VPS**
(it also works on a home Windows PC, and on an Ubuntu/Debian Linux VPS). See [PLAN.md](PLAN.md) for the roadmap.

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

## Put it on a Linux VPS (Ubuntu / Debian)

1. Clone the repository on the VPS and run the installer:

   ```bash
   git clone https://github.com/Ashaw34254/rust-server.git && cd rust-server
   sudo ./packaging/install-linux.sh          # or --port 8090
   ```

   It installs zip, unzip, ufw and the 32-bit runtime SteamCMD needs (and Node.js 22 if missing), creates a
   `rustdeck` system user, builds RustDeck into `/opt/rustdeck` and runs it as the `rustdeck` systemd service,
   started at boot.
2. The dashboard listens on the VPS itself only. From your computer, open an SSH tunnel and browse to
   **http://localhost:8080**:

   ```bash
   ssh -L 8080:localhost:8080 you@your-vps
   ```
3. Follow the same setup wizard. Once the HTTPS remote dashboard is on, you don't need the tunnel any more.

| What | Where |
|---|---|
| Program | `/opt/rustdeck` |
| Accounts, certificate, keys, RustDeck log | `/home/rustdeck/.config/rustdeck` (also `journalctl -u rustdeck`) |
| Rust server, saves, backups | the data folder chosen in the wizard (default `/home/rustdeck/RustDeck`) |

- **Firewall:** RustDeck manages its own rules in **ufw** (the installer lets the `rustdeck` user run `ufw`
  through sudo, and nothing else). It never turns ufw on, because that could lock you out of SSH. If you turn it
  on yourself, run `sudo ufw allow OpenSSH` first.
- **Restarting RustDeck** (`sudo systemctl restart rustdeck`) keeps the Rust server running. RustDeck re-attaches to it.
- **Upgrading:** `git pull`, then run `install-linux.sh` again. **Uninstalling:**
  `sudo /opt/rustdeck/packaging/uninstall-linux.sh` (server files and backups are kept).

## Dashboard tabs

- **Overview**: start/stop/restart, live stats, 24-hour charts, who's online
- **Players**: kick, ban (permanent or timed), unban, owners/moderators, and a searchable history of everyone who has joined.
  Bans and admins can be managed even while the server is off.
- **Console**: live server log, chat, and a command box
- **Chat**: search 30 days of chat, mute and unmute, and a chat filter (filtered words and spam lead to a mute or kick)
- **Map**: the current map and previews of new seeds through RustMaps (free API key). Pick a previewed map and the next wipe uses it
- **Security**:
  - F7 reports inbox: what players reported, who else reported the same person, close/reopen
  - Flagged players: Steam game/VAC bans and account age, ban-list hits, AntiHack violations, with combat log review
  - Shared ban lists through Rust's official centralized-ban check: your other RustDeck servers via a private pinned link, Server Armour or any Rust-format URL, JSON list URLs, and bans.cfg/CSV/JSON imports
  - Steam Web API key and Discord alerts
  - Discord bot: in-game chat ↔ a Discord channel, a live status message, and staff slash commands
    (`/status`, `/players`, `/kick`, `/ban`, `/unban`, `/say`, `/restart`) allowed by Discord role
- **Schedule / Backups**: restarts, wipes (including automatic force-wipe day), update checks, backups and restores,
  plus off-site copies in S3-compatible storage (Cloudflare R2, Backblaze B2, Amazon S3…)
- **Plugins**: switch between Vanilla, Oxide and Carbon; upload `.cs` plugins or install them from uMod
  (checksum-verified); enable/disable, reload, edit configs, check for updates
- **Settings**: server options, firewall, login and remote access, listing sites (BattleMetrics rank, `!vote` rewards for
  Rust-Servers.net, RustServers.gg and BestServers.com without a plugin)

## Several servers

**Settings → Servers → Add server** runs another Rust server from the same dashboard, each with its own data folder, ports,
backups, schedule, plugins and settings. Switch between them with the menu at the top. Team accounts and remote access are
shared, and the ban dialog can ban a player on all servers at once. Each extra server runs as its own RustDeck process behind
the main one, and only accepts requests from it. Every Rust server needs about 8–12 GB of RAM, so check the machine has room.
A Discord bot needs its own token per server.

## Security

- The dashboard on port 8080 only accepts connections from the VPS itself.
- Team accounts with roles:
  - **Owner**: everything
  - **Admin**: runs the server, but can't manage accounts, remote access or Steam/Discord keys
  - **Moderator**: watches the server, kicks/bans/unbans and makes announcements; can't use the console, settings or see the RCON password
- Every change is recorded in the activity log, along with who made it.
- The remote dashboard is HTTPS-only and needs a sign-in. With your own domain (Settings → Remote access), RustDeck gets a free
  Let's Encrypt certificate and renews it, so browsers show no warning. That needs TCP 80 open for the domain check.
- 5 failed sign-ins lock out an address for 15 minutes.
- Sessions are signed cookies (HttpOnly, Secure, SameSite=Strict). A password or role change, or "sign out on all devices", ends that user's sessions.
- Ban-list share links carry the sharing server's certificate fingerprint. The token is only sent after that fingerprint checks out.
- RCON only listens on 127.0.0.1 and is never exposed.
- Machine-wide config (login hash, certificate, data folder choice) lives in `C:\ProgramData\RustDeck`.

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
