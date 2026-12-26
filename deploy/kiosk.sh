#!/bin/sh
# Cam Grinder kiosk launcher — started by labwc autostart.
# Waits for the Next.js server to answer, then opens Chromium fullscreen in
# kiosk mode. Runs inside the labwc Wayland session (env inherited).
set -eu

URL="${KIOSK_URL:-http://localhost:3000}"
CHROMIUM="$(command -v chromium-browser || command -v chromium)"

# Park the (transparent, see setup.sh) pointer in the bottom-right corner via
# the virtual-pointer protocol, so even if a cursor image ever showed, at most
# its 1px hotspot would be on screen. Repeated to cover the compositor start.
if command -v wlrctl >/dev/null 2>&1; then
  ( for _ in 1 2 3 4 5; do
      wlrctl pointer move 10000 10000 >/dev/null 2>&1 || true
      sleep 2
    done ) &
fi

# Wait (up to ~90s) for the app to come up so we never flash an error page.
i=0
while [ "$i" -lt 90 ]; do
  if curl -fsS -o /dev/null "$URL"; then break; fi
  i=$((i + 1))
  sleep 1
done

exec "$CHROMIUM" \
  --kiosk "$URL" \
  --ozone-platform=wayland --enable-features=UseOzonePlatform \
  --start-fullscreen \
  --no-first-run --fast --fast-start \
  --disable-infobars --noerrdialogs \
  --disable-session-crashed-bubble --hide-crash-restore-bubble \
  --disable-pinch --overscroll-history-navigation=0 \
  --disable-touch-drag-drop \
  --disable-features=TranslateUI --disable-translate \
  --check-for-update-interval=31536000 \
  --password-store=basic \
  --autoplay-policy=no-user-gesture-required
