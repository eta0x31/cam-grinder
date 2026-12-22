"use client";

import { useEffect, useRef, useSyncExternalStore } from "react";

/**
 * Client side of the MPG pendant. ONE shared EventSource (`/api/mpg`) carries
 * the encoder detents and the pendant switch state (axis selector, multiplier,
 * E-stop); `useMpg` subscribes to the detents, `usePendant` to the switch state.
 * EventSource reconnects by itself if the server restarts.
 */

export type PendantAxis = "X" | "A" | null;
export type PendantMultiplier = 1 | 10 | 100;

export interface PendantInfo {
  /** Encoder input device found. */
  encoderConnected: boolean;
  /** Pendant switches are read from GPIO (or simulated in dev). */
  present: boolean;
  simulated: boolean;
  axis: PendantAxis;
  multiplier: PendantMultiplier;
  /** E-stop circuit closed. false = hardware E-stop pressed / cable broken. */
  estopOk: boolean;
  /** Enable (momentary) button currently held. */
  enable: boolean;
  /** ClearPath HLFB: true = motor healthy. */
  hlfbX: boolean;
  hlfbA: boolean;
  /** Falling HLFB edges since the helper started (short drops included). */
  hlfbXDrops: number;
  hlfbADrops: number;
  /** Worklight command: off / on / blink. */
  light: "off" | "on" | "blink";
}

const INITIAL: PendantInfo = {
  encoderConnected: false,
  present: false,
  simulated: false,
  axis: null,
  multiplier: 1,
  estopOk: true,
  enable: false,
  hlfbX: true,
  hlfbA: true,
  hlfbXDrops: 0,
  hlfbADrops: 0,
  light: "off",
};

/** Step/dir daemon state (see lib/server/motion.ts). */
export interface MotionInfo {
  /** Real step output running: stream setpoints, use real homing. */
  present: boolean;
  xEnabled: boolean;
  aEnabled: boolean;
  homing: boolean;
  estop: boolean;
  halted: boolean;
  depthMs: number;
  starved: number;
  /** Motor test (Settings > Motor test), see lib/server/motion.ts. */
  test: MotorTestInfo;
}

export interface MotorTestInfo {
  armed: boolean;
  /** Enable held + no E-stop: step pulses are going out. */
  running: boolean;
  /** Live signed step rates (Hz), ramped by the daemon. */
  xHz: number;
  aHz: number;
}

const TEST_INITIAL: MotorTestInfo = { armed: false, running: false, xHz: 0, aHz: 0 };

export type MotionEvent =
  | { event: "homed"; axis: "x" }
  | { event: "halted"; x: number; a: number };

const MOTION_INITIAL: MotionInfo = {
  present: false,
  xEnabled: false,
  aEnabled: false,
  homing: false,
  estop: false,
  halted: false,
  depthMs: 0,
  starved: 0,
  test: TEST_INITIAL,
};

let motion: MotionInfo = MOTION_INITIAL;
const motionListeners = new Set<() => void>();
const motionEventListeners = new Set<(e: MotionEvent) => void>();

function setMotion(next: MotionInfo) {
  const m = motion;
  if (
    m.present === next.present &&
    m.xEnabled === next.xEnabled &&
    m.aEnabled === next.aEnabled &&
    m.homing === next.homing &&
    m.estop === next.estop &&
    m.halted === next.halted &&
    m.starved === next.starved &&
    Math.abs(m.depthMs - next.depthMs) < 5 &&
    m.test.armed === next.test.armed &&
    m.test.running === next.test.running &&
    m.test.xHz === next.test.xHz &&
    m.test.aHz === next.test.aHz
  ) {
    return; // status arrives at 10 Hz; only re-render on real changes
  }
  motion = next;
  for (const fn of motionListeners) fn();
}

let info: PendantInfo = INITIAL;
let source: EventSource | null = null;
let users = 0;
const infoListeners = new Set<() => void>();
const deltaListeners = new Set<(detents: number) => void>();
/**
 * Exclusive handwheel owner (e.g. the motor test page). While set, detents go
 * ONLY to it — the machine readout must not jog the axes at the same time.
 */
let deltaCapture: ((detents: number) => void) | null = null;

function setInfo(patch: Partial<PendantInfo>) {
  info = { ...info, ...patch };
  for (const fn of infoListeners) fn();
}

