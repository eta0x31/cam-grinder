#!/usr/bin/env bash
# Driver-board frequency test (run ON the Pi, in an SSH terminal).
# Stops the cam-grinder service (it owns the PIO and the pendant GPIO lines),
# runs the test, then restarts the service and the kiosk browser.
set -euo pipefail
cd "$(dirname "$0")"
make -s

echo "Stopping cam-grinder.service ..."
# Plain stop: the server quits motiond cleanly. Never SIGKILL motiond — that
# can wedge the RP1 PIO DMA channel until the next reboot.
sudo systemctl stop cam-grinder.service

restore() {
  echo "Restarting cam-grinder.service + kiosk ..."
  sudo systemctl start cam-grinder.service
  XDG_RUNTIME_DIR=/run/user/$(id -u); export XDG_RUNTIME_DIR
  if [ -S "$XDG_RUNTIME_DIR/wayland-0" ]; then
    pkill -x chromium 2>/dev/null || true
    sleep 2
    WAYLAND_DISPLAY=wayland-0 setsid nohup /opt/cam-grinder/current/deploy/kiosk.sh >/dev/null 2>&1 </dev/null &
  fi
}
trap restore EXIT

python3 steptest.py
