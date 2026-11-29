#!/usr/bin/env bash
# RustDeck on Ubuntu / Debian: installs what it needs and runs it as a systemd service.
#
#   sudo ./packaging/install-linux.sh            # from a checkout of the repository
#   sudo ./packaging/install-linux.sh --port 8090
#
# Run it again to upgrade. Settings, accounts, server files and backups are kept, and a running
# Rust server keeps running.
set -euo pipefail

PORT=8080
DEST=/opt/rustdeck
SVC_USER=rustdeck
while [[ $# -gt 0 ]]; do
  case "$1" in
    --port) PORT="$2"; shift 2 ;;
    --dir) DEST="$2"; shift 2 ;;
    -h|--help) sed -n '2,8p' "$0"; exit 0 ;;
    *) echo "Unknown option: $1" >&2; exit 1 ;;
  esac
done
if ! [[ "$PORT" =~ ^[0-9]+$ ]] || (( PORT < 1024 || PORT > 65535 )); then
  echo "--port must be 1024-65535" >&2
  exit 1
fi
[[ $EUID -eq 0 ]] || { echo "Please run with sudo." >&2; exit 1; }
command -v apt-get >/dev/null || { echo "This script is for Ubuntu/Debian (apt). On other distributions, see the README." >&2; exit 1; }

SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
[[ -f "$SRC/package.json" && -d "$SRC/backend" ]] || { echo "Run this from a RustDeck checkout (packaging/install-linux.sh)." >&2; exit 1; }

step() { printf '\n==> %s\n' "$*"; }

step "System packages (zip, unzip, 32-bit runtime for SteamCMD, ufw)"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq zip unzip tar curl ca-certificates ufw
# SteamCMD is 32-bit. The package is lib32gcc-s1 on current releases, lib32gcc1 on older ones.
apt-get install -y -qq lib32gcc-s1 2>/dev/null || apt-get install -y -qq lib32gcc1

step "Node.js 22 or newer"
node_ok() {
  command -v node >/dev/null && node -e 'const [a,b]=process.versions.node.split(".").map(Number); process.exit(a>22||(a===22&&b>=5)?0:1)'
}
if ! node_ok; then
  echo "Installing Node.js 22 from NodeSource (the Node.js project's recommended packages)…"
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y -qq nodejs
fi
node_ok || { echo "Node.js 22.5 or newer is needed (found $(node -v 2>/dev/null || echo none))." >&2; exit 1; }
NODE="$(command -v node)"
echo "Using Node.js $(node -v) at $NODE"

step "Service account '$SVC_USER'"
if ! id "$SVC_USER" >/dev/null 2>&1; then
  useradd --system --create-home --home-dir "/home/$SVC_USER" --shell /usr/sbin/nologin "$SVC_USER"
  echo "Created. The Rust server and backups go in /home/$SVC_USER/RustDeck unless you pick another folder in the wizard."
else
  echo "Already exists."
fi

step "Copying RustDeck to $DEST and building it"
mkdir -p "$DEST"
tar -C "$SRC" --exclude=./node_modules --exclude='./*/node_modules' --exclude=./.git --exclude=./release --exclude=./.env -cf - . | tar -C "$DEST" -xf -
cd "$DEST"
npm ci --no-audit --no-fund --loglevel=error
npm run build --silent
[[ -f .env ]] || printf '# RustDeck settings. See .env.example.\nPORT=%s\n' "$PORT" > .env
sed -i "s/^PORT=.*/PORT=$PORT/" .env
# The service account can read the program but not change it.
chown -R root:root "$DEST"
chmod -R go-w "$DEST"

step "Firewall permission"
# RustDeck can add and remove its own ufw rules (Network → Fix ufw), and nothing else as root.
UFW="$(command -v ufw)"
SUDOERS=/etc/sudoers.d/rustdeck
echo "$SVC_USER ALL=(root) NOPASSWD: $UFW" > "$SUDOERS.tmp"
chmod 440 "$SUDOERS.tmp"
visudo -cf "$SUDOERS.tmp" >/dev/null && mv "$SUDOERS.tmp" "$SUDOERS"
echo "$SVC_USER may run $UFW through sudo. RustDeck never turns ufw on by itself."

step "systemd service"
cat > /etc/systemd/system/rustdeck.service <<UNIT
[Unit]
Description=RustDeck (Rust server dashboard)
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=$SVC_USER
WorkingDirectory=$DEST
ExecStart="$NODE" "$DEST/backend/dist/index.js"
Restart=always
RestartSec=10
# Stopping or restarting RustDeck must not stop the Rust server it started. RustDeck re-attaches to it.
KillMode=process
LimitNOFILE=65535

[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload
systemctl enable rustdeck.service >/dev/null
systemctl restart rustdeck.service

for _ in $(seq 1 30); do
  curl -fsS "http://127.0.0.1:$PORT/api/health" >/dev/null 2>&1 && break
  sleep 1
done
if curl -fsS "http://127.0.0.1:$PORT/api/health" >/dev/null 2>&1; then
  step "Done. RustDeck is running and starts at boot."
else
  step "RustDeck didn't answer yet. Check: journalctl -u rustdeck -n 50"
fi
cat <<EOF

The dashboard only listens on this machine (127.0.0.1:$PORT). To open it from your computer,
start an SSH tunnel and browse to http://localhost:$PORT :

    ssh -L $PORT:localhost:$PORT <you>@<this-server>

The setup wizard then walks you through the rest, including the HTTPS remote dashboard
(after that, the tunnel isn't needed).

  Logs:       journalctl -u rustdeck -f      (also ~$SVC_USER/.config/rustdeck/rustdeck.log)
  Restart:    sudo systemctl restart rustdeck   (the Rust server keeps running)
  Upgrade:    git pull, then run this script again
  Uninstall:  sudo $DEST/packaging/uninstall-linux.sh

If you use ufw, allow SSH before turning it on (sudo ufw allow OpenSSH), or you'll lock yourself out.
EOF
