#!/usr/bin/env bash
set -euo pipefail

DRY_RUN=0
USE_TAILSCALE=1
SUPERBOT_DIR="${SUPERBOT_DIR:-$HOME/SuperBot}"
SUPERBOT_REPO="${SUPERBOT_REPO:-https://github.com/imamjabar/SuperBot.git}"
OMB_HTTP_PORT="${OMB_HTTP_PORT:-8080}"
OS_RELEASE_FILE="${SUPERBOT_OS_RELEASE:-/etc/os-release}"

usage() {
  cat <<'EOF'
Usage: install.sh [OPTIONS]

Install or update SuperBot on an Ubuntu 22.04/24.04 or Debian 12 VPS.

Options:
  --dry-run        Print commands without making any changes
  --no-tailscale   Skip Tailscale; keep SuperBot on 127.0.0.1 (use an SSH tunnel)
  -h, --help       Show this help message

Environment:
  SUPERBOT_DIR     Install directory (default: ~/SuperBot)
  SUPERBOT_REPO    Git repository URL (default: https://github.com/imamjabar/SuperBot.git)
  OMB_HTTP_PORT    Local HTTP port for Caddy (default: 8080)
  TS_AUTHKEY       Optional Tailscale auth key for non-interactive login
EOF
}

while [ $# -gt 0 ]; do
  case "$1" in
    --dry-run) DRY_RUN=1 ;;
    --no-tailscale) USE_TAILSCALE=0 ;;
    -h|--help) usage; exit 0 ;;
    *) printf 'Unknown option: %s\n\n' "$1" >&2; usage >&2; exit 1 ;;
  esac
  shift
done

step() { printf '%s\n' "$1"; }
ok() { printf '✓ %s\n' "$1"; }
warn() { printf '! %s\n' "$1" >&2; }
die() { printf 'Error: %s\n' "$1" >&2; exit 1; }

run() {
  if [ "$DRY_RUN" = 1 ]; then
    printf '[dry-run] %s\n' "$*"
    return 0
  fi
  "$@"
}

SUDO=""
if [ "$(id -u)" -ne 0 ]; then
  command -v sudo >/dev/null 2>&1 || die "sudo is required when not running as root."
  SUDO="sudo"
  INSTALL_USER="${USER:-$(id -un)}"
else
  INSTALL_USER="${SUDO_USER:-root}"
fi

run_sudo() {
  if [ -n "$SUDO" ]; then
    run "$SUDO" "$@"
  else
    run "$@"
  fi
}

# New docker group membership does not take effect in the current shell session.
run_docker() {
  run_sudo docker "$@"
}

read_os_field() {
  awk -F= -v key="$1" '$1 == key { val=$2; gsub(/^["'\'']|["'\'']$/, "", val); print val; exit }' "$OS_RELEASE_FILE"
}

