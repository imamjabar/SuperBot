#!/usr/bin/env bash
set -euo pipefail

DELETE_DATA=0
DRY_RUN=0
SUPERBOT_DIR="${SUPERBOT_DIR:-$HOME/SuperBot}"

usage() {
  cat <<'EOF'
Usage: uninstall.sh [OPTIONS]

Stop SuperBot, remove its auto-update timer and Tailscale Serve config.
Keeps your data (bots, chats, credentials) unless --delete-data is passed.

Options:
  --delete-data   Also delete the Docker data volume and .env (requires confirmation)
  --dry-run       Print commands without making any changes
  -h, --help      Show this help message
EOF
}

while [ $# -gt 0 ]; do
  case "$1" in
    --delete-data) DELETE_DATA=1 ;;
    --dry-run) DRY_RUN=1 ;;
    -h|--help) usage; exit 0 ;;
    *) printf 'Unknown option: %s\n\n' "$1" >&2; usage >&2; exit 1 ;;
  esac
  shift
done

step() { printf '%s\n' "$1"; }
ok() { printf '✓ %s\n' "$1"; }

run() {
  if [ "$DRY_RUN" = 1 ]; then
    printf '[dry-run] %s\n' "$*"
    return 0
  fi
  "$@"
}

SUDO=""
if [ "$(id -u)" -ne 0 ]; then
  if command -v sudo >/dev/null 2>&1; then
    SUDO="sudo"
  fi
fi

run_sudo() {
  if [ -n "$SUDO" ]; then
    run "$SUDO" "$@"
  else
    run "$@"
  fi
}

if [ "$DELETE_DATA" = 1 ] && [ "$DRY_RUN" = 0 ]; then
  printf "This will permanently delete all SuperBot data (bots, chats, credentials).\n"
  printf "Type 'delete' to confirm: "
  IFS= read -r confirm || confirm=""
  if [ "$confirm" != "delete" ]; then
    printf "Aborted; no changes made.\n" >&2
    exit 1
  fi
fi

step "Removing auto-update timer…"
if command -v systemctl >/dev/null 2>&1 || [ "$DRY_RUN" = 1 ]; then
  run_sudo systemctl disable --now superbot-update.timer 2>/dev/null || true
  run_sudo rm -f /etc/systemd/system/superbot-update.timer /etc/systemd/system/superbot-update.service
  run_sudo systemctl daemon-reload
fi
ok "Auto-update timer removed"

step "Removing Tailscale Serve config…"
if command -v tailscale >/dev/null 2>&1; then
  run_sudo tailscale serve --https=443 off 2>/dev/null || true
fi
ok "Tailscale Serve config removed"

step "Stopping SuperBot…"
if command -v docker >/dev/null 2>&1 && [ -f "$SUPERBOT_DIR/compose.yaml" ]; then
  COMPOSE_ARGS=(-p superbot -f "$SUPERBOT_DIR/compose.yaml")
  if [ -f "$SUPERBOT_DIR/compose.override.yaml" ]; then
    COMPOSE_ARGS+=(-f "$SUPERBOT_DIR/compose.override.yaml")
  fi
  if [ "$DELETE_DATA" = 1 ]; then
    run_sudo docker compose "${COMPOSE_ARGS[@]}" down -v
    run rm -f "$SUPERBOT_DIR/.env"
    ok "SuperBot stopped and data deleted"
  else
    run_sudo docker compose "${COMPOSE_ARGS[@]}" down
    ok "SuperBot stopped (data preserved in Docker volume superbot_data)"
  fi
else
  ok "SuperBot stack not found; nothing to stop"
fi
