# RustDeck: Plan for an Easy Rust Server Setup and Dashboard Tool

**Goal:** One app that takes someone with no server experience from nothing to a running, manageable Rust server, all done through a web dashboard with no command line.

**Target:** Windows 10/11 and Windows Server first, plus Ubuntu/Debian Linux.

---

## 1. How a Rust server works (research summary)

These are the facts the software has to automate.

| Topic | What we learned |
|---|---|
| **Server files** | You install them with **SteamCMD** using an anonymous login and Steam app ID **258550**: `steamcmd +force_install_dir <dir> +login anonymous +app_update 258550 validate +quit`. If `+login` is missing, the install fails with a "No subscription" error. Beta branches can be picked with `-beta staging`. |
| **Launching** | `RustDedicated.exe -batchmode +server.port 28015 +server.identity "myserver" +server.hostname "..." ...` |
| **Config file** | `server/<identity>/cfg/server.cfg` is read at startup and **overrides** command-line settings. It is the cleaner place to keep settings. |
| **Ports** | Game port 28015 (UDP), query port 28017 (UDP; it must differ from the game port), RCON port 28016 (TCP), Rust+ app port 28082 (TCP). |
| **Hardware** | Around **12 GB of free RAM** and **15 GB or more of disk** for a current server. Older docs say 8 GB, but plan for 12 or more. |
| **Remote control (RCON)** | **WebRCON**: a WebSocket at `ws://<ip>:<rcon_port>/<rcon_password>`, turned on with `+rcon.web 1`. You send JSON like `{"Identifier": 1001, "Message": "status", "Name": "WebRcon"}`, and the reply carries back the same `Identifier`. Console lines and chat also arrive without being asked for (each has a `Type`: Generic, Chat, and so on). Facepunch publishes a reference client at github.com/Facepunch/webrcon. |
| **Useful RCON commands** | `serverinfo` (returns JSON with FPS, player count, memory, entities and uptime), `playerlist` (JSON), `status`, `say`, `kick`, `ban`, `server.save`, `quit`. |
| **Mods** | **Oxide (uMod)**: the oldest framework with the biggest plugin library. **Carbon**: a drop-in replacement that runs most Oxide plugins and claims faster startup. Plugins are `.cs` files placed in `oxide/plugins` or `carbon/plugins`. **Running a SteamCMD update overwrites the mod files**, so the framework must be reinstalled after every update. Never switch frameworks while the server is running. |
| **Wipes** | Facepunch's **forced wipe** is the **first Thursday of every month**, around 2 PM US Eastern (19:00 UTC in winter). Every server must update and wipe its map. Blueprint wipes are optional. A map wipe deletes the `*.map` and `*.sav*` files in `server/<identity>/`. A blueprint wipe also deletes `player.blueprints.*.db`. |

---

## 2. What the user sees

```
┌─────────────────────────────────────────────────────────────┐
│  RustDeck          ● ONLINE   42/100 players   FPS 60       │
├──────────┬──────────────────────────────────────────────────┤
│ Overview │  [Start] [Stop] [Restart] [Update] [Wipe…]       │
│ Console  │                                                  │
│ Players  │  CPU ▂▃▅▃▂   RAM 9.1 GB   Uptime 3d 4h            │
│ Settings │  Players over 24h  ▁▂▃▅▇▆▄▃                      │
│ Plugins  │                                                  │
│ Wipes    │  Next force wipe: Thu 7 Jan 2027 (in 9 days)     │
│ Backups  │  Recent events: player joined, auto-save, …      │
│ Schedule │                                                  │
└──────────┴──────────────────────────────────────────────────┘
```

**First run is a setup wizard** with 6 steps:
1. **System check:** RAM, free disk space, Windows version, and whether the ports are free. Results show as green, yellow or red with plain-English fixes.
2. **Install:** downloads SteamCMD and the Rust server, with a progress bar.
3. **Basics:** server name, description, max players, map size (a slider with suggestions: 3000 for small, 4000 for medium), seed (with a "random" button), and PvP or PvE.
4. **Mods:** Vanilla, Oxide or Carbon, with a one-line explanation of each.
5. **Network:** creates the Windows Firewall rules automatically, shows your public IP, and gives a step-by-step **port-forwarding guide** plus a "Test if reachable" button.
6. **Launch:** starts the server and shows the connect command (`client.connect <ip>:28015`) with a copy button.

