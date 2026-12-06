# RustDeck: Plan for an Easy Rust Server Setup and Dashboard Tool

**Goal:** One app that takes someone with no server experience from nothing to a running, manageable Rust server, all done through a web dashboard with no command line.

**Target:** Windows 10/11 first (your machine). Linux support later.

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

**Tier 1: harden v1.0**

| # | Item | Notes |
|---|---|---|
| 1 | **Verify on real RustDedicated** | AntiHack lines, `server.bansServerEndpoint`, `combatlog`, force-wipe build detection, Oxide/Carbon loading. Fix the code wherever the fake server got something wrong. Needs the VPS. |
| 2 | ✅ **History that survives restarts** | SQLite through Node's built-in `node:sqlite` (no extra native dependency). Server metrics kept 30 days (30-second samples, thinned to 5-minute averages after 24 hours), operation/task history, player sessions. Charts get 24h / 7d / 30d ranges. |
| 3 | ✅ **Self-update** | "RustDeck x.y is available → Update", reusing the installer's upgrade path. Needs a place to publish releases (e.g. GitHub Releases). |

**Tier 2: bigger wins**

| # | Item | Notes |
|---|---|---|
| 4 | **Two-way Discord bot** | In-game ↔ Discord chat bridge, staff slash commands (`/status`, `/kick`, `/ban`, `/restart`), and a live status message (players, next wipe, connect command). Needs a bot token. |
| 5 | ✅ **Wipe announcements** | Post to Discord and in-game at 24h / 1h / when the wipe is live, with the new map. |
| 6 | **Map viewer** | Current map and a preview of the new map in the wipe flow before confirmation, including its seed and size, through the RustMaps API (needs a free key). |
| 7 | **Off-site backups** | Upload to Cloudflare R2, S3 or Backblaze B2 (any S3-compatible service) after each backup, with its own retention. |
| 8 | ✅ **Performance alerts** | Discord alerts for low FPS, high RAM, a fast-growing entity count or low disk space, each with a suggested fix. |

**Tier 3: admin quality of life**

| # | Item | Notes |
|---|---|---|
| 9 | ✅ **Oxide/Carbon permissions editor** | Groups, users and permissions in a UI. |
| 10 | **F7 reports inbox** | If Rust exposes reports to the server (to verify), linked to flagged players. |
| 11 | ✅ **Player profile page** | Sessions, aliases, Steam info, combat log, chat history, notes, warnings, bans. |
| 12 | ✅ **Advanced config editor** | Full `server.cfg` and convars with search, plus custom maps (`levelurl`). |
| 13 | **Chat moderation** | Word filter, auto-mute, searchable chat logs. |

**Tier 4: reach**

| # | Item | Notes |
|---|---|---|
| 14 | **Let's Encrypt with your domain** | No browser warning, easier for moderators. |
| 15 | **Several servers in one RustDeck** | Server switcher, shared bans and admins. |
| 16 | **Linux support** | Ubuntu with systemd and ufw. |
| 17 | **Server listing sites** | rust-servers.net vote rewards, BattleMetrics links. |

**Tier 5: deeper Rust server operations**

| # | Item | Notes |
|---|---|---|
| 18 | **Wipe preview and safety** | Show the new map, seed, map size and wipe options before confirmation; make a pre-wipe backup and verify the server is ready before restarting. |
| 19 | **Plugin health checks** | Surface plugin load failures and compatibility issues, and back up plugin configs before updates. |
| 20 | **Server presets** | Save and switch between setups such as vanilla, PvE, solo/duo/trio and high-gather, including settings and plugin configs. |
| 21 | **Player insights** | Show returning players, playtime trends and population changes across wipes. |
| 22 | **Moderation workflow** | Shared staff notes, warnings and evidence links, with a clear history of actions for each player. |
| 23 | **Performance diagnosis** | Correlate FPS, memory, entity counts and log errors to suggest likely causes of slowdowns. |
| 24 | **Test server mode** | Clone live settings and plugins to a separate test server to check updates before applying them to the main server. |
| 25 | **Scheduled in-game events** | Coordinate announcements and supported plugin events, such as community nights or wipe-day events. |
| 26 | **Wipe-to-wipe comparison** | Show changes in seed, map size, rates, plugins and server rules between wipes. |
| 27 | **Plugin compatibility view** | Show tested Rust, Oxide/Carbon and plugin versions together, with warnings before updates. |
| 28 | **Rust connection troubleshooter** | Check game, query, RCON and Rust+ ports, then explain likely causes when players cannot connect. |
| 29 | **Player onboarding page** | Provide server rules, wipe details and connection instructions for players before they join. |
| 30 | **Server config validator** | Flag conflicting or suspicious settings and explain their gameplay impact before saving. |
| 31 | **Wipe rollback** | Restore the previous save and settings if a wipe or update goes wrong. |

### Delivery order for Tier 5

Implement these features as small releases in dependency order. The feature numbers below refer to the Tier 5 table above; **#6 Map viewer** is included where it supports wipe preview.

Before releasing features that rely on Rust logs, RCON output or update behavior, complete **Tier 1 #1: Verify on real RustDedicated**. Use the fake server for repeatable development tests, then verify Rust-specific behavior against a real server.

#### Phase A: Safe, reviewable wipes