check_system() {
  step "Checking system requirements…"

  [ -r "$OS_RELEASE_FILE" ] || die "Cannot read $OS_RELEASE_FILE. Supported OS: Ubuntu 22.04, Ubuntu 24.04, Debian 12."
  OS_ID="$(read_os_field ID)"
  OS_VERSION_ID="$(read_os_field VERSION_ID)"
  OS_CODENAME="$(read_os_field VERSION_CODENAME)"

  case "${OS_ID}:${OS_VERSION_ID}" in
    ubuntu:22.04|ubuntu:24.04|debian:12) ;;
    *) die "Unsupported OS: ${OS_ID:-unknown} ${OS_VERSION_ID:-unknown}. Supported: Ubuntu 22.04, Ubuntu 24.04, Debian 12." ;;
  esac

  ARCH="$(uname -m)"
  case "$ARCH" in
    x86_64|aarch64|arm64) ;;
    *) die "Unsupported architecture: $ARCH. Supported: x86_64, arm64." ;;
  esac

  RAM_MB=""
  if command -v free >/dev/null 2>&1; then
    RAM_MB="$(free -m | awk '/^Mem:/ {print $2}')"
  elif [ -r /proc/meminfo ]; then
    RAM_MB="$(awk '/^MemTotal:/ {printf "%d", $2 / 1024}' /proc/meminfo)"
  fi
  [ -n "$RAM_MB" ] || die "Could not determine system RAM."
  # A 2 GB VPS reports ~1900-2000 MiB after kernel reservation; 4 GB reports ~3800-4000 MiB.
  if [ "$RAM_MB" -lt 1800 ]; then
    die "At least 2 GB of RAM is required (detected ${RAM_MB} MB)."
  fi
  if [ "$RAM_MB" -lt 3800 ]; then
    warn "Detected ${RAM_MB} MB RAM; 4 GB or more is recommended."
  fi

  DISK_CHECK_DIR="$SUPERBOT_DIR"
  while [ ! -d "$DISK_CHECK_DIR" ] && [ "$DISK_CHECK_DIR" != "/" ]; do
    DISK_CHECK_DIR="$(dirname "$DISK_CHECK_DIR")"
  done
  FREE_DISK_MB="$(df -Pm "$DISK_CHECK_DIR" | awk 'NR==2 {print $4}')"
  [ -n "$FREE_DISK_MB" ] || die "Could not determine free disk space on $DISK_CHECK_DIR."
  if [ "$FREE_DISK_MB" -lt 10240 ]; then
    die "At least 10 GB of free disk space is required on $DISK_CHECK_DIR (detected ${FREE_DISK_MB} MB)."
  fi

  ok "System ready (${OS_ID} ${OS_VERSION_ID}, ${ARCH}, ${RAM_MB} MB RAM, ${FREE_DISK_MB} MB free)"
}

install_docker() {
  step "Installing Docker…"

  if command -v docker >/dev/null 2>&1 && ( [ "$DRY_RUN" = 1 ] || ${SUDO:+$SUDO }docker compose version >/dev/null 2>&1 ); then
    if ! command -v git >/dev/null 2>&1 || ! command -v curl >/dev/null 2>&1 || ! command -v openssl >/dev/null 2>&1; then
      run_sudo apt-get update -qq
      run_sudo apt-get install -y -qq ca-certificates curl git openssl
    fi
  else
    run_sudo apt-get update -qq
    run_sudo apt-get install -y -qq ca-certificates curl gnupg git openssl
    run_sudo install -m 0755 -d /etc/apt/keyrings
    if [ "$DRY_RUN" = 1 ]; then
      printf '[dry-run] curl -fsSL https://download.docker.com/linux/%s/gpg | %sgpg --dearmor --yes -o /etc/apt/keyrings/docker.gpg\n' "$OS_ID" "${SUDO:+$SUDO }"
    else
      curl -fsSL "https://download.docker.com/linux/${OS_ID}/gpg" | ${SUDO:+$SUDO }gpg --dearmor --yes -o /etc/apt/keyrings/docker.gpg
    fi
    run_sudo chmod a+r /etc/apt/keyrings/docker.gpg

    DPKG_ARCH="$(dpkg --print-architecture 2>/dev/null || true)"
    if [ -z "$DPKG_ARCH" ]; then
      case "$ARCH" in
        x86_64) DPKG_ARCH="amd64" ;;
        *) DPKG_ARCH="arm64" ;;
      esac
    fi
    DOCKER_REPO_LINE="deb [arch=${DPKG_ARCH} signed-by=/etc/apt/keyrings/docker.gpg] https://download.docker.com/linux/${OS_ID} ${OS_CODENAME} stable"
    if [ "$DRY_RUN" = 1 ]; then
      printf '[dry-run] write /etc/apt/sources.list.d/docker.list: %s\n' "$DOCKER_REPO_LINE"
    else
      printf '%s\n' "$DOCKER_REPO_LINE" | ${SUDO:+$SUDO }tee /etc/apt/sources.list.d/docker.list >/dev/null
    fi

    run_sudo apt-get update -qq
    run_sudo apt-get install -y -qq docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
    if command -v systemctl >/dev/null 2>&1 || [ "$DRY_RUN" = 1 ]; then
      run_sudo systemctl enable --now docker
    fi
  fi

  if [ "$INSTALL_USER" != "root" ]; then
    if ! id -nG "$INSTALL_USER" 2>/dev/null | tr ' ' '\n' | grep -qx docker; then
      run_sudo usermod -aG docker "$INSTALL_USER"
    fi
  fi

  ok "Docker ready"
}

