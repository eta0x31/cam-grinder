#!/usr/bin/env bash
#
# Cam Grinder — installer and updater for a Raspberry Pi 5 running
# Raspberry Pi OS Lite (64-bit).
#
#   curl -fsSL https://raw.githubusercontent.com/eta0x31/cam-grinder/main/install.sh | sudo bash
#
# Installs (or updates to) the latest GitHub release: system packages, Node.js,
# the kiosk (labwc + Chromium), boot splash, GPIO overlays, the step daemon and
# the app. Safe to re-run at any time. The in-app updater runs this same script.
#
# Options (environment variables, remembered in /etc/cam-grinder/install.env):
#   CAM_GRINDER_VERSION  release tag to install (default: latest release;
#                        "main" installs the main branch)
#   CAM_GRINDER_USER     user that runs the kiosk and the app (default: the user
#                        that called sudo, else the first regular user)
#   DISPLAY_ROTATION     panel rotation: normal | 90 | 180 | 270 (default 90)
#   DISPLAY_CONNECTOR    DRM connector of the panel (default DSI-2)
#   DNS_SERVERS          pin these resolvers in /etc/resolv.conf (default: off)
#   CAM_GRINDER_NO_REBOOT=1  do not reboot automatically after the first install
#
# Layout on the Pi:
#   /opt/cam-grinder/releases/<version>   one directory per installed release
#   /opt/cam-grinder/current              symlink to the active release
#   /opt/cam-grinder/data                 config.yaml, config-history/, update.log
#
# Internal entry point (used by stage 1 and deploy/dev-deploy.sh):
#   install.sh --local <source dir> <version>
set -Eeuo pipefail

REPO_DEFAULT="eta0x31/cam-grinder"
ROOT=/opt/cam-grinder
RELEASES="$ROOT/releases"
DATA="$ROOT/data"
ETC_DIR=/etc/cam-grinder
ETC_ENV="$ETC_DIR/install.env"
RUN_DIR=/run/cam-grinder
APP_PORT=3000

# --- Output -----------------------------------------------------------------
# Progress markers ("::progress <pct> <text>", "::done", "::error", …) are read
# by the in-app updater from the log file. On a terminal they are shown as
# readable headings instead.
if [ -t 1 ]; then
  progress() { printf '\n\033[1;36m==> [%3s%%] %s\033[0m\n' "$1" "$2"; }
  marker()   { :; }
  warn()     { printf '\033[1;33m[warn] %s\033[0m\n' "$*"; }
else
  progress() { printf '::progress %s %s\n' "$1" "$2"; }
  marker()   { printf '::%s\n' "$*"; }
  warn()     { printf '[warn] %s\n' "$*"; }
fi
STEP="starting"
fail() {
  printf '::error %s\n' "$*"
  [ -t 1 ] && printf '\033[1;31mERROR: %s\033[0m\n' "$*" >&2
  exit 1
}
trap 'fail "${STEP} failed (line ${LINENO})"' ERR

[ "$(id -u)" -eq 0 ] || { echo "Please run as root: curl -fsSL … | sudo bash" >&2; exit 1; }

# --- Settings ---------------------------------------------------------------
# Values from the environment win; otherwise the ones remembered from the last
# install; otherwise the defaults below.
load_settings() {
  if [ -f "$ETC_ENV" ]; then
    # shellcheck disable=SC1090
    . "$ETC_ENV"
  fi
  CAM_GRINDER_REPO="${CAM_GRINDER_REPO:-$REPO_DEFAULT}"
  DISPLAY_ROTATION="${DISPLAY_ROTATION:-90}"
  DISPLAY_CONNECTOR="${DISPLAY_CONNECTOR:-DSI-2}"
  DNS_SERVERS="${DNS_SERVERS:-}"
  if [ -z "${CAM_GRINDER_USER:-}" ]; then
    if [ -n "${SUDO_USER:-}" ] && [ "$SUDO_USER" != root ]; then
      CAM_GRINDER_USER="$SUDO_USER"
    else
      CAM_GRINDER_USER="$(getent passwd 1000 | cut -d: -f1 || true)"
    fi
  fi
  [ -n "${CAM_GRINDER_USER:-}" ] || CAM_GRINDER_USER=cam-grinder
}

save_settings() {
  install -d -m 755 "$ETC_DIR"
  cat > "$ETC_ENV" <<EOF
# Cam Grinder install settings (written by install.sh, reused by updates).
# Environment variables passed to install.sh take precedence.
CAM_GRINDER_REPO="\${CAM_GRINDER_REPO:-${CAM_GRINDER_REPO}}"
CAM_GRINDER_USER="\${CAM_GRINDER_USER:-${CAM_GRINDER_USER}}"
DISPLAY_ROTATION="\${DISPLAY_ROTATION:-${DISPLAY_ROTATION}}"
DISPLAY_CONNECTOR="\${DISPLAY_CONNECTOR:-${DISPLAY_CONNECTOR}}"
DNS_SERVERS="\${DNS_SERVERS:-${DNS_SERVERS}}"
EOF
}