**Includes:** #18 Wipe preview and safety, #26 Wipe-to-wipe comparison, #31 Wipe rollback, and #6 Map viewer.

1. Define a wipe preview from the proposed seed, map size, map URL (if used), and map/blueprint reset choices. Show the map image when the preview provider supports it; clearly show when a preview is unavailable.
2. Add a preflight that checks the server is stopped or can be stopped cleanly, disk space is available, and a backup can be created before any save files are changed.
3. Record the pre-wipe settings, plugin selection/configuration, wipe choices, backup reference and operation result so the next wipe can be compared.
4. Require an explicit confirmation of destructive actions. Keep progress and errors visible in the dashboard and operation history.
5. Add rollback using the recorded backup and settings. Verify restored files before starting the server; never report success if restoration is incomplete.

**Done when:** a wipe can be previewed without changing files; a failed preflight leaves the live save untouched; a completed wipe is recorded; and a restore test returns the server to its pre-wipe state. Test map preview success, unavailable provider, backup failure, interrupted wipe and interrupted restore.

#### Phase B: Safer configuration and plugins

**Includes:** #30 Server config validator, #19 Plugin health checks, #27 Plugin compatibility view, and #20 Server presets.

1. Build validation around settings RustDeck already understands. Separate blocking errors from warnings, explain each finding, and allow advanced users to review rather than silently rewriting unknown settings.
2. Report plugin load failures from logs and the current installed plugin list. Back up plugin files/configs before update or preset application.
3. Show Rust, Oxide/Carbon and plugin version information with its evidence and freshness. Mark compatibility as unknown unless it has been verified; do not imply that version matching guarantees compatibility.
4. Define presets as an exportable set of server settings and plugin configuration. Exclude credentials and machine-specific paths. Show a diff and validate the preset before applying it.

**Done when:** validation does not alter settings on its own; plugin errors link to useful log details; unknown compatibility is explicit; and applying or reverting a preset is backed up, previewed and audited.

#### Phase C: Diagnose server health and connectivity

**Includes:** #23 Performance diagnosis and #28 Rust connection troubleshooter.

1. Reuse existing metrics, logs and network checks. Correlate symptoms over time and show the observations behind each suggested cause.
2. Check local configuration, listeners, Windows Firewall rules and port assignments for Rust game, query, RCON and Rust+ traffic.
3. Clearly distinguish checks RustDeck can perform locally from external reachability checks that require a probe outside the server or the VPS provider's firewall.
4. Keep recommendations advisory: do not automatically change firewall rules or server settings.

**Done when:** each diagnosis cites the measurements/checks that triggered it, missing data is reported as unknown, and tests cover healthy, misconfigured and inconclusive cases.

#### Phase D: Player, staff and community tools

**Includes:** #21 Player insights, #22 Moderation workflow, #29 Player onboarding page, and #25 Scheduled in-game events.

1. Use existing player sessions and profiles for returning-player and population trends. Define retention periods and avoid presenting incomplete history as exact.
2. Add staff notes, warnings and evidence references to player profiles with role checks and an audit trail. Keep staff-only material out of public/player-facing views.
3. Provide a shareable onboarding page containing configured server rules, wipe details and connection instructions; do not expose admin settings or credentials.
4. Schedule announcements first. Add event actions only for integrations/plugins RustDeck can verify, with preview, permission checks, cancellation and execution history.

**Done when:** each role can only view or change permitted information; player-facing content contains no private staff data; and scheduled actions can be reviewed, cancelled and audited.

#### Phase E: Isolated test server

**Includes:** #24 Test server mode.

1. Reuse the backup/restore and preset formats from Phases A and B to prepare a separate test identity.
2. Require distinct ports, identity, save directory and process tracking so the test instance cannot overwrite or accidentally control the live server.
3. Provide explicit resource checks before cloning; show what is copied and what is intentionally excluded.
4. Test Rust updates and plugin changes on the isolated instance, then present results for an operator to review. Never promote changes to production automatically.

**Done when:** live and test instances can run without sharing mutable save/config files or conflicting ports; a test failure cannot affect the live server; and cleanup only removes the specifically selected test instance.

#### Release gates for every phase

- Add focused backend and frontend tests for success, failure and restart/recovery behavior; run the existing typecheck and build.
- Verify role permissions, audit events and secret handling for every new action.
- Exercise workflows with the fake server, then perform a documented smoke test against RustDedicated before marking Rust-specific behavior complete.
- Update the Dashboard tabs in `README.md` only when a feature is shipped; keep this section as planned work until then.

---

## 6. Risks and how to handle them

| Risk | Plan |
|---|---|
| Not enough RAM on the PC | The system check warns before installing. Suggest smaller map sizes. |
| Port forwarding is confusing | A guide for each router brand, a reachability test, and a tip to try UPnP |
| A Rust update breaks Oxide or Carbon plugins | Back up before every update. Show plugin load errors from the console on the Plugins page. |
| The forced wipe time shifts | Watch for the new build instead of relying on a fixed time |
| RCON exposed to the internet | Bind it locally, use a strong generated password, warn if it is made public |

---

## 7. Existing tools (for reference and inspiration)
- **RustAdmin**: a desktop RCON tool. Commercial; good inspiration for the player management screens.
- **BattleMetrics**: hosted RCON, ban lists and analytics.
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