---

## 3. Architecture

```
 Browser (localhost:8080)
        │  HTTP + WebSocket
        ▼
 ┌──────────────────────────┐        ┌────────────────────────┐
 │  RustDeck backend        │ spawns │  RustDedicated.exe     │
 │  (Node.js + TypeScript)  ├───────►│  (stdout → log stream) │
 │                          │◄──────►│  WebRCON :28016        │
 │  • process manager       │  ws    └────────────────────────┘
 │  • RCON client           │
 │  • SteamCMD runner       │        ┌────────────────────────┐
 │  • scheduler (cron)      ├───────►│  steamcmd.exe          │
 │  • SQLite (history/logs) │        └────────────────────────┘
 └──────────────────────────┘
```

**Stack (recommended)**
- **Backend:** Node.js 22 with TypeScript, using **Fastify** (HTTP server), **ws** (WebSockets), **better-sqlite3** (database), **node-cron** (scheduling) and **zod** (config validation).
- **Frontend:** **React with Vite**, **Tailwind** and **shadcn/ui** for components, and **Recharts** for graphs. The frontend is built once and served by the backend.
- **Packaging:** **Tauri** or a single exe made with Node SEA or pkg, so the user just double-clicks `RustDeck.exe`. An installer adds a Start-menu shortcut and "Run on startup".
- **Why this stack:** it is one language for everything, has good WebSocket support, and gives an easy single-exe build.

**Folder layout for the user's data**
```
C:\RustDeck\
  steamcmd\
  server\                 ← RustDedicated.exe lives here
    server\<identity>\    ← saves, cfg\server.cfg, oxide/carbon data
  backups\
  rustdeck.db             ← settings, player history, metrics
```

---

## 4. Features by module

### A. Installer and updater
- Downloads `steamcmd.zip` from Valve and unzips it.
- Runs the `app_update 258550` command and reads SteamCMD's output to drive a progress bar.
- **Update check:** compares the installed build ID (`steamapps/appmanifest_258550.acf`) with the latest one. SteamCMD's `+app_info_print 258550` reports the latest build. If an update is available, a button appears.
- **After every update:** reinstalls the chosen mod framework automatically. Oxide comes from uMod's GitHub releases and Carbon from its GitHub releases.

### B. Process manager
- Starts `RustDedicated.exe` with arguments built from the settings and writes `server.cfg`.
- Captures stdout into the live console and the log file.
- States: Stopped → Starting → Online → Stopping. The server counts as Online once RCON connects.
- **Graceful stop:** sends `say` warnings at 5 minutes, 1 minute and 10 seconds, then `server.save`, then `quit`. It kills the process only if it is still running after a timeout.
- **Auto-restart on crash** (with a limit on how many restarts in a row), plus an optional daily restart time.

### C. RCON client
- Keeps a persistent WebSocket connection that reconnects with backoff.
- Uses request/response matching on `Identifier` and passes unsolicited messages to the console and chat feeds.
- Polls `serverinfo` every 5 seconds to feed the dashboard, and `playerlist` every 15 seconds to feed the players page.
- **The RCON password is generated automatically**, and RCON is bound so it is not exposed publicly unless the user turns that on.

### D. Dashboard pages
| Page | Contents |
|---|---|
| **Overview** | Status, players, FPS, RAM and CPU of the server process, uptime, 24-hour graphs, next wipe countdown |
| **Console** | Live log with filters (chat, errors, all), a command box with autocomplete for common commands |
| **Players** | Online list (name, Steam ID, ping, time online), buttons for Kick, Ban and Teleport, ban list, player history from the database |
| **Settings** | Forms for every common `server.cfg` setting with tooltips. "Advanced" shows the raw file. Changes are validated before they are saved. |
| **Plugins** | Lists installed plugins, uploads a `.cs` file by drag-and-drop, enables or disables (moves files in or out), reloads with `oxide.reload` or `c.reload`, and edits plugin config JSON |
| **Wipes** | Buttons for "Map wipe" and "Map + blueprint wipe", a new-seed option, an automatic force-wipe schedule (first Thursday), and custom wipe schedules (weekly or every two weeks) |
| **Backups** | Zips the identity folder on a schedule and before every wipe or update, and restores with one click. Keeps the last N backups. |
| **Schedule** | One list of all scheduled jobs: restarts, wipes, update checks, backups, timed chat messages |

