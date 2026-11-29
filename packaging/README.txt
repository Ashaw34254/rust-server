RustDeck: easy setup and dashboard for a Rust dedicated server
======================================================================

INSTALL (Windows Server VPS or Windows 10/11)
1. Copy this zip to the machine (for example over Remote Desktop) and unzip it.
2. Open PowerShell as Administrator in the unzipped folder and run:

     powershell -ExecutionPolicy Bypass -File .\install.ps1

3. Your browser opens http://localhost:8080 and the setup wizard walks you through:
   the drive, the Rust download, server settings, plugins, the firewall,
   remote access (with an owner account) and the first launch.
4. After that, manage the server from your own computer at
   https://YOUR-SERVER-IP:8443 (turn this on in the wizard's "Remote access" step).

RustDeck starts by itself whenever Windows boots. Nothing else needs to be installed:
Node.js is included in the "node" folder.

UPGRADE
Unzip the new version and run install.ps1 again. Settings, accounts, server files and
backups are kept. A running Rust server keeps running during the upgrade.

UNINSTALL
  powershell -ExecutionPolicy Bypass -File "C:\Program Files\RustDeck\uninstall.ps1"
Your Rust server files, saves and backups are not deleted.

WHERE THINGS ARE
  Program:            C:\Program Files\RustDeck
  Settings/accounts:  C:\ProgramData\RustDeck
  RustDeck log:       C:\ProgramData\RustDeck\rustdeck.log
  Server + backups:   the data folder you picked in the wizard (e.g. D:\RustDeck)

TROUBLESHOOTING
- Dashboard doesn't open: look at C:\ProgramData\RustDeck\rustdeck.log, or stop the
  "RustDeck" task in Task Scheduler and run RustDeck.cmd to see errors on screen.
- "Port 8080 is already in use": another program (or a second RustDeck) uses it.
  Re-run install.ps1 with -Port 8090 to use a different port.
- Can't reach https://IP:8443 from home: open TCP 8443 in your VPS provider's
  firewall. RustDeck opens it in Windows Firewall for you (Settings > Firewall).
