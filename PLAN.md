# RustDeck: Product plan and v2 roadmap

**Product goal:** Help dedicated-server owners install, operate, secure, and recover game servers through one dashboard.

**Current baseline:** Public RustDeck v1.0.2. The release includes the Discord bot and current-map viewer. Windows remains the supported platform.

## RustDeck v2 roadmap

V2 is the transition from a Rust-only dashboard to a multi-game server management product. V2.0 starts the rebrand and game research; the first non-Rust game ships only after its dedicated-server workflow has been evaluated and approved. Rust remains a supported game throughout the transition.

### V2.0 plan: Rebrand and game discovery

1. Choose and approve the new product name, logo, and visual direction before changing public branding.
2. Inventory branding and install surfaces: dashboard, release ZIP, `RustDeck.cmd`, installer and uninstaller, scheduled task, shortcuts, logs, documentation, package metadata, GitHub repository/release URLs, and updater configuration.
3. Design and test an upgrade path from RustDeck v1.0.2. Preserve existing installs, accounts, certificates, integration keys, Rust server files, saves, and backups. Keep machine identities and data paths stable for the first rebrand release; any rename requires an explicit, tested migration with rollback.
4. Build a shortlist of candidate games and evaluate each using the scorecard below. Record evidence and unknowns, then recommend one first game for approval; do not promise support for unevaluated games.
5. Define a shared server lifecycle contract and a Rust adapter boundary. Keep game-specific install, update, process, configuration, console, player, mod, and wipe behavior inside the appropriate adapter.
6. Decide from the selected game's requirements whether v2 should support one instance per installation or multiple game/server instances, and whether Windows remains the only supported host.

**V2.0 is ready when:** the new brand is approved and applied to user-facing surfaces; a clean v1.0.2 upgrade and updater path preserve Rust data and access; the Rust adapter passes regression checks; and the candidate comparison supports an explicit first-game decision.

### Game discovery scorecard

Score each candidate against these requirements before selecting the first additional game:

| Area | Questions to answer |
|---|---|
| Dedicated server | Does the game have an official or supported dedicated-server build? Can it run headlessly? |
| Installation and updates | Can RustDeck install and update it unattended? Are update channels and version checks documented? |
| Operations | Can RustDeck reliably start, stop, monitor, and recover the process? Does it expose a console, status, logs, or control API? |
| Administration | Can RustDeck manage configuration, players, permissions, backups, and game-specific maintenance safely? |
| Extensibility | Does the game support plugins or mods, and can RustDeck install them without violating game or mod policies? |
| Host and resources | Which Windows and Linux versions work? What are the memory, storage, network, and port requirements? |
| Terms and distribution | Do the game's terms permit the planned server management, installation, and update workflows? Are any redistributable files or third-party services involved? |
| Demand and upkeep | Is there clear user demand, stable documentation, and a maintainable way to verify updates and behavior? |

Record evidence, unknowns, implementation cost, and operational risks. Reject candidates that require unsupported automation or unsafe file changes.

### Planned v2 releases

| Release | Focus | Main outcome |
|---|---|---|
| **v2.0** | Rebrand and foundation | Approve the new identity, preserve RustDeck installs, define the game adapter contract, and select the first additional game |
| **v2.1** | First additional game | Ship one approved game adapter with tested install, update, lifecycle, configuration, and recovery workflows |
| **v2.2** | Multi-game operations | Improve shared workflows across Rust and the first additional game; consider another game only after v2.1 proves stable |
| **v2.3** | Reliability and expansion | Add cross-game backup, diagnosis, and test-server capabilities where the adapters can support them safely |

These are sequencing targets, not date estimates. Validate Rust with RustDedicated and validate each added game against its own dedicated-server build.

### V2 release gates

- Preserve Rust support and existing v1.0.2 installs through the rebrand and every upgrade.
- Test install, upgrade, updater, and uninstall behavior from the RustDeck identity; retain data and service access, and make any identity migration explicit and reversible.
- Test install, update, start, stop, crash recovery, configuration, logging, backups, and permissions for each supported game.
- Show only capabilities implemented and tested by that game's adapter. Label unsupported or unknown behavior clearly.
- Back up and audit destructive operations. Keep secrets server-side and exclude credentials and machine paths from exports.
- Pass typecheck, production build, focused failure/recovery tests, and a documented smoke test for every supported game before release.
- Build the public Windows release, verify its asset, and test the updater from the previous public version.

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

## 2. Original dashboard concept

This sketch records the early product direction. For the shipped dashboard pages, use the [README](README.md).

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

## 3. Current architecture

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
 │  • schedule runner       ├───────►│  steamcmd.exe          │
 │  • SQLite history        │        └────────────────────────┘
 └──────────────────────────┘
