#!/usr/bin/env bash
# Removes the RustDeck service and program. The Rust server, saves, backups, accounts and
# settings (/home/rustdeck) are left in place. A running Rust server is stopped.
set -euo pipefail
[[ $EUID -eq 0 ]] || { echo "Please run with sudo." >&2; exit 1; }
DEST=/opt/rustdeck

if systemctl list-unit-files rustdeck.service >/dev/null 2>&1; then
  systemctl disable --now rustdeck.service 2>/dev/null || true
fi
# KillMode=process leaves the game server running when RustDeck stops; stop it now too.
pkill -u rustdeck -f RustDedicated 2>/dev/null || true
rm -f /etc/systemd/system/rustdeck.service /etc/sudoers.d/rustdeck
systemctl daemon-reload
rm -rf "$DEST"
echo "RustDeck is uninstalled. Your server files, backups and settings are still in /home/rustdeck."
echo "To delete those too: sudo userdel -r rustdeck"