function acquire() {
  users++;
  if (source) return;
  const es = new EventSource("/api/mpg");
  source = es;
  es.onmessage = (ev) => {
    let msg: { type?: string; [k: string]: unknown };
    try {
      msg = JSON.parse(ev.data);
    } catch {
      return; // ignore malformed message
    }
    if (msg.type === "delta" && typeof msg.delta === "number") {
      if (deltaCapture) deltaCapture(msg.delta);
      else for (const fn of deltaListeners) fn(msg.delta);
    } else if (msg.type === "status") {
      setInfo({ encoderConnected: msg.connected === true });
    } else if (msg.type === "motion") {
      const m = msg.motion as Partial<MotionInfo>;
      setMotion({
        present: m.present === true,
        xEnabled: m.xEnabled === true,
        aEnabled: m.aEnabled === true,
        homing: m.homing === true,
        estop: m.estop === true,
        halted: m.halted === true,
        depthMs: Number(m.depthMs) || 0,
        starved: Number(m.starved) || 0,
        test: {
          armed: m.test?.armed === true,
          running: m.test?.running === true,
          xHz: Number(m.test?.xHz) || 0,
          aHz: Number(m.test?.aHz) || 0,
        },
      });
    } else if (msg.type === "motionEvent") {
      const e = msg.event as MotionEvent;
      for (const fn of motionEventListeners) fn(e);
    } else if (msg.type === "pendant") {
      const p = msg.pendant as Partial<PendantInfo>;
      setInfo({
        present: p.present === true,
        simulated: p.simulated === true,
        axis: p.axis === "X" || p.axis === "A" ? p.axis : null,
        multiplier: p.multiplier === 10 || p.multiplier === 100 ? p.multiplier : 1,
        estopOk: p.estopOk !== false,
        enable: p.enable === true,
        hlfbX: p.hlfbX !== false,
        hlfbA: p.hlfbA !== false,
        hlfbXDrops: Number(p.hlfbXDrops) || 0,
        hlfbADrops: Number(p.hlfbADrops) || 0,
        light: p.light === "on" || p.light === "blink" ? p.light : "off",
      });
    }
  };
  // While disconnected the switch state is unknown: report the pendant absent
  // (the hardware E-stop still cuts the drivers on its own).
  // The step output keeps running server-side, but without the stream the UI
  // cannot know its state: fall back to "absent" until it reconnects.
  es.onerror = () => {
    setInfo({ encoderConnected: false, present: false, enable: false });
    setMotion(MOTION_INITIAL);
  };
}

function release() {
  users--;
  if (users > 0 || !source) return;
  source.close();
  source = null;
  info = INITIAL;
  motion = MOTION_INITIAL;
}

/** Pendant switch state (axis, multiplier, E-stop, worklight). */
export function usePendant(): PendantInfo {
  useEffect(() => {
    acquire();
    return release;
  }, []);
  return useSyncExternalStore(
    (fn) => {
      infoListeners.add(fn);
      return () => infoListeners.delete(fn);
    },
    () => info,
    () => INITIAL,
  );
}

/**
 * Subscribe to handwheel detents: `onDelta` gets the signed number of detents
 * turned since the last event.
 */
export function useMpg(onDelta: (detents: number) => void): void {
  const cb = useRef(onDelta);
  useEffect(() => {
    cb.current = onDelta;
  });
  useEffect(() => {
    acquire();
    const fn = (d: number) => cb.current(d);
    deltaListeners.add(fn);
    return () => {
      deltaListeners.delete(fn);
      release();
    };
  }, []);
}

/**
 * Like {@link useMpg}, but takes the handwheel EXCLUSIVELY while `active`: all
 * other `useMpg` subscribers get no detents meanwhile.
 */
export function useMpgCapture(active: boolean, onDelta: (detents: number) => void): void {
  const cb = useRef(onDelta);
  useEffect(() => {
    cb.current = onDelta;
  });
  useEffect(() => {
    if (!active) return;
    acquire();
    const fn = (d: number) => cb.current(d);
    deltaCapture = fn;
    return () => {
      if (deltaCapture === fn) deltaCapture = null;
      release();
    };
  }, [active]);
}

let lastLimitPost = 0;
/**
 * Tell the server a handwheel detent was blocked by a soft limit, so the
 * worklight blinks. Throttled — the server keeps blinking for a moment anyway.
 */
export function reportLimitHit() {
  const now = performance.now();
  if (now - lastLimitPost < 150) return;
  lastLimitPost = now;
  void fetch("/api/pendant", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "limit" }),
  }).catch(() => {});
}

/**
 * Tell the server whether a soft / motor-error E-stop is latched: the worklight
 * ("machine can be moved") is off while it is.
 */
export function reportMachineLocked(locked: boolean) {
  void fetch("/api/pendant", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "lock", locked }),
  }).catch(() => {});
}

/** Dev only: fake the pendant switches while no hardware is connected. */
export function simulatePendant(patch: {
  axis?: PendantAxis;
  multiplier?: PendantMultiplier;
  estopOk?: boolean;
  enable?: boolean;
  hlfbX?: boolean;
  hlfbA?: boolean;
}) {
  void fetch("/api/pendant", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "simulate", ...patch }),
  }).catch(() => {});
}

/** Step/dir daemon state; `onEvent` gets homed / halted events. */
export function useMotion(onEvent?: (e: MotionEvent) => void): MotionInfo {
  const cb = useRef(onEvent);
  useEffect(() => {
    cb.current = onEvent;
  });
  useEffect(() => {
    acquire();
    const fn = (e: MotionEvent) => cb.current?.(e);
    motionEventListeners.add(fn);
    return () => {
      motionEventListeners.delete(fn);
      release();
    };
  }, []);
  return useSyncExternalStore(
    (fn) => {
      motionListeners.add(fn);
      return () => motionListeners.delete(fn);
    },
    () => motion,
    () => MOTION_INITIAL,
  );
}

/** Send a motion command or a batch of setpoints to the step daemon. */
export function postMotion(
  body:
    | { cmd: "homeX" | "halt" | "resume" }
    | { cmd: "resetDrive"; axis: "x" | "a" }
    | { sp: [number, number, number][] }
    | { test: { armed: boolean; xHz: number; aHz: number } }
    | { limits: { axis: "x" | "a"; speed?: number; accel?: number; reset?: boolean } },
): Promise<void> {
  return fetch("/api/motion", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    keepalive: true,
  })
    .then(() => {})
    .catch(() => {});
}