```

**Current implementation**
- **Backend:** Node.js and TypeScript with Fastify, WebSockets, WebRCON, `node:sqlite`, and Zod validation.
- **Frontend:** React, TypeScript, Vite, and Tailwind CSS. The production build is served by the backend.
- **Windows release:** A ZIP bundles Node.js, the backend, and the dashboard. `install.ps1` registers RustDeck as a Windows scheduled task.
- **Data isolation:** Program files, machine-wide configuration, and Rust server data live in separate locations.

**Installed folder layout**
```
C:\Program Files\RustDeck\
  node\node.exe
  backend\dist\
  frontend\dist\

C:\ProgramData\RustDeck\
  accounts, certificates, integration keys, logs

<data folder selected in setup>\
  steamcmd\
  server\
  backups\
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

## 5. Original v1 build phases

> **Shipped baseline: RustDeck v1.0.2 (6 Dec 2026).** The original phases 0–7 and 6.5 shipped in v1.0.0. Version 1.0.1 added verified backups and rollback after failed wipes. Version 1.0.2 added the Discord bot and current-map viewer.
>
> Fake-server checks cover repeatable workflows, but Rust-specific behavior still needs validation against a real RustDedicated server:
> - AntiHack log parsing, `server.bansServerEndpoint`, and `combatlog` output
> - Force-wipe update detection and Oxide/Carbon loading after updates
> - Discord chat, role checks, and status messages with a configured bot and guild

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

## 5c. Remaining backlog and v2 status

✅ marks a feature shipped in a public release. Unmarked items remain planned or need real-server validation.

**Tier 1: reliability and validation**

| # | Item | Notes |
|---|---|---|
| 1 | **Verify on real RustDedicated** | Validate AntiHack lines, `server.bansServerEndpoint`, `combatlog`, force-wipe build detection, and Oxide/Carbon loading. Fix mismatches found between the fake server and Rust. |
| 2 | ✅ **History that survives restarts** | SQLite through Node's built-in `node:sqlite` (no extra native dependency). Server metrics kept 30 days (30-second samples, thinned to 5-minute averages after 24 hours), operation/task history, player sessions. Charts get 24h / 7d / 30d ranges. |
| 3 | ✅ **Self-update** | Checks public GitHub Releases and installs the Windows ZIP through the existing installer path. |

**Tier 2: integrations and resilience**

| # | Item | Notes |
|---|---|---|
| 4 | ✅ **Two-way Discord bot** | Shipped in v1.0.2: global chat bridge, staff slash commands (`/status`, `/kick`, `/ban`, `/restart`), and a live status message. Live verification still needs a configured bot and guild. |
| 5 | ✅ **Wipe announcements** | Post to Discord and in-game at 24h / 1h / when the wipe is live, with the new map. |
| 6 | **Map viewer and wipe preview** | Current-map viewing shipped in v1.0.2. Add a pre-confirmation wipe preview with seed, size, and a clear unavailable state. Configure a RustMaps API key under Security. |
| 7 | **Off-site backups** | Upload encrypted backups to an S3-compatible destination after each backup, with independent retention and restore verification. |
| 8 | ✅ **Performance alerts** | Discord alerts for low FPS, high RAM, a fast-growing entity count or low disk space, each with a suggested fix. |

**Tier 3: admin quality of life**

| # | Item | Notes |
|---|---|---|
| 9 | ✅ **Oxide/Carbon permissions editor** | Groups, users and permissions in a UI. |
| 10 | **F7 reports inbox** | If Rust exposes reports to the server (to verify), linked to flagged players. |
| 11 | ✅ **Player profile page** | Sessions, aliases, Steam info, combat log, chat history, notes, warnings, bans. |
| 12 | ✅ **Advanced config editor** | Full `server.cfg` and convars with search, plus custom maps (`levelurl`). |
| 13 | **Chat moderation** | Word filter, auto-mute, searchable chat logs. |

**Tier 4: platform expansion**

| # | Item | Notes |
|---|---|---|
| 14 | **Let's Encrypt with your domain** | No browser warning, easier for moderators. |
| 15 | **Several servers in one product** | Decide single-instance versus multi-instance support during v2.0 architecture work; then scope isolation, server switching, and shared administration. |
| 16 | **Linux support** | Evaluate against the selected games' dedicated-server support and operating requirements before committing to a Linux release. |
| 17 | **Server listing sites** | rust-servers.net vote rewards, BattleMetrics links. |

**Tier 5: deeper Rust server operations**

| # | Item | Notes |
|---|---|---|
| 18 | **Wipe preview and safety** | Pre-wipe backup verification and failure rollback shipped in v1.0.1. Add a map and settings preview, preflight checks, and clear confirmation before destructive changes. |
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
| 31 | ✅ **Wipe rollback** | Shipped in v1.0.1: verify backups, restore transactionally, and attempt recovery when wipe processing fails. Keep real-server recovery testing in the release gate. |