# Serialize installs (UI update vs. a manual run). The lock is inherited by
# stage 2 through exec.
take_lock() {
  [ "${CAM_GRINDER_LOCKED:-}" = 1 ] && return 0
  install -d -m 755 "$RUN_DIR"
  exec 9> "$RUN_DIR/install.lock"
  flock -n 9 || fail "another install or update is already running"
  export CAM_GRINDER_LOCKED=1
}

# --- Stage 1: download a release, hand over to its own installer -----------
# github.com/<repo>/releases/latest redirects to .../releases/tag/<tag> (no
# API rate limit); without any release it redirects to .../releases.
latest_tag() {
  local url
  url="$(curl -fsSLI --max-time 20 -o /dev/null -w '%{url_effective}' \
    "https://github.com/${CAM_GRINDER_REPO}/releases/latest" 2>/dev/null || true)"
  case "$url" in */releases/tag/*) printf '%s\n' "${url##*/releases/tag/}" ;; esac
}

stage1() {
  load_settings
  take_lock
  STEP="Checking for the latest version"
  progress 2 "$STEP"
  local version="${CAM_GRINDER_VERSION:-latest}" url
  if [ "$version" = latest ]; then
    version="$(latest_tag)"
    if [ -z "$version" ]; then
      curl -fsSI --max-time 20 -o /dev/null "https://github.com/${CAM_GRINDER_REPO}" \
        || fail "GitHub is not reachable — check the internet connection"
      warn "No GitHub release found for ${CAM_GRINDER_REPO} — installing branch main"
      version=main
    fi
  fi
  if [ "$version" = main ]; then
    url="https://codeload.github.com/${CAM_GRINDER_REPO}/tar.gz/refs/heads/main"
  else
    url="https://codeload.github.com/${CAM_GRINDER_REPO}/tar.gz/refs/tags/${version}"
  fi
  echo "Version: ${version}"

  STEP="Downloading ${version}"
  progress 5 "$STEP"
  local tmp; tmp="$(mktemp -d)"
  curl -fsSL --retry 3 "$url" -o "$tmp/src.tar.gz"
  install -d "$tmp/src"
  tar -xzf "$tmp/src.tar.gz" -C "$tmp/src" --strip-components=1
  [ -f "$tmp/src/install.sh" ] || fail "downloaded archive does not contain install.sh"
  rm -f "$tmp/src.tar.gz"
  # The new release installs itself: its own setup and build logic applies.
  exec bash "$tmp/src/install.sh" --local "$tmp/src" "$version" --cleanup-source
}

# --- Stage 2: install a source tree as a release, build, activate ----------
as_user() {
  runuser -u "$CAM_GRINDER_USER" -- env HOME="$USER_HOME" \
    PATH="/opt/nodejs/bin:/usr/local/bin:/usr/bin:/bin" \
    COREPACK_ENABLE_DOWNLOAD_PROMPT=0 CI=1 NEXT_TELEMETRY_DISABLED=1 "$@"
}

ensure_user() {
  if ! id "$CAM_GRINDER_USER" >/dev/null 2>&1; then
    echo "Creating user ${CAM_GRINDER_USER}"
    useradd -m -s /bin/bash "$CAM_GRINDER_USER"
  fi
  USER_HOME="$(getent passwd "$CAM_GRINDER_USER" | cut -d: -f6)"
}

# Machine settings from an install made with the old rsync deploy
# (~/cam-grinder/config.yaml) are carried over once.
migrate_legacy_data() {
  local old="$USER_HOME/cam-grinder"
  if [ ! -f "$DATA/config.yaml" ] && [ -f "$old/config.yaml" ]; then
    echo "Taking over the machine settings from $old"
    cp -a "$old/config.yaml" "$DATA/config.yaml"
    if [ -d "$old/config-history" ]; then cp -a "$old/config-history" "$DATA/"; fi
  fi
}

http_version() {
  curl -fsS --max-time 3 "http://127.0.0.1:${APP_PORT}/api/version" 2>/dev/null \
    | sed -n 's/.*"current":"\([^"]*\)".*/\1/p' || true
}

# Wait until the restarted app answers with the expected version.
wait_for_app() {
  local want="$1"
  for _ in $(seq 1 90); do
    [ "$(http_version)" = "$want" ] && return 0
    sleep 1
  done
  return 1
}

