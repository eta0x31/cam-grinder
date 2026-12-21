#!/usr/bin/env python3
"""
Pendant + worklight GPIO helper for the Cam Grinder UI server.

Started (and restarted) by ui/lib/server/pendant.ts. It owns the GPIO lines of
the MPG pendant (except the encoder, which the kernel `rotary-encoder` overlay
decodes) and the worklight output. Pin map: docs/pinout.md.

Protocol (one JSON object / command per line):

  stdout  {"type":"state","axis":"X"|"A"|null,"mult":1|10|100,
           "enable":bool,"estopOk":bool,
           "hlfbX":bool,"hlfbA":bool,          ClearPath HLFB, high = healthy
           "hlfbXDrops":n,"hlfbADrops":n}     filtered high->low transitions
                                              counted since start (a short drop
                                              is never lost, even if the line is
                                              back high when the state is read)
                                              on start and on every change
          {"type":"error","message":"..."}    fatal, followed by exit(1)
  stdin   light off | light on | light blink   (blink = ~1.7 Hz until changed)

Uses the libgpiod v2 Python bindings (Debian package python3-libgpiod).
"""

import json
import os
import select
import sys
import time
from datetime import timedelta

CHIP = os.environ.get("CAM_GRINDER_GPIOCHIP", "/dev/gpiochip0")

# BCM numbers, see docs/pinout.md.
# The pendant switch COM is on 3V3: every switch input is pulled DOWN and reads
# HIGH when its switch is active (measured on the hardware, 2026-12-02).
MPG_ENABLE = 0  # pull-down, high = pressed
ESTOP_OK = 4  # pull-down (internal + R4), high = OK
SELECT_X = 12  # pull-down, high = selected
SELECT_Y = 13  # pendant "Y" drives the A axis
MULT_1 = 19
MULT_10 = 16
MULT_100 = 26
WORKLIGHT = 20  # output, high = on
# ClearPath HLFB outputs: high = motor healthy, low = fault / position not held.
# Pulled down, so a broken wire or an unpowered drive reads as a fault.
HLFB_X = 24
HLFB_A = 25
HLFB_INPUTS = (HLFB_X, HLFB_A)
# The HLFB lines are SAMPLED, not edge-triggered: noise spikes on the cables
# (measured: ~85 000 sub-microsecond spikes/s while the drives run) kept one CPU
# core busy with GPIO interrupts. A level only counts once it has been stable
# for HLFB_FILTER_SAMPLES consecutive samples (1 ms apart -> a real fault must
# last >= ~5 ms to be seen; noise spikes are ignored).
HLFB_POLL_S = 0.001
HLFB_FILTER_SAMPLES = int(os.environ.get("CAM_GRINDER_HLFB_FILTER_SAMPLES", "5"))
# Changes of ONLY the HLFB fields are reported at most this often (the drop
# counters keep counting in between); E-stop and switch changes always go out
# immediately.
HLFB_PUBLISH_MIN_S = 0.02

SWITCH_INPUTS = (MPG_ENABLE, SELECT_X, SELECT_Y, MULT_1, MULT_10, MULT_100)
# Timing from the machine config (Settings > Machine), passed in by pendant.ts.
BLINK_HALF_PERIOD_S = float(os.environ.get("CAM_GRINDER_BLINK_HALF_PERIOD_S", "0.3"))
# The axis selector passes through "no position" (OFF) between X and Y: a new
# axis is only reported once it has been stable this long.
AXIS_DEBOUNCE_S = float(os.environ.get("CAM_GRINDER_AXIS_DEBOUNCE_S", "0.2"))


def out(obj):
    sys.stdout.write(json.dumps(obj) + "\n")
    sys.stdout.flush()


def fail(message):
    out({"type": "error", "message": message})
    sys.exit(1)


try:
    import gpiod
    from gpiod.line import Bias, Direction, Edge, Value
except Exception as exc:  # noqa: BLE001 - report any import problem
    fail(f"python gpiod (libgpiod v2) not available: {exc}")


def input_settings(bias, debounce_ms):
    kwargs = dict(direction=Direction.INPUT, bias=bias, edge_detection=Edge.BOTH)
    if debounce_ms:
        kwargs["debounce_period"] = timedelta(milliseconds=debounce_ms)
    return gpiod.LineSettings(**kwargs)


def request_inputs(debounce):
    return gpiod.request_lines(
        CHIP,
        consumer="cam-grinder-pendant",
        config={
            SWITCH_INPUTS: input_settings(Bias.PULL_DOWN, 5 if debounce else 0),
            # Internal pull-down in addition to R4: an open E-stop circuit
            # (pressed / cable broken) must read low.
            ESTOP_OK: input_settings(Bias.PULL_DOWN, 2 if debounce else 0),
            # Sampled (see HLFB_POLL_S): no edge interrupts at all.
            HLFB_INPUTS: gpiod.LineSettings(direction=Direction.INPUT, bias=Bias.PULL_DOWN),
        },
    )


