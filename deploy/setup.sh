#!/usr/bin/env bash
#
# Cam Grinder — system setup on the Raspberry Pi (run as root by install.sh).
#
# Idempotent: runs on every install and update, so a new release can change
# any part of the system: packages, Node.js, the app and updater services, the
# kiosk session, the boot splash, boot/GPIO configuration and permissions.
# It does not build or start the app (install.sh does that).
#
# When boot files change (config.txt, cmdline.txt, splash theme) it creates
# $RUN_DIR/setup-reboot so install.sh can ask for a reboot.
set -Eeuo pipefail
trap 'echo "setup.sh: command failed at line ${LINENO}: ${BASH_COMMAND}"' ERR

: "${PI_USER:?}" "${APP_ROOT:?}" "${DATA_DIR:?}" "${SRC_DIR:?}" "${RUN_DIR:?}"
APP_PORT="${APP_PORT:-3000}"
KIOSK_URL="http://localhost:${APP_PORT}"
DISPLAY_ROTATION="${DISPLAY_ROTATION:-90}"
DISPLAY_CONNECTOR="${DISPLAY_CONNECTOR:-DSI-2}"
DNS_SERVERS="${DNS_SERVERS:-}"
CAM_GRINDER_REPO="${CAM_GRINDER_REPO:-eta0x31/cam-grinder}"
NODE_MAJOR=22
USER_HOME="$(getent passwd "$PI_USER" | cut -d: -f6)"
CURRENT="${APP_ROOT}/current"

if [ -t 1 ]; then
  progress() { printf '\n\033[1;36m==> [%3s%%] %s\033[0m\n' "$1" "$2"; }
else
  progress() { printf '::progress %s %s\n' "$1" "$2"; }
fi
warn() { printf '[warn] %s\n' "$*"; }

BOOTDIR=/boot/firmware
[ -d "$BOOTDIR" ] || BOOTDIR=/boot
CMDLINE="$BOOTDIR/cmdline.txt"
CONFIG="$BOOTDIR/config.txt"
THEME_DIR=/usr/share/plymouth/themes/cam-grinder