### Rust feature backlog and delivery notes

These tracks preserve the Rust-specific and cross-game work identified before the v2 direction changed. They are not the v2 release sequence; reprioritize them after game discovery and implement shared behavior through adapters where possible. The current-map viewer is shipped; the remaining #6 work is the wipe preview.

Before releasing features that rely on Rust logs, RCON output, wipe behavior, or updates, complete **Tier 1 #1: Verify on real RustDedicated**. Use the fake server for repeatable development tests, then verify Rust-specific behavior against a real server.

#### Phase A: Safe, reviewable wipes

**Rust work:** #18 Wipe preview and safety, #26 Wipe-to-wipe comparison, the remaining #6 wipe-preview work, and real-server validation of the #31 rollback flow.

1. Define a wipe preview from the proposed seed, map size, map URL (if used), and map/blueprint reset choices. Show the map image when the preview provider supports it; clearly show when a preview is unavailable.
2. Add a preflight that checks the server is stopped or can be stopped cleanly, disk space is available, and a backup can be created before any save files are changed.
3. Record the pre-wipe settings, plugin selection/configuration, wipe choices, backup reference and operation result so the next wipe can be compared.
4. Require an explicit confirmation of destructive actions. Keep progress and errors visible in the dashboard and operation history.
5. Exercise the existing rollback using the recorded backup and settings. Verify restored files before starting the server; never report success if restoration is incomplete.

**Done when:** a wipe can be previewed without changing files; a failed preflight leaves the live save untouched; a completed wipe is recorded; and a restore test returns the server to its pre-wipe state. Test map preview success, unavailable provider, backup failure, interrupted wipe and interrupted restore.

#### Phase B: Safer configuration and plugins

**Rust-first work:** #30 Server config validator, #19 Plugin health checks, #27 Plugin compatibility view, and #20 Server presets. Keep validation and preset formats game-aware so later adapters can reuse them without imposing Rust settings on other games.

1. Build validation around settings RustDeck already understands. Separate blocking errors from warnings, explain each finding, and allow advanced users to review rather than silently rewriting unknown settings.
2. Report plugin load failures from logs and the current installed plugin list. Back up plugin files/configs before update or preset application.
3. Show Rust, Oxide/Carbon and plugin version information with its evidence and freshness. Mark compatibility as unknown unless it has been verified; do not imply that version matching guarantees compatibility.
4. Define presets as an exportable set of server settings and plugin configuration. Exclude credentials and machine-specific paths. Show a diff and validate the preset before applying it.

**Done when:** validation does not alter settings on its own; plugin errors link to useful log details; unknown compatibility is explicit; and applying or reverting a preset is backed up, previewed and audited.

#### Phase C: Off-site backups and operational diagnosis

**Potential shared work:** #7 Off-site backups and #23 Performance diagnosis. #28 remains Rust-specific unless the selected game's network model supports a common check.

1. Define provider credentials, encryption, key recovery, retention, and estimated storage/transfer costs before adding an S3-compatible destination.
2. Upload only completed, locally verified archives. Verify the remote checksum before applying retention cleanup, and retry failed transfers without creating duplicate backups.
3. Restore a remote archive into a staging location and verify it before replacing server data. Preserve rollback behavior if restore fails.
4. Reuse existing metrics, logs, and network checks. Correlate symptoms over time and show the observations behind each performance diagnosis.
5. Check local configuration, listeners, Windows Firewall rules, and port assignments for Rust game, query, RCON, and Rust+ traffic.
6. Distinguish local checks from external reachability checks that require a probe outside the server or the VPS provider's firewall. Keep recommendations advisory.

**Done when:** remote backups can be uploaded, verified, retained, and restored without exposing credentials or risking the live save; each diagnosis cites its evidence; missing data is reported as unknown; and tests cover healthy, misconfigured, interrupted, and inconclusive cases.

#### Phase D: Player, staff and community tools

**Potential shared work:** #21 Player insights, #22 Moderation workflow, #29 Player onboarding page, and #25 Scheduled in-game events. Define shared concepts first, then expose only the actions each game supports.

1. Use existing player sessions and profiles for returning-player and population trends. Define retention periods and avoid presenting incomplete history as exact.
2. Add staff notes, warnings and evidence references to player profiles with role checks and an audit trail. Keep staff-only material out of public/player-facing views.
3. Provide a shareable onboarding page containing configured server rules, wipe details and connection instructions; do not expose admin settings or credentials.
4. Schedule announcements first. Add event actions only for integrations/plugins RustDeck can verify, with preview, permission checks, cancellation and execution history.

**Done when:** each role can only view or change permitted information; player-facing content contains no private staff data; and scheduled actions can be reviewed, cancelled and audited.

#### Phase E: Isolated test server

**Cross-game work:** #24 Test server mode. Validate instance isolation and lifecycle behavior separately for every supported game.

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