### E. Wipe automation (force-wipe day)
1. From about 2 PM US Eastern on the first Thursday, poll for a new build every 5 minutes.
2. When the new build appears: warn players → make a backup → stop → update → reinstall the mod framework → wipe the map (and blueprints if set) → optionally pick a new seed → start.
3. Log every step. Optionally post to a Discord webhook.

### F. Security
- The dashboard listens on **localhost only** by default. Access from another device is opt-in and requires a login.
- First run creates an admin password, stored as a bcrypt hash.
- Every command sent to the server is written to the audit log.

---

## 5. Build phases

> **Status (29 Nov 2026): phases 0–7 and 6.5 are built as v1.0.0.** Each phase passed an end-to-end test
> against the fake dev server. Not yet run against a real RustDedicated on the VPS:
> - the AntiHack log line format, `server.bansServerEndpoint` and `combatlog` output
> - the force-wipe-day update detection, and Oxide/Carbon loading
> - `install.ps1` as Administrator (both scripts were checked for syntax only)

| Phase | Deliverable | Rough effort |
|---|---|---|
| **0. Skeleton** | Monorepo (`/backend`, `/frontend`), TypeScript, lint, dev script, "hello dashboard" | ½ day |
| **1. Install and run** | SteamCMD download and install, server.cfg generation, start/stop, live console from stdout | 2–3 days |
| **2. RCON and the main dashboard** | WebRCON client, Overview page with live stats, console commands | 2 days |
| **3. Setup wizard** | All 6 steps, including firewall rules and the port test | 2 days |
| **4. Players and settings** | Players page, settings forms, ban list | 2 days |
| **5. Mods and plugins** | Oxide or Carbon install, reinstall after update, plugin manager | 2 days |
| **6. Wipes, backups, scheduler** | Wipe logic, force-wipe automation, backups, cron jobs | 2–3 days |
| **7. Polish and packaging** | Login, Discord webhook, single-exe build and installer, docs | 2–3 days |

**MVP = phases 0 to 3.** At that point you can install, configure, launch and watch a server from the browser.

---

## 5b. Phase 6.5: Anti-cheat, ban lists and team access (before phase 7)

**Target:** a Windows Server VPS that several admins manage remotely.

| Part | What it does | Notes |
|---|---|---|
| **Shared ban lists** | RustDeck serves Rust's official **centralized ban** check: it sets `server.bansServerEndpoint` to `http://127.0.0.1:<dashboard>/rust-bans/` and replies in Facepunch's format (`steamId`, `reason`, `expiryDate`, `isMute`, or 404 if not banned). The check combines bans from all your sources. | `server.bansServerFailureMode 0`, so if RustDeck is down, players can still join. Changes apply live, with no restart. |
| Sources | (1) **RustDeck feeds:** your other servers or friends' servers share their bans through a private link with a token. (2) **Rust-format ban URLs:** Server Armour or any compatible service; you paste the URL it gives you. (3) **Imports:** another server's `bans.cfg`, CSV or JSON. | Feeds are re-synced every 15 minutes. Remote URLs are checked per join, with a short timeout and caching. |
| **Steam join screening** | When a player joins, RustDeck checks Valve's API: game bans (Rust cheaters banned by EAC get one) and how recent they are, VAC bans, community bans, account age, public or private profile, and Rust hours. | Needs a free Steam Web API key. Players are **flagged and an alert is sent; nobody is auto-kicked**, so you decide. |
| **Cheat signals** | Counts AntiHack violations per player from the server log, runs `combatlog` from the Players page, and gives each player a "suspicion" summary. | |
| **Discord alerts** | Sends a webhook message for suspicious joins, bans, AntiHack kicks, crashes, wipes, updates and backup failures. You choose which events. | |
| **Team logins** | Separate accounts with roles. **Owner** can do everything. **Admin** has everything except users and remote access. **Moderator** can view, kick, ban, unban and send announcements, but can't use the console, change settings or see the RCON password. Includes an audit log of who did what. | The current password becomes the first owner account. |
| **Phone-friendly** | A navigation bar that scrolls sideways, tables that scroll, buttons that wrap, and layouts checked at phone width. | |

---

## 5c. v1.5 roadmap

Ordered by priority. ✅ means done; the other items are planned.

