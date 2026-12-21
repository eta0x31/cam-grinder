# Cam Grinder

Control software for a CNC cam grinding machine, running as a touchscreen
kiosk on a Raspberry Pi 5. A rotary **A axis** turns the cam, a linear **X
axis** feeds the grinding wheel, and X follows the cam profile synchronously
while the wheel grinds the cam to its final size.

- **Touch UI** (Next.js) — load a cam profile (DXF) from a USB stick, set up
  the machine (home X, dress the wheel, zero A) and grind with automatic infeed.
- **Real-time step output** — a C daemon drives step/dir/enable for both axes
  through the Pi 5's RP1 PIO, hardware-timed.
- **Pendant** — MPG handwheel, axis selector, step multiplier, enable button,
  E-stop and worklight on GPIO.
- **Machine settings** — edited on the touchscreen and versioned, with history
  and restore.
- **One-line install and in-app updates** from GitHub releases.

## Hardware

| Part | Used here |
|---|---|
| Computer | Raspberry Pi 5 |
| Display | Raspberry Pi Touch Display 2 (DSI), mounted landscape |
| Drives | Teknic ClearPath SD (step/dir, opto inputs) for X and A |
| Pendant | MPG handwheel with axis selector, ×1/×10/×100, enable, E-stop |

Pin map: [`docs/pinout.md`](docs/pinout.md). Board build drawings:
[interface board](docs/interface-board.html) (pendant + level shifters) and
[driver board](docs/driver-board.html) (ClearPath opto inputs).

## Installation

1. Flash **Raspberry Pi OS Lite (64-bit)** with Raspberry Pi Imager. In the
   Imager settings, create a user, enable SSH and (optionally) set up Wi-Fi.
2. Boot the Pi, log in (keyboard or SSH) and run:

   ```bash
   curl -fsSL https://raw.githubusercontent.com/eta0x31/cam-grinder/main/install.sh | sudo bash
   ```

This installs the latest release with everything it needs: system packages,
Node.js, the app service, the kiosk (labwc + Chromium, autologin), the silent
boot with logo splash, USB stick automount, the handwheel overlay, GPIO/PIO
access, and the step daemon. The Pi reboots straight into the machine UI when
it is done (about 10–15 minutes on a fresh system).

Options are passed as environment variables after `sudo` and remembered for
later updates:

| Variable | Default | |
|---|---|---|
| `CAM_GRINDER_USER` | the user that ran `sudo` | runs the kiosk and the app |
| `DISPLAY_ROTATION` | `90` | panel rotation: `normal`, `90`, `180`, `270` |
| `DISPLAY_CONNECTOR` | `DSI-2` | DRM connector of the panel |
| `DNS_SERVERS` | — | pin these resolvers, e.g. `"1.1.1.1 8.8.8.8"` |
| `CAM_GRINDER_VERSION` | latest release | a release tag, or `main` |

```bash
curl -fsSL https://raw.githubusercontent.com/eta0x31/cam-grinder/main/install.sh | sudo DISPLAY_ROTATION=270 bash
```

## Updates

When the app starts and the machine is online, it checks GitHub for a newer
release. If there is one, a dialog shows the release notes and offers to
install it. The update runs with a progress bar and a live log, and the UI
reloads into the new version when it is done. *Later* postpones it.
**Settings › Software** shows the installed version and can check and install
at any time.

An update runs the same installer as the first install, so a release can change
the whole system, including packages, boot splash, `config.txt` overlays,
services and permissions. When boot settings change, the dialog offers a
restart.

Updates are safe to interrupt and roll back:

- Each release is built in its own directory next to the running one.
  `/opt/cam-grinder/current` only switches after a successful build.
- If the new version does not start, the previous one is restored.
- Machine settings live in `/opt/cam-grinder/data` and are never touched.

From a shell: `sudo cam-grinder-update`, or run the one-liner again.

### Publishing a release

Create a GitHub release with a semantic version tag. The release notes appear
in the update dialog.

```bash
gh release create v1.1.0 --generate-notes
```

## Machine settings

All machine parameters (geometry, drives, homing, axis limits, motion
profiles, grind process, pendant timing) are edited under **Settings ›
Machine** and stored in `/opt/cam-grinder/data/config.yaml`. Every save is
kept as a version in `config-history/`, and **History** restores any of them.
Each parameter, with its default, unit and limits, is defined once in
[`ui/lib/machine/params.ts`](ui/lib/machine/params.ts).

## Development

```bash
cd ui
pnpm install
pnpm dev          # http://localhost:3000
```

On a computer without the machine hardware, the UI runs as a simulation. The
repo's [`test-cams/`](test-cams/) folder appears as a USB stick (`DEV-USB`) in
the DXF picker, and the Wi-Fi settings use a mock. Machine settings go to
`config.yaml` in the repo root (git-ignored).

`CAM_GRINDER_MOCK_UPDATE=1 pnpm dev` simulates an available update, so you can
try the update dialog.

To install the working tree on a Pi without making a release:

```bash
deploy/dev-deploy.sh <user>@<pi-address>        # sync, build, activate
deploy/dev-deploy.sh <user>@<pi-address> logs   # follow the app log
```

## Project layout

```
install.sh            Installer + updater (the one-liner target)
deploy/
  setup.sh            System setup on the Pi (packages, services, kiosk, boot, GPIO)
  kiosk.sh            Chromium kiosk launcher
  dev-deploy.sh       Install the working tree on a Pi (development)
  plymouth/, assets/  Boot splash theme and vdB logo artwork (assets/src = generator)
ui/                   Next.js app
  app/                Page + API routes (config, motion, pendant, USB, network, update)
  components/         Machine view, readout, tabs, settings, update dialog
  lib/machine/        Machine model (useMachine), motion limits, parameter registry
  lib/server/         Server side: config file, motion/pendant supervisors, updater
  server/motiond/     Step/dir daemon (C, RP1 PIO)
  server/pendant_gpio.py  Pendant inputs + worklight (libgpiod)
docs/                 Pin map and board drawings (generators in docs/src/)
tools/steptest/       Stand-alone step output test for the driver board
test-cams/            Sample cam profiles (DXF)
```

## Troubleshooting

| What | Command (on the Pi) |
|---|---|
| App log | `journalctl -u cam-grinder -f` |
| Last update log | `cat /opt/cam-grinder/data/update.log` |
| Kiosk session log | `cat ~/.cache/labwc.log` |
| Restart the app | `sudo systemctl restart cam-grinder` |
| Roll back manually | `sudo ln -sfn /opt/cam-grinder/releases/<old> /opt/cam-grinder/current && sudo systemctl restart cam-grinder` |

SSH keeps working when the kiosk fails. The original boot files are saved as
`/boot/firmware/*.cam-grinder.bak`.

## License

[MIT](LICENSE)
