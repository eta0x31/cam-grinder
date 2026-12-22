# Cam Grinder pin map (source of truth)

Hardware rev B, as built on the perfboard HAT (2026-12-02).
This file is the reference for all GPIO access (overlays, helpers, step daemon). The build drawing with every wire is
[`interface-board.html`](interface-board.html); the add-on board that drives the
ClearPath opto inputs is [`driver-board.html`](driver-board.html). Where they
disagree, this file wins.

All GPIO numbers are **BCM** numbers on the Raspberry Pi 5 (`gpiochip0`,
`pinctrl-rp1`). "Pin" means the physical 40-pin header position.

---

## 1. GPIO map

**Switch polarity (measured 2026-12-02):** the pendant's selector / multiplier
COM is on **3V3**, so these inputs use the internal **pull-down** and read
**high when active**.

| GPIO | Pin | Signal | Dir | Bias | Active level | Connected to |
|---|---|---|---|---|---|---|
| 0 | 27 | MPG enable button | in | pull-down | **high = pressed** (assumed, see §4) | pendant enable button (momentary): auto-feed play / pause, finish grind |
| 4 | 7 | `ESTOP_OK` | in | none (1 kΩ pull-down R4 on board) | **high = OK**, low = E-stop pressed or cable broken | pendant E-stop NC contact, also drives OE of both TXB0104 |
| 5 | 29 | Encoder A | in | none | quadrature | pendant A (G3) |
| 6 | 31 | Encoder B | in | none | quadrature | pendant B (G4) |
| 12 | 32 | Axis select X | in | pull-down | high = selected | pendant selector X (G5) |
| 13 | 33 | Axis select Y | in | pull-down | high = selected | pendant selector Y (G6) |
| 19 | 35 | Multiplier x1 | in | pull-down | high = selected | pendant x1 (G7) |
| 16 | 36 | Multiplier x10 | in | pull-down | high = selected | pendant x10 (G8) |
| 26 | 37 | Multiplier x100 | in | pull-down | high = selected | pendant x100 (G9) |
| 24 | 18 | X HLFB | in | pull-down | **high = motor healthy**, low = fault / position not held | ClearPath X HLFB output (wired 2026-12-21) |
| 25 | 22 | A HLFB | in | pull-down | **high = motor healthy**, low = fault / position not held | ClearPath A HLFB output (wired 2026-12-21) |
| 20 | 38 | Worklight | out | – | high = light on | BC337 base via 1 kΩ, switches LED− (G11) |
| 17 | 11 | X STEP | out | – | pulse | U1 A3 → B3 → S3 |
| 27 | 13 | X DIR | out | – | see §3 | U1 A2 → B2 → S2 |
| 22 | 15 | X EN | out | – | driver-specific, see §3 | U1 A1 → B1 → S1 |
| 10 | 19 | A STEP | out | – | pulse | U2 A3 → B3 → S4 |
| 9 | 21 | A DIR | out | – | see §3 | U2 A2 → B2 → S5 |
| 11 | 23 | A EN | out | – | driver-specific, see §3 | U2 A1 → B1 → S6 |

Power pins in use: 1 and 17 (3V3), 2 and 4 (5V), 6, 9 and 39 (GND).

Free GPIOs for later, such as the X home / end-stop switch: **GPIO21 (pin 40)**,
GPIO7 (26), GPIO8 (24), GPIO2/3 (3/5, I²C1), GPIO14/15 (8/10, UART),
GPIO18 (12), GPIO23 (16) — something is reported to be wired there already,
check before use.

### Mapping rules

- **Axis select:** X → machine **X axis**, Y → machine **A axis** (rotary). The
  machine has no Y axis. Z and 4 are not wired, so when neither line is high the
  handwheel is inactive.
- **Multiplier:** exactly one of x1/x10/x100 should read high. If none or several
  read high (switch between detents), keep the last valid value.
- **Handwheel motion** only while the axis selector is on X or Y. The enable
  button is NOT a dead-man: it is a momentary grind control (see below).