> **Status (29 Nov 2026):** every item except 1 is built. Item 1 is testing on a real RustDedicated on the VPS, together with the
> outside services that were only tested against stand-ins here (listed in item 1).

**Tier 1: harden v1.0**

| # | Item | Notes |
|---|---|---|
| 1 | **Verify on real RustDedicated** | AntiHack lines, `server.bansServerEndpoint`, `combatlog`, force-wipe build detection, Oxide/Carbon loading. Also the real Discord bot (tested against a mock gateway), the real RustMaps API (tested against a mock built from two open-source clients), the F7 report message format, `mutechat`/`unmutechat`, Carbon on Linux (Doorstop variables), vote-site and BattleMetrics answers, and off-site backups to a real R2/B2 bucket (tested against moto with signature checking on). Fix the code wherever the fake server got something wrong. Needs the VPS. |
| 2 | ✅ **History that survives restarts** | SQLite through Node's built-in `node:sqlite` (no extra native dependency). Server metrics kept 30 days (30-second samples, thinned to 5-minute averages after 24 hours), operation/task history, player sessions. Charts get 24h / 7d / 30d ranges. |
| 3 | ✅ **Self-update** | "RustDeck x.y is available → Update", reusing the installer's upgrade path. Needs a place to publish releases (e.g. GitHub Releases). |

**Tier 2: bigger wins**

| # | Item | Notes |
|---|---|---|
| 4 | ✅ **Two-way Discord bot** | In-game ↔ Discord chat bridge, staff slash commands (`/status`, `/players`, `/kick`, `/ban`, `/unban`, `/say`, `/restart`), and a live status message (players, next wipe, connect command). Needs a bot token and the Message Content intent. Staff rights come from two Discord role IDs. |
| 5 | ✅ **Wipe announcements** | Post to Discord and in-game at 24h / 1h / when the wipe is live, with the new map. |
| 6 | ✅ **Map viewer** | Current map, and seed previews before a wipe, through the RustMaps API (needs a free key). A previewed map can be picked for the next wipe. |
| 7 | ✅ **Off-site backups** | Upload to Cloudflare R2, S3 or Backblaze B2 (any S3-compatible service) after each backup, with its own retention. Large backups go up in 64 MB parts. Off-site copies can be downloaded back to restore. |
| 8 | ✅ **Performance alerts** | Discord alerts for low FPS, high RAM, a fast-growing entity count or low disk space, each with a suggested fix. |

**Tier 3: admin quality of life**

| # | Item | Notes |
|---|---|---|
| 9 | ✅ **Oxide/Carbon permissions editor** | Groups, users and permissions in a UI. |
| 10 | ✅ **F7 reports inbox** | Reports from RCON `Report` messages and `cheatreport` log lines, in the Security tab and on the player's profile. Being reported by 2+ players in 30 days flags them. The exact message format is to verify on a real server (item 1). |
| 11 | ✅ **Player profile page** | Sessions, aliases, Steam info, combat log, chat history, notes, warnings, bans. |
| 12 | ✅ **Advanced config editor** | Full `server.cfg` and convars with search, plus custom maps (`levelurl`). |
| 13 | ✅ **Chat moderation** | Word filter (whole words, `*` wildcards, look-alike letters), strikes then mute/kick, spam detection, timed mutes, searchable 30-day chat log (Chat tab). Rust shows messages before RustDeck sees them, so the filter acts afterwards. Mutes use `mutechat`/`unmutechat` (to verify on a real server). |

**Tier 4: reach**