def main():
    try:
        try:
            inputs = request_inputs(debounce=True)
        except OSError:
            # Debounce not supported by this kernel / chip: run without it.
            inputs = request_inputs(debounce=False)
        light = gpiod.request_lines(
            CHIP,
            consumer="cam-grinder-worklight",
            config={
                WORKLIGHT: gpiod.LineSettings(
                    direction=Direction.OUTPUT, output_value=Value.INACTIVE
                )
            },
        )
    except Exception as exc:  # noqa: BLE001
        fail(f"cannot request GPIO lines on {CHIP}: {exc}")

    last_mult = 1
    hlfb_drops = {HLFB_X: 0, HLFB_A: 0}
    # Filtered level (True = healthy) and how many samples disagreed in a row.
    hlfb_level = {}
    hlfb_streak = {HLFB_X: 0, HLFB_A: 0}
    next_poll = time.monotonic()

    def poll_hlfb():
        """Sample the HLFB lines; True if a filtered level changed."""
        changed = False
        for off in HLFB_INPUTS:
            raw = inputs.get_value(off) == Value.ACTIVE
            if off not in hlfb_level:
                hlfb_level[off] = raw  # start-up: take it as is
                continue
            if raw == hlfb_level[off]:
                hlfb_streak[off] = 0
                continue
            hlfb_streak[off] += 1
            if hlfb_streak[off] >= HLFB_FILTER_SAMPLES:
                hlfb_level[off] = raw
                hlfb_streak[off] = 0
                if not raw:
                    hlfb_drops[off] += 1
                changed = True
        return changed

    poll_hlfb()
    last_state = None
    # Debounced axis selector: reported value, and a candidate waiting to settle.
    axis = None
    axis_initialized = False
    pending_axis = None
    pending_deadline = None

    def active(offset):
        return inputs.get_value(offset) == Value.ACTIVE

    def read_axis():
        sel_x, sel_y = active(SELECT_X), active(SELECT_Y)
        return "X" if sel_x and not sel_y else "A" if sel_y and not sel_x else None

    def update_axis():
        """Debounce the selector: take a new position once stable for 200 ms."""
        nonlocal axis, axis_initialized, pending_axis, pending_deadline
        raw = read_axis()
        now = time.monotonic()
        if not axis_initialized:
            axis, axis_initialized = raw, True  # start-up: no delay
        elif raw == axis:
            pending_deadline = None  # bounced back: nothing changed
        elif pending_deadline is None or raw != pending_axis:
            pending_axis, pending_deadline = raw, now + AXIS_DEBOUNCE_S
        elif now >= pending_deadline:
            axis, pending_deadline = raw, None

    def read_state():
        nonlocal last_mult
        update_axis()
        mults = [m for m, off in ((1, MULT_1), (10, MULT_10), (100, MULT_100)) if active(off)]
        # Between detents none (or several) may read active: keep the last value.
        if len(mults) == 1:
            last_mult = mults[0]
        return {
            "type": "state",
            "axis": axis,
            "mult": last_mult,
            "enable": active(MPG_ENABLE),
            "estopOk": inputs.get_value(ESTOP_OK) == Value.ACTIVE,
            "hlfbX": hlfb_level[HLFB_X],
            "hlfbA": hlfb_level[HLFB_A],
            "hlfbXDrops": hlfb_drops[HLFB_X],
            "hlfbADrops": hlfb_drops[HLFB_A],
        }

    last_publish = 0.0
    publish_deadline = None

    def publish():
        nonlocal last_state, last_publish, publish_deadline
        state = read_state()
        if state == last_state:
            publish_deadline = None
            return
        now = time.monotonic()
        hlfb_only = last_state is not None and all(
            state[k] == last_state[k] for k in state if not k.startswith("hlfb")
        )
        if hlfb_only and now - last_publish < HLFB_PUBLISH_MIN_S:
            publish_deadline = last_publish + HLFB_PUBLISH_MIN_S
            return
        last_state, last_publish, publish_deadline = state, now, None
        out(state)

    light_mode = "off"
    light_on = False
    next_toggle = 0.0

    def set_light(on):
        nonlocal light_on
        light_on = on
        light.set_value(WORKLIGHT, Value.ACTIVE if on else Value.INACTIVE)

    publish()
    stdin_fd = sys.stdin.fileno()
    stdin_buf = b""

    while True:
        deadlines = [next_poll]
        if light_mode == "blink":
            deadlines.append(next_toggle)
        if pending_deadline is not None:
            deadlines.append(pending_deadline)
        if publish_deadline is not None:
            deadlines.append(publish_deadline)
        timeout = max(0.0, min(deadlines) - time.monotonic()) if deadlines else None
        ready, _, _ = select.select([inputs.fd, stdin_fd], [], [], timeout)

        if inputs.fd in ready:
            inputs.read_edge_events()  # drain; state is re-read below
            publish()

        if stdin_fd in ready:
            chunk = os.read(stdin_fd, 4096)
            if not chunk:
                set_light(False)
                return  # parent went away
            stdin_buf += chunk
            while b"\n" in stdin_buf:
                line, stdin_buf = stdin_buf.split(b"\n", 1)
                cmd = line.decode(errors="ignore").split()
                if len(cmd) == 2 and cmd[0] == "light" and cmd[1] in ("off", "on", "blink"):
                    if cmd[1] != light_mode:
                        light_mode = cmd[1]
                        if light_mode == "blink":
                            set_light(not light_on)
                            next_toggle = time.monotonic() + BLINK_HALF_PERIOD_S
                        else:
                            set_light(light_mode == "on")

        if pending_deadline is not None and time.monotonic() >= pending_deadline:
            publish()  # axis selector settled

        now = time.monotonic()
        if now >= next_poll:
            # Every ~1 ms; after a stall no catch-up burst.
            next_poll = now + HLFB_POLL_S
            if poll_hlfb():
                publish()

        if publish_deadline is not None and time.monotonic() >= publish_deadline:
            publish()  # throttled HLFB change

        if light_mode == "blink" and time.monotonic() >= next_toggle:
            set_light(not light_on)
            next_toggle = time.monotonic() + BLINK_HALF_PERIOD_S


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        pass