- **Enable button** (rising edge, 300 ms bounce lock-out in the UI): during the
  synchronous rotation each press toggles the automatic infeed (play / pause,
  same as the on-screen button). At final size, once the cleaning passes
  (`CLEANING_PASSES` = 3 revolutions) are done, a press finishes the grind
  (Stop & retract). Ignored otherwise.
- **Distance per detent:** `multiplier × base`, base = 0.001 mm (X) or
  0.01° (A). These are the current UI defaults in `useMpg` / `AxisReadout`.

---

## 2. Board terminals

### Green 8-pole terminal (stepper drivers, 5 V logic)

| Pos | Signal | From |
|---|---|---|
| S1 | X EN | GPIO22 via U1 |
| S2 | X DIR | GPIO27 via U1 |
| S3 | X STEP | GPIO17 via U1 |
| S4 | A STEP | GPIO10 via U2 |
| S5 | A DIR | GPIO9 via U2 |
| S6 | A EN | GPIO11 via U2 |
| S7 | GND | pin 6 |
| S8 | +5V | pin 4 |

### Grey lever terminals (pendant OT-HUWJL-993)

| Pos | Net | Pendant wire |
|---|---|---|
| G1 | 3V3 | encoder "+5V" wire (deliberately fed with 3.3 V) + E-stop contact 1 |
| G2 | GND | encoder 0V + selector COM |
| G3 / G4 | GPIO5 / GPIO6 | encoder A / B (A−, B− unused) |
| G5 / G6 | GPIO12 / GPIO13 | selector X / Y (Z, 4 unused) |
| G7 / G8 / G9 | GPIO19 / GPIO16 / GPIO26 | x1 / x10 / x100 |
| G10 / G11 | 5V via R1 / Q1 collector | worklight LED+ / LED− |
| G12 | `ESTOP_OK` (GPIO4) | E-stop contact 2 |

The enable button is wired straight to header pin 27 and is not on a grey
terminal (see §4).

### Level shifters (Adafruit TXB0104 breakout)

| Module | LV (VCCA) | HV (VCCB) | OE | A4 (unused) | Channels |
|---|---|---|---|---|---|
| U1 (X axis) | 3V3 | 5V | `ESTOP_OK` | GND | A3/B3 STEP, A2/B2 DIR, A1/B1 EN |
| U2 (A axis) | 3V3 | 5V | `ESTOP_OK` | 3V3 | A3/B3 STEP, A2/B2 DIR, A1/B1 EN |

---

## 3. Behaviour that the software must respect

- **E-stop is partly hardware.** When `ESTOP_OK` goes low, OE drops on both
  TXB0104 and all six driver outputs go high-impedance, so no step pulse reaches
  a driver. The software must still:
  - watch GPIO4 by edge interrupt, not polling;
  - on a falling edge, stop all motion immediately, abort the grind state
    machine, drop step generation, and report `estop: true` to the UI;
  - after release (rising edge), stay stopped until the operator acknowledges
    in the UI. Positions are no longer trustworthy, so homing X is required.
  - read GPIO4 at startup. If it is low, start in the E-stop state.
- **Enable polarity is driver-specific.** It is not yet known whether EN is
  active-high or active-low on the drivers in use. Make it configurable per axis
  (`enableActiveLow`). The same goes for the direction sense (`invertDir`).
- **Boot state.** Until the backend claims the lines, GPIO9–11, 17, 22 and 27
  are inputs with the Pi's default pull-down. With OE high, the TXB0104 then
  drives the driver inputs low. Claim the output lines early and set EN to
  "disabled" first.
- **Step timing.** The step rate is capped at 190 kHz (2 × 2.5 µs minimum
  pulse period in `motiond`), far beyond what user-space `gpiod` toggling can
  do — hence the RP1 PIO daemon.
- **SPI must stay off.** GPIO9/10/11 are SPI0 pins. `/boot/firmware/config.txt`
  must not contain `dtparam=spi=on`, and `deploy/setup.sh` asserts this.
- **GPIO0 is ID_SD (HAT EEPROM I²C).** The Pi 5 firmware probes GPIO0/1 for a
  HAT EEPROM at boot. Leave `dtparam=i2c_vc` off, and use only the internal
  pull-down. Holding the button during power-up may disturb the EEPROM probe;
  this is harmless because the board has no EEPROM, but don't rely on the
  button state during boot.

