#!/usr/bin/env python3
"""
Driver-board frequency test: set the STEP frequency of BOTH axes with the MPG.

  handwheel        +/- one step per detent
  x1 / x10 / x100  step = 100 Hz / 1 kHz / 10 kHz
  Enable button    pause / resume the pulses
  E-stop           pulses off while pressed
  terminal         type a number + Enter to jump to that frequency (Hz),
                   "0" = off, "q" = quit

Pulses come from ./sqgen (RP1 PIO, 2.5 us pulse width like motiond).
The worklight is on while pulses are being output. Run via ./run.sh, which
stops the cam-grinder service first (it owns the PIO + pendant lines).
"""

import os
import select
import struct
import subprocess
import sys
import time
from datetime import timedelta

import gpiod
from gpiod.line import Bias, Direction, Edge, Value

CHIP = "/dev/gpiochip0"
MPG_ENABLE, ESTOP_OK, MULT_1, MULT_10, MULT_100, WORKLIGHT = 0, 4, 19, 16, 26, 20
STEP_HZ = {1: 100, 10: 1000, 100: 10000}
MAX_HZ = 200_000  # motiond's limit: minimum period = 2 x 2.5 us
START_HZ = 1000

INPUT_DIR = "/dev/input/by-path"
EVENT = struct.Struct("llHHi")  # struct input_event (64-bit)
EV_REL, REL_X = 0x02, 0x00

HERE = os.path.dirname(os.path.abspath(__file__))


def find_encoder():
    for name in sorted(os.listdir(INPUT_DIR)):
        if name.startswith("platform-rotary@") and name.endswith("-event"):
            return os.path.join(INPUT_DIR, name)
    sys.exit("handwheel input device not found (rotary-encoder overlay?)")


def main():
    gen = subprocess.Popen(
        [os.path.join(HERE, "sqgen")], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, bufsize=1
    )
    ready = gen.stdout.readline().split()
    if not ready or ready[0] != "ready":
        sys.exit(f"sqgen failed: {' '.join(ready)}")
    print(f"PIO tick {float(ready[1]) / 1e6:.0f} MHz, pulse width {ready[2]} us, max {MAX_HZ} Hz")

    inputs = gpiod.request_lines(
        CHIP,
        consumer="steptest",
        config={
            (MPG_ENABLE, MULT_1, MULT_10, MULT_100, ESTOP_OK): gpiod.LineSettings(
                direction=Direction.INPUT,
                bias=Bias.PULL_DOWN,
                edge_detection=Edge.BOTH,
                debounce_period=timedelta(milliseconds=5),
            )
        },
    )
    light = gpiod.request_lines(
        CHIP,
        consumer="steptest-light",
        config={WORKLIGHT: gpiod.LineSettings(direction=Direction.OUTPUT, output_value=Value.INACTIVE)},
    )
    enc = os.open(find_encoder(), os.O_RDONLY | os.O_NONBLOCK)

    def active(pin):
        return inputs.get_value(pin) == Value.ACTIVE

    freq = START_HZ
    paused = False
    mult = 1
    enable_was = active(MPG_ENABLE)
    sent = None
    actual = (0.0, 0.0)

    def update():
        nonlocal sent, actual, mult
        mults = [m for m, p in ((1, MULT_1), (10, MULT_10), (100, MULT_100)) if active(p)]
        if len(mults) == 1:
            mult = mults[0]
        estop_ok = active(ESTOP_OK)
        out = freq if (estop_ok and not paused) else 0
        if out != sent:
            gen.stdin.write(f"f {out}\n")
            reply = gen.stdout.readline().split()
            actual = (float(reply[1]), float(reply[2])) if reply and reply[0] == "ok" else (0.0, 0.0)
            sent = out
            light.set_value(WORKLIGHT, Value.ACTIVE if out else Value.INACTIVE)
        state = "E-STOP" if not estop_ok else "PAUSED" if paused else "RUNNING" if freq else "OFF"
        shown = f"{actual[0]:>10,.1f} Hz  period {actual[1]:>9.2f} us" if sent else f"{freq:>10,} Hz  (not output)"
        sys.stdout.write(f"\r  {shown}   step {STEP_HZ[mult]:>4} Hz   {state:<8}  > ")
        sys.stdout.flush()

    update()
    try:
        while True:
            ready_fds, _, _ = select.select([enc, inputs.fd, sys.stdin], [], [])
            if enc in ready_fds:
                data = os.read(enc, EVENT.size * 64)
                for i in range(0, len(data) - EVENT.size + 1, EVENT.size):
                    _, _, typ, code, value = EVENT.unpack_from(data, i)
                    if typ == EV_REL and code == REL_X:
                        freq = max(0, min(MAX_HZ, freq + value * STEP_HZ[mult]))
            if inputs.fd in ready_fds:
                inputs.read_edge_events()
                now = active(MPG_ENABLE)
                if now and not enable_was:
                    paused = not paused
                enable_was = now
            if sys.stdin in ready_fds:
                line = sys.stdin.readline()
                if not line or line.strip().lower() == "q":
                    break
                try:
                    freq = max(0, min(MAX_HZ, int(float(line.strip().replace(",", "")))))
                    paused = False
                except ValueError:
                    pass
            update()
    except KeyboardInterrupt:
        pass
    finally:
        light.set_value(WORKLIGHT, Value.INACTIVE)
        try:
            gen.stdin.write("q\n")
            gen.stdin.flush()
            gen.wait(timeout=2)
        except Exception:  # noqa: BLE001
            gen.kill()
        print("\nstopped")


if __name__ == "__main__":
    main()