# Fingerprint of everything that only takes effect after a reboot. Missing
# files are fine (plymouth is not installed yet on a fresh system).
boot_state() {
  { cat "$CMDLINE" "$CONFIG" "$THEME_DIR"/* 2>/dev/null || true
    /usr/sbin/plymouth-set-default-theme 2>/dev/null || true; } | sha256sum | cut -c1-16
}
BOOT_BEFORE="$(boot_state)"

# Write a file only when its content changes (keeps mtimes and avoids
# needless reloads). Content on stdin.
put() { # $1 = path, $2 = mode
  local tmp; tmp="$(mktemp)"
  cat > "$tmp"
  if [ -f "$1" ] && cmp -s "$tmp" "$1"; then rm -f "$tmp"; return 0; fi
  install -D -m "${2:-644}" "$tmp" "$1"; rm -f "$tmp"
}

# ---------------------------------------------------------------------------
progress 12 "Network configuration"
# Optional: pin public DNS resolvers (for networks with a broken router DNS).
if [ -n "$DNS_SERVERS" ]; then
  put /etc/NetworkManager/conf.d/90-cam-grinder-dns.conf <<'EOF'
# Cam Grinder: do not let NetworkManager overwrite resolv.conf.
[main]
dns=none
EOF
  {
    echo "# Managed by Cam Grinder (DNS_SERVERS in /etc/cam-grinder/install.env)."
    for s in $DNS_SERVERS; do echo "nameserver $s"; done
  } > /etc/resolv.conf
  systemctl reload NetworkManager 2>/dev/null || true
fi

# NetworkManager localizes the error texts it returns; the UI is English.
put /etc/systemd/system/NetworkManager.service.d/10-cam-grinder-locale.conf <<'EOF'
[Service]
Environment=LANG=C.UTF-8
Environment=LC_ALL=C.UTF-8
EOF

# ---------------------------------------------------------------------------
progress 15 "Installing system packages"
export DEBIAN_FRONTEND=noninteractive
apt-get update -y -o Dpkg::Progress-Fancy=0
APT=(apt-get install -y --no-install-recommends -o Dpkg::Progress-Fancy=0)
# Wayland kiosk + browser.
"${APT[@]}" labwc wlr-randr seatd chromium 2>/dev/null \
  || "${APT[@]}" labwc wlr-randr seatd chromium-browser
"${APT[@]}" \
  plymouth plymouth-themes \
  fonts-dejavu-core fonts-noto-core fonts-noto-color-emoji \
  xz-utils ca-certificates curl \
  dosfstools exfatprogs ntfs-3g \
  libnss3 libgbm1 libgl1-mesa-dri \
  network-manager polkitd
# Wallpaper = the boot splash still, so Plymouth -> Chromium has no flash.
"${APT[@]}" swaybg || warn "swaybg not installed (no splash wallpaper)"
# Pendant / worklight GPIO helper (ui/server/pendant_gpio.py) + CLI tools.
"${APT[@]}" python3 python3-libgpiod gpiod
# Step daemon (ui/server/motiond, RP1 PIO): built on the Pi.
"${APT[@]}" build-essential libpio-dev pioasm
# The UI uses emoji/symbol glyphs as icons.
fc-cache -f >/dev/null 2>&1 || true

# ---------------------------------------------------------------------------
progress 35 "Node.js ${NODE_MAJOR}"
cur="$(/opt/nodejs/bin/node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)"
if [ "${cur:-0}" -ne "$NODE_MAJOR" ]; then
  fname="$(curl -fsSL "https://nodejs.org/dist/latest-v${NODE_MAJOR}.x/" \
            | grep -o "node-v${NODE_MAJOR}[0-9.]*-linux-arm64.tar.xz" | head -1)"
  [ -n "$fname" ] || { echo "Could not find a Node.js ${NODE_MAJOR} download"; exit 1; }
  ver="${fname#node-}"; ver="${ver%%-linux*}"
  echo "Downloading Node.js ${ver}"
  curl -fsSL "https://nodejs.org/dist/${ver}/${fname}" -o /tmp/node.tar.xz
  rm -rf /opt/nodejs && install -d /opt/nodejs
  tar -xJf /tmp/node.tar.xz -C /opt/nodejs --strip-components=1
  rm -f /tmp/node.tar.xz
fi
for b in node npm npx corepack; do ln -sf "/opt/nodejs/bin/$b" "/usr/local/bin/$b"; done
put /etc/profile.d/cam-grinder-node.sh <<'EOF'
export PATH="/opt/nodejs/bin:$PATH"
EOF
echo "node $(/opt/nodejs/bin/node -v)"

# ---------------------------------------------------------------------------
progress 40 "App service and updater"
put /etc/systemd/system/cam-grinder.service <<EOF
[Unit]
Description=Cam Grinder (Next.js app + hardware helpers)
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=${PI_USER}
WorkingDirectory=${CURRENT}/ui
Environment=NODE_ENV=production
Environment=LANG=C.UTF-8
Environment=LC_ALL=C.UTF-8
Environment=PORT=${APP_PORT}
Environment=HOSTNAME=127.0.0.1
Environment=CAM_GRINDER_DATA_DIR=${DATA_DIR}
Environment=CAM_GRINDER_REPO=${CAM_GRINDER_REPO}
ExecStart=/opt/nodejs/bin/node ${CURRENT}/ui/node_modules/next/dist/bin/next start -p ${APP_PORT} -H 127.0.0.1
Restart=always
RestartSec=3
# SIGTERM only to Node: it stops motiond cleanly itself (instrumentation.ts).
# A SIGKILL in the middle of a PIO DMA transfer wedges the RP1 DMA channel.
KillMode=mixed
TimeoutStopSec=15
# The server ends itself with SIGKILL after stopping the helpers (shutdown.ts).
SuccessExitStatus=SIGKILL

[Install]
WantedBy=multi-user.target
EOF

# In-app updater: the UI starts this unit (allowed by the polkit rule below).
# It runs outside the app's cgroup, so restarting the app does not stop it.
install -m 755 "${SRC_DIR}/install.sh" /usr/local/sbin/cam-grinder-update
put /etc/systemd/system/cam-grinder-update.service <<EOF
[Unit]
Description=Cam Grinder update (installs the latest GitHub release)
After=network-online.target
Wants=network-online.target

[Service]
Type=oneshot
Environment=CAM_GRINDER_FROM_UI=1
ExecStart=/usr/local/sbin/cam-grinder-update
StandardOutput=truncate:${DATA_DIR}/update.log
StandardError=inherit
TimeoutStartSec=90min
EOF
systemctl daemon-reload
systemctl enable cam-grinder.service >/dev/null 2>&1

# The app (a system service, not a desktop session) may manage Wi-Fi, start the
# updater and reboot / power off the machine without an interactive prompt.
put /etc/polkit-1/rules.d/50-cam-grinder.rules <<EOF
// Cam Grinder: permissions of the kiosk user ${PI_USER}.
polkit.addRule(function (action, subject) {
  if (subject.user !== "${PI_USER}") return;
  if (action.id.indexOf("org.freedesktop.NetworkManager.") === 0) {
    return polkit.Result.YES;
  }
  if (action.id === "org.freedesktop.systemd1.manage-units" &&
      action.lookup("unit") === "cam-grinder-update.service" &&
      action.lookup("verb") === "start") {
    return polkit.Result.YES;
  }
  if (action.id.indexOf("org.freedesktop.login1.reboot") === 0 ||
      action.id.indexOf("org.freedesktop.login1.power-off") === 0) {
    return polkit.Result.YES;
  }
});
EOF
rm -f /etc/polkit-1/rules.d/50-cam-grinder-network.rules

# ---------------------------------------------------------------------------
progress 44 "Kiosk session (labwc + Chromium, rotation ${DISPLAY_ROTATION})"
put /etc/systemd/system/getty@tty1.service.d/autologin.conf <<EOF
[Service]
ExecStart=
ExecStart=-/sbin/agetty --autologin ${PI_USER} --noclear %I \$TERM
EOF

PROFILE="${USER_HOME}/.bash_profile"
MARK="# >>> cam-grinder kiosk >>>"
if ! grep -qF "$MARK" "$PROFILE" 2>/dev/null; then
  cat >> "$PROFILE" <<EOF

${MARK}
if [ "\$(tty)" = "/dev/tty1" ] && [ -z "\${WAYLAND_DISPLAY:-}" ] && [ -z "\${DISPLAY:-}" ]; then
  export XDG_RUNTIME_DIR="/run/user/\$(id -u)"
  exec labwc > "\${HOME}/.cache/labwc.log" 2>&1
fi
# <<< cam-grinder kiosk <<<
EOF
fi
install -d "${USER_HOME}/.config/labwc" "${USER_HOME}/.cache"
put "${USER_HOME}/.config/labwc/autostart" 755 <<EOF
#!/bin/sh
# Rotate the panel (touch input follows the output transform).
wlr-randr --output ${DISPLAY_CONNECTOR} --transform ${DISPLAY_ROTATION} --on
# Keep the vdB boot splash on screen until the UI window covers it.
command -v swaybg >/dev/null && swaybg -m fill -c '#0b0f14' -i "${CURRENT}/deploy/assets/boot-splash.png" &
# Open the Cam Grinder UI once the app answers.
KIOSK_URL="${KIOSK_URL}" "${CURRENT}/deploy/kiosk.sh" &
EOF
put "${USER_HOME}/.config/labwc/rc.xml" <<'EOF'
<?xml version="1.0"?>
<labwc_config>
  <theme><cornerRadius>0</cornerRadius></theme>
  <core><gap>0</gap></core>
</labwc_config>
EOF
touch "${USER_HOME}/.hushlogin"
chown -R "${PI_USER}:${PI_USER}" "${USER_HOME}/.config" "${USER_HOME}/.cache" \
  "${PROFILE}" "${USER_HOME}/.hushlogin"
: > /etc/issue
: > /etc/motd 2>/dev/null || true

# USB automount: Pi OS Lite does not mount sticks by itself. Partitions are
# mounted read-only under /media/usb/<dev>, where the DXF picker looks.
put /usr/local/sbin/cam-grinder-usb-mount 755 <<EOF
#!/bin/bash
# Mount (add) / unmount (remove) a USB partition read-only for the kiosk.
set -u
action="\${1:-}"; dev="\${2:-}"
[ -n "\$dev" ] || exit 0
mp="/media/usb/\$dev"
uid="\$(id -u ${PI_USER})"; gid="\$(id -g ${PI_USER})"
case "\$action" in
  add)
    mkdir -p "\$mp"
    fstype="\$(lsblk -no FSTYPE "/dev/\$dev" 2>/dev/null)"
    case "\$fstype" in
      vfat|exfat) opts="ro,noatime,uid=\$uid,gid=\$gid,iocharset=utf8,umask=022" ;;
      ntfs|ntfs3) opts="ro,noatime,uid=\$uid,gid=\$gid" ;;
      "")         rmdir "\$mp" 2>/dev/null; exit 0 ;;
      *)          opts="ro,noatime" ;;
    esac
    mount -o "\$opts" "/dev/\$dev" "\$mp" 2>/dev/null \\
      || mount -o ro,noatime "/dev/\$dev" "\$mp" 2>/dev/null \\
      || rmdir "\$mp" 2>/dev/null
    ;;
  remove)
    umount -l "\$mp" 2>/dev/null
    rmdir "\$mp" 2>/dev/null
    ;;
esac
EOF
install -d /media/usb
put /etc/udev/rules.d/99-cam-grinder-usb.rules <<'EOF'
# Auto-mount USB storage partitions read-only for the Cam Grinder kiosk.
KERNEL=="sd[a-z][0-9]", SUBSYSTEMS=="usb", ACTION=="add", ENV{ID_FS_USAGE}=="filesystem", RUN+="/usr/bin/systemd-run --no-block /usr/local/sbin/cam-grinder-usb-mount add %k"
KERNEL=="sd[a-z][0-9]", SUBSYSTEMS=="usb", ACTION=="remove", RUN+="/usr/bin/systemd-run --no-block /usr/local/sbin/cam-grinder-usb-mount remove %k"
EOF

# ---------------------------------------------------------------------------
progress 47 "Boot splash and silent boot"
install -d "$THEME_DIR"
put "$THEME_DIR/cam-grinder.plymouth" < "${SRC_DIR}/deploy/plymouth/cam-grinder.plymouth"
put "$THEME_DIR/cam-grinder.script"   < "${SRC_DIR}/deploy/plymouth/cam-grinder.script"
# vdB logo splash sprites (generated by deploy/assets/src/make_boot_splash.py).
# Plymouth draws on the portrait-native framebuffer, before the compositor
# rotates the output: the script uses the pre-rotated *-r.png set there.
for f in "${SRC_DIR}"/deploy/assets/splash/*.png; do
  put "$THEME_DIR/$(basename "$f")" < "$f"
done
rm -f "$THEME_DIR/boot-logo.png"   # old Cam Grinder logo
if [ "$(/usr/sbin/plymouth-set-default-theme 2>/dev/null || true)" != cam-grinder ]; then
  /usr/sbin/plymouth-set-default-theme cam-grinder || warn "could not set the plymouth theme"
fi

cp -n "$CMDLINE" "${CMDLINE}.cam-grinder.bak" 2>/dev/null || true
cp -n "$CONFIG"  "${CONFIG}.cam-grinder.bak"  2>/dev/null || true
# Kernel console on an unused VT, no boot text on the kiosk screen.
sed -i 's/\bconsole=tty1\b/console=tty3/' "$CMDLINE"
for tok in quiet splash plymouth.ignore-serial-consoles logo.nologo \
           vt.global_cursor_default=0 loglevel=3 consoleblank=0 fbcon=rotate:3; do
  grep -qw -- "$tok" "$CMDLINE" || sed -i "s|\$| ${tok}|" "$CMDLINE"
done
sed -i 's/  */ /g' "$CMDLINE"

# ---------------------------------------------------------------------------
progress 50 "Hardware interfaces (GPIO, handwheel, PIO)"
# config.txt: one managed block, replaced on every run. Lines written by older
# installers outside the block are removed first.
sed -i -e '/^# Cam Grinder: silent boot$/d' -e '/^# Cam Grinder: MPG handwheel$/d' \
       -e '/^disable_splash=1$/d' -e '/^dtoverlay=rotary-encoder,pin_a=5,pin_b=6/d' "$CONFIG"
sed -i '/^# >>> cam-grinder >>>$/,/^# <<< cam-grinder <<<$/d' "$CONFIG"
# GPIO9/10/11 drive the A axis (docs/pinout.md): SPI0 must stay off.
sed -i 's/^dtparam=spi=on/#dtparam=spi=on  # Cam Grinder: GPIO9-11 are A-axis outputs/' "$CONFIG"
cat >> "$CONFIG" <<'EOF'
# >>> cam-grinder >>>
# Managed by Cam Grinder (deploy/setup.sh) — replaced on every update.
[all]
# Silent boot: no firmware rainbow splash.
disable_splash=1
# MPG handwheel encoder: A = GPIO5, B = GPIO6 -> /dev/input/by-path/platform-rotary@5-event
dtoverlay=rotary-encoder,pin_a=5,pin_b=6,relative_axis=1,steps-per-period=1
# <<< cam-grinder <<<
EOF
# Keep the compositor (libinput) from treating the handwheel as a mouse.
put /etc/udev/rules.d/99-cam-grinder-mpg.rules <<'EOF'
SUBSYSTEM=="input", KERNEL=="event*", ATTRS{name}=="rotary@*", ENV{LIBINPUT_IGNORE_DEVICE}="1"
EOF
udevadm control --reload 2>/dev/null || true
udevadm trigger --subsystem-match=block --action=add 2>/dev/null || true

systemctl enable --now seatd >/dev/null 2>&1 || true
# Kiosk session (seat, video, input) + GPIO / PIO access for the helpers.
for g in seat video input render gpio; do
  getent group "$g" >/dev/null && usermod -aG "$g" "$PI_USER"
done

# ---------------------------------------------------------------------------
if [ "$(boot_state)" != "$BOOT_BEFORE" ]; then
  echo "Boot configuration changed — a reboot is required."
  # Plymouth is part of the initramfs: rebuild it when the splash changed.
  update-initramfs -u 2>/dev/null || warn "update-initramfs not run (no initramfs?)"
  touch "${RUN_DIR}/setup-reboot"
fi
echo "System setup done."