install_tailscale() {
  [ "$USE_TAILSCALE" = 1 ] || return 0
  step "Installing Tailscale…"

  if ! command -v tailscale >/dev/null 2>&1; then
    if [ "$DRY_RUN" = 1 ]; then
      printf '[dry-run] curl -fsSL https://tailscale.com/install.sh | %ssh\n' "${SUDO:+$SUDO }"
    else
      curl -fsSL https://tailscale.com/install.sh | ${SUDO:+$SUDO }sh
    fi
    if command -v systemctl >/dev/null 2>&1 || [ "$DRY_RUN" = 1 ]; then
      run_sudo systemctl enable --now tailscaled
    fi
  fi

  TS_LOGGED_IN=0
  if command -v tailscale >/dev/null 2>&1 && tailscale ip -4 >/dev/null 2>&1; then
    TS_LOGGED_IN=1
  fi

  if [ "$TS_LOGGED_IN" = 0 ]; then
    if [ -n "${TS_AUTHKEY:-}" ]; then
      if [ "$DRY_RUN" = 1 ]; then
        printf '[dry-run] %stailscale up --authkey=<redacted>\n' "${SUDO:+$SUDO }"
      else
        ${SUDO:+$SUDO }tailscale up --authkey="$TS_AUTHKEY"
      fi
    else
      run_sudo tailscale up
    fi
  fi

  TS_HOSTNAME=""
  if command -v tailscale >/dev/null 2>&1; then
    TS_HOSTNAME="$(tailscale status --json 2>/dev/null | sed -n 's/.*"DNSName"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' | head -n 1 | sed 's/\.$//')"
  fi
  if [ -z "$TS_HOSTNAME" ]; then
    if [ "$DRY_RUN" = 1 ]; then
      TS_HOSTNAME="<machine>.<tailnet>.ts.net"
    else
      die "Could not determine Tailscale MagicDNS hostname. Enable MagicDNS in your Tailscale admin console and re-run."
    fi
  fi

  ok "Tailscale ready (${TS_HOSTNAME})"
}

fetch_repo() {
  step "Fetching SuperBot…"

  if [ -d "$SUPERBOT_DIR/.git" ]; then
    run git -C "$SUPERBOT_DIR" pull --ff-only origin main
  else
    run git clone --depth 1 "$SUPERBOT_REPO" "$SUPERBOT_DIR"
  fi

  ok "SuperBot repository ready"
}

# Mirrors deploy/superbot-web-pull.sh so the container runs this repo's CI-built web and server bundles.
sync_dist_branch() {
  local dir="$1" branch="$2"
  if [ "$DRY_RUN" = 1 ]; then
    printf '[dry-run] sync %s branch from %s into %s\n' "$branch" "$SUPERBOT_REPO" "$dir"
    return 0
  fi
  if [ ! -d "$dir/.git" ]; then
    mkdir -p "$dir"
    git -C "$dir" init -q
  fi
  chmod -R u+w "$dir"
  git -C "$dir" remote get-url origin >/dev/null 2>&1 || git -C "$dir" remote add origin "$SUPERBOT_REPO"
  git -C "$dir" remote set-url origin "$SUPERBOT_REPO"
  git -C "$dir" fetch -q --depth 1 origin "$branch" || die "Failed to fetch $branch branch from $SUPERBOT_REPO."
  local rev
  rev="$(git -C "$dir" rev-parse FETCH_HEAD)"
  git -C "$dir" reset -q --hard "$rev"
  git -C "$dir" clean -qfdx
}