| # | Item | Notes |
|---|---|---|
| 14 | ✅ **Let's Encrypt with your domain** | No browser warning, easier for moderators. Built-in ACME client (HTTP-01 on port 80), renewed 30 days before expiry and swapped in without a restart. Tested end to end against Pebble, Let's Encrypt's test server. |
| 15 | ✅ **Several servers in one RustDeck** | Settings → Servers adds a server with its own data folder. Each extra server runs as its own RustDeck worker process (127.0.0.1 only, accepts only the hub's secret); the main process is the hub for sign-in, team accounts, remote HTTPS and Let's Encrypt, and passes requests to the server picked in the header switcher. Ports are checked across servers, firewall rules are kept per server, and bans can be given on all servers at once. |
| 16 | ✅ **Linux support** | Ubuntu/Debian with systemd and ufw: `packaging/install-linux.sh` (service user, sudo for ufw only, `KillMode=process` so restarts keep the game running), zip backups, Carbon via Doorstop `LD_PRELOAD`, Rust's library path, `/proc` process checks, disk list from `/proc/mounts`. Tested in an Ubuntu 24.04 container with the fake server (no systemd there, so the service was started by hand). |
| 17 | ✅ **Server listing sites** | Vote rewards without a plugin (players type `!vote`; Rust-Servers.net, RustServers.gg, BestServers.com, same API calls as the EasyVote plugin), and this server's BattleMetrics page and rank. Tested against mocks: the sites' real answers are to verify (item 1). |
| 18 | **FiveM (GTA V) support** | A second game behind a game adapter. See section 5d. |

---

## 5d. Multi-game support: FiveM

**Goal:** the same dashboard (logins, team roles, backups, schedules, alerts, remote access, Windows installer) runs a
**FiveM (FXServer)** server as well as Rust. About half of the backend works for any game already. The other half calls Rust
directly: WebRCON, SteamCMD, SteamIDs, convars, Oxide/Carbon and wipes.

### How FiveM differs (research summary)

| Topic | Rust (today) | FiveM |
|---|---|---|
| **Server files** | SteamCMD app 258550, build IDs | FXServer build zip from `runtime.fivem.net` (Windows builds), pinned to a version. No SteamCMD. |
| **License** | None | A **Cfx.re license key** (`sv_licenseKey`) the owner creates at keymaster.fivem.net. The wizard asks for it. |
| **Config** | `server.cfg` with convars | Its own `server.cfg`: `sv_hostname`, `sv_maxclients`, `set`/`sets`, `endpoint_add_tcp/udp`, `ensure <resource>` |
| **Ports** | 28015 UDP, 28016/28082 TCP | **30120 TCP + UDP** |
| **Console/commands** | WebRCON (WebSocket, JSON) | FiveM's RCON is Quake-style UDP. It is simpler and safer to write to FXServer's **stdin** and read stdout, because RustDeck starts the process anyway. |
| **Stats** | `serverinfo`, `playerlist` | HTTP on the game port: `/info.json`, `/dynamic.json`, `/players.json`. There's no server FPS or entity count; use player count, ping, CPU and RAM. |
| **Player IDs** | SteamID64 only | Several identifiers per player: `license:`, `fivem:`, `discord:`, `steam:` (hex), `ip:`. Steam is optional. |
| **Bans/admins** | Built into the game (`ban`, `ownerid`, `bans.cfg`) | **No built-in bans.** Admin rights use ACE permissions (`add_principal`, `add_ace`). |
| **Mods** | Oxide/Carbon + uMod `.cs` plugins | **Resources** (Lua/JS/C# folders) turned on with `ensure`. Roleplay servers usually add a framework (ESX, QBCore, Qbox) and a **MySQL/MariaDB** database (oxmysql). |
| **Wipes** | Monthly force wipe | Not a thing. Hide wipe features. |
| **Existing panel** | — | **txAdmin** ships with FXServer and is free. RustDeck is for personal use only (not released), so the only question is whether having both servers in one dashboard is worth the work. If it isn't, run txAdmin for FiveM. |

### Phases

| Phase | Deliverable | Rough effort |
|---|---|---|
| **F1. Game adapter** | A `GameAdapter` interface: `install`, `checkUpdate`, `buildLaunchArgs`, `writeConfig`, `isGameProcess`, `sendCommand`, `pollStats`, `listPlayers`, `kick`, `ban`, `unban`, `setRole`, `gracefulStop`, `saveCommand`, `ports`, plus `features` flags (`wipes`, `steamScreening`, `frameworks`, `centralBans`, …). | 1 day |
| **F2. Move Rust behind it** | Move the Rust code into `backend/src/games/rust/` **without changing behaviour**. Every direct `rcon.command(...)` call (app, players, config, schedule, banlists, backups, perms, plugins, ops, stats) goes through the adapter. All existing tests against the fake Rust server must still pass. | 2–3 days |
| **F3. Game choice and identity** | The game type lives in settings and the setup wizard's first step. Player records get a **primary ID plus a list of identifiers** instead of the SteamID regex. The UI shows or hides pages and wizard steps from `features` (no Wipes, Steam screening or Oxide for FiveM). | 2 days |
| **F4. FiveM adapter: core** | Download and update FXServer builds, write `server.cfg`, license-key step, start/stop through stdin (`quit`), live console, stats and players from the HTTP endpoints, firewall rules for 30120. | 3 days |
| **F5. FiveM bans and admins** | A small bundled **`rustdeck` Lua resource**: rejects banned players in `playerConnecting` (connect deferrals), reports joins and leaves, and runs kicks. It talks to RustDeck over a token-protected route on 127.0.0.1. Admins and moderators are mapped to ACE groups. Shared ban lists run over the existing RustDeck feed links. | 2–3 days |
| **F6. Resources manager** | The Plugins page for FiveM: list, upload (zip), `ensure`/stop/restart resources live, edit resource configs. | 2 days |
| **F7. Frameworks and database** *(optional)* | Install MariaDB, and one-click ESX / QBCore / Qbox recipes. Database dumps go into backups. | 3–5 days |
| **F8. Dev and docs** | `dev/fake-fivem-server.mjs` (stdin console + `/players.json`), README section, rename user-facing "Rust" text where it is generic. | 1 day |

**Order:** F1–F3 are a safe refactor that is worth doing even before FiveM. **FiveM MVP = F1 to F5.**
Running Rust and FiveM **at the same time** can build on item 15: each server already runs in its own worker process, so a
FiveM worker would sit next to the Rust ones behind the same hub.

**To verify on a real FXServer:** stdin commands on Windows when started without a console window, the shape of `/players.json`, build
download URLs and the "latest recommended" lookup, and deferral behaviour when RustDeck is down. If RustDeck is down, let players join, the
same as with Rust bans.

---

## 6. Risks and how to handle them

| Risk | Plan |
|---|---|
| Not enough RAM on the PC | The system check warns before installing. Suggest smaller map sizes. |
| Port forwarding is confusing | A guide for each router brand, a reachability test, and a tip to try UPnP |
| A Rust update breaks Oxide or Carbon plugins | Back up before every update. Show plugin load errors from the console on the Plugins page. |
| The forced wipe time shifts | Watch for the new build instead of relying on a fixed time |
| RCON exposed to the internet | Bind it locally, use a strong generated password, warn if it is made public |
| The game adapter refactor breaks Rust features | Do F2 as a behaviour-free move, run the full fake-server test pass before starting F4 |
| FiveM support costs more than it gives back | Build only what you'll use (F1–F5). For anything else, txAdmin is already on the server. |

---

## 7. Existing tools (for reference and inspiration)
- **RustAdmin**: a desktop RCON tool. Commercial; good inspiration for the player management screens.
- **BattleMetrics**: hosted RCON, ban lists and analytics.
- **txAdmin**: FiveM's official web panel, bundled with FXServer. A ready-made option for the FiveM server.
- **LinuxGSM, AMP, Pterodactyl, PufferPanel**: general game-server panels. They are powerful but harder to use, and this project's selling point is simplicity.

---

## Sources
- [Facepunch Wiki: Creating a server](https://wiki.facepunch.com/rust/Creating-a-server)
- [Valve Developer Wiki: Rust Dedicated Server](https://developer.valvesoftware.com/wiki/Rust_Dedicated_Server)
- [Facepunch Wiki: Server wipe timer](https://wiki.facepunch.com/rust/server-wipe-timer~diff:551838)
- [gorcon/websocket (WebRCON client)](https://github.com/gorcon/websocket)
- [webrconjs (Node WebRCON)](https://npmjs.org/package/webrconjs)
- [uMod forum: Rust RCON protocol](https://umod.org/community/rust/3012-information-on-rust-rcon-protocol)
- [Supercraft: Carbon vs Oxide](https://supercraft.host/wiki/rust/carbon_vs_oxide/)
- [Space-Node: Carbon vs Oxide 2026](https://space-node.net/blog/carbon-vs-oxide-rust-modding-framework-2026)
- [Host Havoc: Install Oxide](https://hosthavoc.com/wiki/game-servers/rust/install-oxide)
- [GameSpot: Rust force wipe schedule](https://www.gamespot.com/articles/rust-force-wipes-schedule-explained/1100-6505244/)
- [low.ms: Rust Wipe Schedule 2026](https://low.ms/blog/rust-wipe-schedule-2026)
- [Host Havoc: Schedule a wipe](https://hosthavoc.com/en-GB/wiki/game-servers/rust/schedule-wipe)