---

## 4. Open points (verify on the hardware)

- **Enable button, second contact:** assumed to be on 3V3 like the other
  pendant switches, so active-high with pull-down. Check with
  `gpiomon --bias=pull-down -c gpiochip0 0` while pressing.
- **Header orientation:** pin 1 is at the end next to the green terminal
  (verify with a meter: pin 1 = 3.3 V, pin 2 = 5 V).
- **Driver input type:** the TXB0104 cannot drive optocoupler inputs
  (TB6600, DM542, …). If the drivers have them, replace U1/U2 with 74AHCT125.
  The pin map stays the same.
- **Pendant LED:** if it has no built-in resistor, R1 (150 Ω) is required.

Quick bench test once the HAT is on the Pi:

```bash
gpioget --bias=pull-down -c gpiochip0 0 12 13 16 19 26 # buttons/knobs, 1 = active
gpioget -c gpiochip0 4                                  # 1 = E-stop released
gpioset -c gpiochip0 20=1                               # worklight on
sudo evtest                                             # rotary@5 -> REL_X per detent
```

---

## 5. Software that owns the pins

| Pins | Owner | Notes |
|---|---|---|
| GPIO5/6 (encoder) | kernel `rotary-encoder` overlay → `ui/lib/server/mpg.ts` | `deploy/setup.sh` adds `dtoverlay=rotary-encoder,pin_a=5,pin_b=6,relative_axis=1,steps-per-period=1` and a udev rule so libinput ignores the device. One `REL_X` ±1 per detent on `/dev/input/by-path/platform-rotary@5-event`. |
| GPIO0/4/12/13/16/19/26 (pendant inputs), GPIO24/25 (HLFB), GPIO20 (worklight) | `ui/server/pendant_gpio.py` (python3-libgpiod v2) → `ui/lib/server/pendant.ts` | Edge events + debounce (axis selector 200 ms). State is streamed on `/api/mpg`. Worklight on while the selector is on X/A, blinks while handwheel detents hit a soft limit. |
| GPIO9/10/11/17/22/27 (step/dir/enable) | `ui/server/motiond/` (C, RP1 PIO via `libpio`) → `ui/lib/server/motion.ts` | One PIO state machine plays a timed pin-state stream for both axes. Setpoints are buffered for `bufferMs`, interpolated, limited to the hard axis limits and replayed hardware-timed. |

**E-stop.** *Soft* (on-screen button): all motion stops, drivers stay powered,
positions are kept, reset on screen. *Hard* (pendant, GPIO4 low): also shown on
screen but cannot be reset there; drivers lose power, so X is un-homed and A
un-zeroed. Releasing the button clears it and jumps to the setup tab.

**Motor error (HLFB).** Monitored only while the cam turns synchronously. A
low HLFB line, or a drop that is already over (the helper counts falling
edges), stops everything like a soft E-stop and shows *MOTOR ERROR* with the
axis. If the line is back high, *Reset* continues (positions kept). If it stays
low, the drive is in shutdown: *Disable … drive & re-home* toggles EN off
(X stays off until *Home X*, A is re-enabled after 0.5 s) and the axis has to be
homed / zeroed again. The HLFB inputs have no debounce.

**Enable policy.** A is enabled at start, disabled while the hardware E-stop is
pressed and re-enabled on release. X stays disabled until *Home X*: EN goes
active, the ClearPath homes on its own and no steps are sent until its HLFB
reports the end of homing. Observed sequence: EN off -> HLFB low; EN on -> HLFB
high while the motor runs to the hard stop; homing done -> a short HLFB LOW
pulse, then high again. Homing counts as done at the first HLFB drop after EN
is on and HLFB was high, once HLFB is high again (drop counter of the pendant
helper, so a short pulse is not missed) (`lib/server/motion.ts`). Re-homing toggles EN off for 0.3 s first. There is no
time-out; a homing that never finishes is ended with the E-stop. X then stays
enabled.

The pin numbers are compiled into `motiond.c` and `pendant_gpio.py`; they are
deliberately not part of `config.yaml`.