configure_stack() {
  step "Configuring SuperBot…"

  if [ "$USE_TAILSCALE" = 1 ]; then
    PUBLIC_URL="https://${TS_HOSTNAME}"
    HTTPS_HOST="$TS_HOSTNAME"
  else
    PUBLIC_URL="http://127.0.0.1:${OMB_HTTP_PORT}"
    HTTPS_HOST=""
  fi

  if [ ! -f "$SUPERBOT_DIR/.env" ]; then
    if [ "$DRY_RUN" = 1 ]; then
      printf '[dry-run] create %s/.env (mode 600, secret generated via openssl rand -hex 32)\n' "$SUPERBOT_DIR"
    else
      local local_secret
      local_secret="$(openssl rand -hex 32)"
      (
        umask 077
        cat > "$SUPERBOT_DIR/.env" <<EOF
COMPOSE_PROJECT_NAME=superbot
OMB_BIND_ADDRESS=127.0.0.1
OMB_HTTP_PORT=${OMB_HTTP_PORT}
OMB_PUBLIC_URL=${PUBLIC_URL}
OMB_HTTPS_HOST=${HTTPS_HOST}
OMB_LOCAL_SECRET=${local_secret}
EOF
      )
      chmod 600 "$SUPERBOT_DIR/.env"
    fi
  else
    run chmod 600 "$SUPERBOT_DIR/.env"
  fi

  if [ ! -f "$SUPERBOT_DIR/compose.override.yaml" ]; then
    if [ "$DRY_RUN" = 1 ]; then
      printf '[dry-run] create %s/compose.override.yaml (mounts ./web-dist and ./server-dist)\n' "$SUPERBOT_DIR"
    else
      cat > "$SUPERBOT_DIR/compose.override.yaml" <<'EOF'
services:
  omb:
    volumes:
      - ./web-dist:/app/dist:ro
      - ./server-dist:/app/dist-server:ro
    environment:
      OMB_SKILLS_DIR: /app/dist-server/skills
EOF
    fi
  fi

  sync_dist_branch "$SUPERBOT_DIR/web-dist" web-dist
  sync_dist_branch "$SUPERBOT_DIR/server-dist" server-dist
  run chmod -R a-w "$SUPERBOT_DIR/server-dist"

  ok "Configuration ready"
}

start_stack() {
  step "Starting SuperBot…"

  COMPOSE_ARGS=(-p superbot -f "$SUPERBOT_DIR/compose.yaml" -f "$SUPERBOT_DIR/compose.override.yaml")

  run_docker compose "${COMPOSE_ARGS[@]}" build --pull omb
  # Caddy shares omb's network namespace (network_mode: service:omb), so recreating omb requires recreating caddy.
  run_docker compose "${COMPOSE_ARGS[@]}" up -d --no-deps --no-build --force-recreate omb
  run_docker compose "${COMPOSE_ARGS[@]}" up -d --no-deps --no-build --force-recreate caddy

  if [ "$DRY_RUN" = 1 ]; then
    printf '[dry-run] wait for http://127.0.0.1:%s/api/health to answer 200\n' "$OMB_HTTP_PORT"
  else
    local tries=0
    until curl -fsS --max-time 5 "http://127.0.0.1:${OMB_HTTP_PORT}/api/health" 2>/dev/null | grep -q '"superbot"'; do
      tries=$((tries + 1))
      if [ "$tries" -ge 60 ]; then
        printf 'SuperBot did not become healthy on http://127.0.0.1:%s/api/health. Last 50 log lines:\n' "$OMB_HTTP_PORT" >&2
        ${SUDO:+$SUDO }docker compose "${COMPOSE_ARGS[@]}" logs --tail 50 >&2 || true
        exit 1
      fi
      sleep 2
    done
  fi

  ok "SuperBot is healthy"
  run_docker compose "${COMPOSE_ARGS[@]}" --profile whisper build whisper
  run_docker compose "${COMPOSE_ARGS[@]}" --profile whisper create --no-build whisper
}

expose_tailscale() {
  [ "$USE_TAILSCALE" = 1 ] || return 0
  step "Exposing SuperBot on Tailscale…"
  run_sudo tailscale serve --bg --https=443 "http://127.0.0.1:${OMB_HTTP_PORT}"
  ok "Available on your tailnet"
}