stage2() {
  local src="$1" version="$2" cleanup_src="${3:-}"
  load_settings
  take_lock
  ensure_user
  save_settings
  local first_install=0
  [ -L "$ROOT/current" ] || first_install=1

  STEP="Preparing release ${version}"
  progress 8 "$STEP"
  install -d -m 755 "$ROOT" "$RELEASES"
  install -d -o "$CAM_GRINDER_USER" -g "$CAM_GRINDER_USER" -m 755 "$DATA"
  case "$version" in *[!A-Za-z0-9._+-]*|"") fail "invalid version name: ${version}" ;; esac
  local dir="$RELEASES/$version" active=""
  [ -L "$ROOT/current" ] && active="$(readlink -f "$ROOT/current")"
  # Never build into the running release: re-installing the same version gets
  # a fresh directory next to it.
  if [ "$dir" = "$active" ]; then dir="$RELEASES/${version}+$(date +%Y%m%d%H%M%S)"; fi
  if [ "$(readlink -f "$src")" != "$dir" ]; then
    rm -rf "$dir"
    install -d "$dir"
    tar -C "$src" --exclude=./node_modules --exclude=./ui/node_modules --exclude=./ui/.next \
      --exclude=./.git -cf - . | tar -C "$dir" -xf -
    [ "$cleanup_src" = --cleanup-source ] && rm -rf "$(dirname "$src")"
  fi
  printf '%s\n' "$version" > "$dir/RELEASE"
  chown -R "$CAM_GRINDER_USER:$CAM_GRINDER_USER" "$dir"
  migrate_legacy_data

  STEP="System setup"
  progress 10 "$STEP"
  install -d -m 755 "$RUN_DIR"
  rm -f "$RUN_DIR/setup-reboot"
  env PI_USER="$CAM_GRINDER_USER" APP_ROOT="$ROOT" DATA_DIR="$DATA" SRC_DIR="$dir" \
    APP_PORT="$APP_PORT" DISPLAY_ROTATION="$DISPLAY_ROTATION" \
    DISPLAY_CONNECTOR="$DISPLAY_CONNECTOR" DNS_SERVERS="$DNS_SERVERS" \
    CAM_GRINDER_REPO="$CAM_GRINDER_REPO" RUN_DIR="$RUN_DIR" \
    bash "$dir/deploy/setup.sh"

  STEP="Building the step daemon"
  progress 55 "$STEP"
  as_user make -s -C "$dir/ui/server/motiond"

  STEP="Installing Node packages"
  progress 60 "$STEP"
  as_user bash -c "cd '$dir/ui' && corepack pnpm install --frozen-lockfile --reporter=append-only"

  STEP="Building the app"
  progress 72 "$STEP"
  # One retry: a build on a freshly installed system occasionally fails on a
  # transient error (network, memory).
  if ! as_user bash -c "cd '$dir/ui' && corepack pnpm run build"; then
    warn "build failed — retrying once"
    as_user bash -c "cd '$dir/ui' && corepack pnpm run build"
  fi

  STEP="Starting the new version"
  progress 92 "$STEP"
  ln -sfn "$dir" "$ROOT/current.new" && mv -Tf "$ROOT/current.new" "$ROOT/current"
  systemctl daemon-reload
  systemctl restart cam-grinder.service 9>&-  # do not pass the install lock on
  if ! wait_for_app "$version"; then
    if [ -n "$active" ] && [ -d "$active" ]; then
      warn "the new version did not start — rolling back to $(cat "$active/RELEASE" 2>/dev/null || basename "$active")"
      ln -sfn "$active" "$ROOT/current.new" && mv -Tf "$ROOT/current.new" "$ROOT/current"
      systemctl restart cam-grinder.service 9>&-  # do not pass the install lock on
      journalctl -u cam-grinder.service -n 30 --no-pager || true
      fail "${version} did not start; the previous version is active again"
    fi
    journalctl -u cam-grinder.service -n 30 --no-pager || true
    fail "the app did not start (journalctl -u cam-grinder)"
  fi

  STEP="Cleaning up"
  progress 97 "$STEP"
  # Keep the active and the previous release (for a quick manual rollback).
  local keep_prev="${active:-}" d
  for d in "$RELEASES"/*; do
    [ -d "$d" ] || continue
    [ "$d" = "$dir" ] || [ "$d" = "$keep_prev" ] || rm -rf "$d"
  done

  progress 100 "Cam Grinder ${version} is installed"
  if [ -f "$RUN_DIR/setup-reboot" ]; then
    marker "reboot-required"
    touch "$RUN_DIR/reboot-required"
  fi
  marker "done ${version}"

  if [ "$first_install" = 1 ] && [ -z "${CAM_GRINDER_FROM_UI:-}" ]; then
    echo
    echo "Installation complete. The kiosk starts after a reboot."
    if [ -z "${CAM_GRINDER_NO_REBOOT:-}" ]; then
      echo "Rebooting in 10 seconds (Ctrl+C to cancel) …"
      sleep 10
      systemctl reboot
    fi
  elif [ -f "$RUN_DIR/reboot-required" ] && [ -z "${CAM_GRINDER_FROM_UI:-}" ]; then
    echo "Boot settings changed — reboot to apply them (sudo reboot)."
  fi
}

case "${1:-}" in
  --local)
    [ $# -ge 3 ] || { echo "usage: install.sh --local <source dir> <version>" >&2; exit 1; }
    stage2 "$2" "$3" "${4:-}" ;;
  "") stage1 ;;
  *) echo "usage: install.sh [--local <source dir> <version>]" >&2; exit 1 ;;
esac
