# RustDeck

RustDeck is a self-hosted dashboard for installing and managing a Rust dedicated server on Windows. The Windows release bundles Node.js and the RustDeck dashboard; the setup wizard downloads SteamCMD and Rust. This guide covers installation, first-run setup, updates, and development.

[Download RustDeck v1.0.2 for Windows](https://github.com/Ashaw34254/rust-server/releases/download/v1.0.2/RustDeck-1.0.2-win-x64.zip) · [Latest release](https://github.com/Ashaw34254/rust-server/releases/latest) · [Browse all releases](https://github.com/Ashaw34254/rust-server/releases) · [Report an issue](https://github.com/Ashaw34254/rust-server/issues)

## Install RustDeck on Windows

You need a Windows Server VPS or Windows PC, administrator access, and at least 20 GB of free disk space for the server installation. The setup wizard checks available drives and shows the network ports to open.

1. Download the `RustDeck-*-win-x64.zip` asset from the [latest release](https://github.com/Ashaw34254/rust-server/releases/latest).
2. Extract the entire ZIP into a folder on your Windows machine.
3. Open PowerShell as Administrator in the extracted `RustDeck` folder and run:

   ```powershell
   powershell -NoProfile -ExecutionPolicy Bypass -File .\install.ps1
   ```

4. Open the dashboard at `http://localhost:8080` if the installer does not open it.
5. Follow the setup wizard to choose a data drive, install SteamCMD and Rust, configure the server and mods, and create the owner account.
6. To manage RustDeck from another computer, enable remote access in the wizard. Then open `https://<server-ip>:8443` and sign in.

The installer registers RustDeck to start with Windows and restart if it stops. It creates a desktop shortcut. RustDeck runs the local dashboard on port `8080`; remote access uses HTTPS on port `8443` by default. Keep port `8080` closed to external connections. Open the required ports in both Windows Firewall and your VPS provider's firewall.

The remote dashboard uses a self-signed certificate. Your browser will show a certificate warning the first time. Compare the certificate fingerprint with the fingerprint shown in RustDeck before continuing.

### Find your RustDeck files

| Files | Location |
|---|---|
| RustDeck program | `C:\Program Files\RustDeck` |
| Accounts, certificates, integration keys, and logs | `C:\ProgramData\RustDeck` |
| Rust server, saves, and backups | The data folder selected in the setup wizard |

The installer stores the local dashboard port in `C:\Program Files\RustDeck\.env`. To choose another port during installation, run `install.ps1 -Port 8090`.

## Manage your Rust server

RustDeck organizes server controls into dashboard tabs:

- **Overview**: Start, stop, and restart the server; view live status, player counts, charts, and recent activity.
- **Map**: View the current procedural map without joining the game. Add a RustMaps API key under **Security**. RustDeck looks up existing maps and does not request map generation. Custom map URLs cannot use the seed-based preview.
- **Players**: Review player history, kick or ban players, manage roles, and inspect player profiles.
- **Console**: Follow live server logs and chat, and send RCON commands.
- **Security**: Review flagged players, AntiHack events, combat logs, shared ban lists, and integrations.
- **Schedule**: Schedule restarts, updates, backups, wipes, and server announcements.
- **Backups**: Create, restore, and review server backups. Wipes verify their backup and attempt rollback if the wipe fails.
- **Plugins**: Install and manage Oxide or Carbon, and upload or install plugins from uMod.
- **Settings**: Configure the server, team accounts, remote access, network settings, and RustDeck updates.

### Connect optional integrations

The owner configures integrations under **Security**. RustDeck stores keys on the server and only returns masked hints to the dashboard.

- **Steam Web API**: Screen player profiles for public game bans, account age, and Rust hours.
- **RustMaps**: Display an existing map for the server's seed and size. Create or reset a key from the [RustMaps dashboard](https://rustmaps.com/dashboard).
- **Discord alerts**: Send configured server alerts and wipe announcements to Discord webhooks.
- **Discord bot**: Bridge global in-game chat with a Discord channel, post server status, and use `/status`, `/kick`, `/ban`, and `/restart`. Create a bot in the [Discord Developer Portal](https://discord.com/developers/applications), invite it with the `bot` and `applications.commands` scopes, and enable Message Content Intent for chat relay. Set the server, channels, and staff role in **Security**. The configured staff role is required for `/kick`, `/ban`, and `/restart`.

## Update or uninstall RustDeck

RustDeck checks the public GitHub Releases page for updates. To install an update, open **Settings → RustDeck updates**, select **Check now**, then choose the available version. RustDeck verifies the release checksum when GitHub provides one. The dashboard restarts during installation; the Rust server keeps running.

You can also update manually: download and extract the new release ZIP, then run its `install.ps1` as Administrator. The installer keeps your RustDeck settings, accounts, Rust server files, and backups.

To remove the dashboard, run PowerShell as Administrator and execute:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File "C:\Program Files\RustDeck\uninstall.ps1"
```

Uninstalling removes the dashboard program but leaves Rust server files, saves, and backups in place. It also keeps RustDeck settings under `C:\ProgramData\RustDeck` unless you pass `-RemoveSettings`.

## Security and access

RustDeck uses separate roles for dashboard accounts:

| Role | Access |
|---|---|
| **Owner** | All features, including team accounts, remote access, and integration keys |
| **Admin** | Server operations and configuration, without team, remote-access, or integration-key management |
| **Moderator** | Server monitoring and player moderation, without console, settings, or RCON password access |

The dashboard binds port `8080` to the local machine. Remote dashboard access requires HTTPS and sign-in. RustDeck records dashboard changes in an activity log, limits repeated failed sign-ins, and keeps RCON on `127.0.0.1`. Never expose the RCON port or password to the internet.

The RustDeck updater reads public releases without a GitHub token. A read-only token is only needed when you build RustDeck from a private fork.

## Troubleshooting

- **The dashboard does not open:** Check `C:\ProgramData\RustDeck\rustdeck.log`. Confirm that the `RustDeck` scheduled task is running.
- **Remote access fails:** Enable remote access in RustDeck, then check Windows Firewall and the VPS provider firewall for the configured HTTPS port.
- **The browser warns about the certificate:** Verify the fingerprint shown in RustDeck before accepting the warning.
- **The updater cannot find a release:** Confirm the VPS can reach GitHub and select **Check now** under **Settings → RustDeck updates**.
- **The Rust server does not appear online:** Check the server state and recent logs in **Overview** and **Console**.

## Develop RustDeck

You need Node.js and npm to build or run the development version. Clone the repository, install dependencies, and start the dashboard:

```powershell
git clone https://github.com/Ashaw34254/rust-server.git
cd rust-server
npm install
npm run dev
```

The API runs on port `8080`; Vite serves the dashboard on port `5173`. To work on the dashboard without downloading the Rust server, set the fake-server option before starting the development server:

```powershell
$env:RUSTDECK_DEV_FAKE_SERVER = '1'
npm run dev
```

Run the production build with `npm run build`. On Windows, `npm run package` creates a self-contained release ZIP under `release/`. Set `RUSTDECK_HOME` or `RUSTDECK_CONFIG_DIR` to use alternate data and configuration folders during development.

## Project structure

| Path | Purpose |
|---|---|
| `backend/src/` | Rust server operations, API routes, integrations, and authentication |
| `frontend/src/pages/` | Dashboard pages |
| `frontend/src/components/` | Shared dashboard components |
| `packaging/` | Windows installer and uninstaller |
| `scripts/` | Build and release tooling |