install_updater() {
  step "Installing auto-update timer…"

  if ! command -v systemctl >/dev/null 2>&1 && [ "$DRY_RUN" != 1 ]; then
    warn "systemd not available; run $SUPERBOT_DIR/deploy/superbot-web-pull.sh manually or via cron to update."
    return 0
  fi

  local service_path="/etc/systemd/system/superbot-update.service"
  local timer_path="/etc/systemd/system/superbot-update.timer"

  if [ "$DRY_RUN" = 1 ]; then
    printf '[dry-run] write %s (runs %s/deploy/superbot-web-pull.sh as %s)\n' "$service_path" "$SUPERBOT_DIR" "$INSTALL_USER"
    printf '[dry-run] write %s (every 15m)\n' "$timer_path"
  else
    ${SUDO:+$SUDO }tee "$service_path" >/dev/null <<EOF
[Unit]
Description=Update SuperBot web and server bundles
After=docker.service network-online.target
Requires=docker.service

[Service]
Type=oneshot
User=${INSTALL_USER}
WorkingDirectory=${SUPERBOT_DIR}
Environment=HOME=${HOME}
ExecStart=/bin/sh ${SUPERBOT_DIR}/deploy/superbot-web-pull.sh
EOF
    ${SUDO:+$SUDO }tee "$timer_path" >/dev/null <<'EOF'
[Unit]
Description=Check for SuperBot updates

[Timer]
OnBootSec=5m
OnUnitActiveSec=15m
Persistent=true

[Install]
WantedBy=timers.target
EOF
  fi

  run_sudo systemctl daemon-reload
  run_sudo systemctl enable --now superbot-update.timer

  ok "Auto-update timer ready"
}

create_pairing_link() {
  step "Creating pairing link…"

  PAIR_LINK=""
  if [ "$DRY_RUN" = 1 ]; then
    run_docker compose "${COMPOSE_ARGS[@]}" exec -T omb node dist-server/openmausbot.js pair --label "My Mac"
    PAIR_LINK="${PUBLIC_URL}/pair#code=<generated-on-install>"
  else
    local pair_out
    pair_out="$(${SUDO:+$SUDO }docker compose "${COMPOSE_ARGS[@]}" exec -T omb node dist-server/openmausbot.js pair --label "My Mac")"
    PAIR_LINK="$(printf '%s\n' "$pair_out" | grep -Eo 'https?://[^[:space:]]+/pair#code=[^[:space:]]+' | head -n 1 || true)"
    if [ -z "$PAIR_LINK" ]; then
      PAIR_LINK="$pair_out"
    fi
  fi

  ok "Pairing link ready"
}

print_summary() {
  printf '\n'
  printf '%s\n' '============================================================'
  printf '%s\n' '  SuperBot is ready!'
  printf '%s\n' '============================================================'
  printf '  Address:      %s\n' "$PUBLIC_URL"
  printf '  Pairing link: %s\n' "$PAIR_LINK"
  printf '%s\n' '------------------------------------------------------------'
  printf '%s\n' '  Next steps:'
  if [ "$USE_TAILSCALE" = 1 ]; then
    printf '%s\n' '  1. Install Tailscale on your Mac and sign in with the same account.'
    printf '%s\n' '  2. Open SuperBot on your Mac -> "On my server (VPS)" -> paste the address above.'
    printf '  3. To update later: bash %s/deploy/install.sh\n' "$SUPERBOT_DIR"
  else
    printf '  1. Open an SSH tunnel from your Mac: ssh -L %s:127.0.0.1:%s %s@<your-vps-ip>\n' "$OMB_HTTP_PORT" "$OMB_HTTP_PORT" "$INSTALL_USER"
    printf '  2. Open SuperBot on your Mac -> "On my server (VPS)" -> paste %s\n' "$PUBLIC_URL"
    printf '  3. To update later: bash %s/deploy/install.sh --no-tailscale\n' "$SUPERBOT_DIR"
  fi
  printf '%s\n' '============================================================'
}

check_system
install_docker
install_tailscale
fetch_repo
configure_stack
start_stack
expose_tailscale
install_updater
create_pairing_link
print_summary
