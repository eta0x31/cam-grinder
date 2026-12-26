"use client";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { CamProfile } from "@/lib/profile";
import { wheelContact } from "@/lib/toolpath/envelope";
import type { GrindSettings, MachineConfig } from "@/lib/types";
import { type MotionEvent, postMotion, useMotion } from "@/lib/useMpg";
import {
  approachVelocity,
  type CcsPlan,
  ccsConstMax,
  deriveLimits,
  type DerivedLimits,
  type Kinematics,
  planCcs,
  sampleRevolution,
  stepToward,
  syncDemand,
  type SyncDemand,
  syncMaxRpm,
} from "./motion";
import { defaultConfig } from "./params";

/**
 * Machine controller (motion model + mock).
 *
 * Real hardware: when the step daemon runs (`useMotion().present`, see
 * lib/server/motion.ts), every frame's X/A position is streamed to it as a
 * timestamped setpoint; the daemon buffers ~100 ms and replays it
 * hardware-timed on the RP1 PIO. The stream is in MOTOR coordinates
 * (UI position + an offset per axis), so re-zeroing A or homing X shifts the
 * offset instead of moving a motor. X homing is real: the ClearPath drive homes
 * itself when it is first enabled. Without the daemon (dev Mac) everything
 * below runs as a pure simulation.
 *
 * This hook simulates the CNC cam grinder so the whole workflow can be driven
 * from the browser without hardware. Everything that would be a real-time
 * command to the Rust/GPIO backend (home, jog, rotate, feed, retract) is
 * modeled here as an animated state machine. When the hardware backend exists,
 * the ACTIONS below become thin wrappers that stream commands to it and the
 * physics/`draw` loop is replaced by live position feedback — the component API
 * (state + actions) stays the same.
 *
 * Coordinate system
 * -----------------
 *  - X (mm): wheel-CENTER distance from the cam rotation center. X = 0 is the
 *    "real zero" (wheel rotation axis directly over the cam rotation axis).
 *    Positive X moves the wheel AWAY from the cam.
 *  - A (deg): cam rotation angle. Positive is forward rotation.
 *  - The end stop sits `xEndStopMm` (config) away from the real zero; homing
 *    drives into it and thereby establishes the X coordinate.
 *
 * Speeds and accelerations
 * ------------------------
 * All axis motion is limited by the per-axis max speed / acceleration from the
 * machine config, scaled by the motion profile of the kind of move (program,
 * jog buttons, handwheel, grind rotation) — see `motion.ts`. Point-to-point
 * moves run trapezoidal profiles; released jogs decelerate instead of stopping
 * dead. EVERY move has an acceleration and a deceleration ramp — including the
 * approach to the grind position, Feed X / typed material offsets (they move
 * the synchronized X axis) and a stop in the middle of a move; only the
 * E-stops (soft, hard, motor error) stop dead. The X axis is NOT acceleration-limited while it is synchronized to the
 * rotating cam: there the profile dictates X — instead the ROTATION SPEED is
 * capped so the profile can never demand more X speed / acceleration than the
 * axis limits allow (`syncMaxRpm`), and the live graph shows the actual X speed
 * and acceleration the grind demands.
 */

/**
 * Machine geometry and grind-process parameters (end stop, X soft limits,
 * approach / retract speeds, finishing allowance, start-up rpm) come from the
 * machine config (Settings > Machine, lib/machine/params.ts); these factory
 * defaults apply until it is loaded.
 *
 * The grind runs in two phases for an even finish:
 *  1) Roughing: a flat "floor" descends at (at most) the infeed rate, leaving a
 *     UNIFORM finishing allowance over the whole cam — the wheel stays that far
 *     off the nose instead of over-grinding it.
 *  2) Finishing: once the whole cam is at the uniform allowance, the wheel
 *     follows the profile and removes it evenly down to final size.
 * Stop & retract: (1) the cam keeps turning for `retractLiftSec` while the
 * wheel is lifted `retractLiftMm` off the ground surface along an S-curve,
 * staying SYNCHRONIZED (the nose can never run into it) — but X only ever
 * moves OUT: it follows the rising profile and holds where it falls away,
 * (2) the cam brakes as hard as the A axis — and the still-synchronized X
 * axis — allow (X still only moving out), (3) X moves linearly with the
 * program profile to the park position `parkClearanceMm` before the end stop
 * — X stays homed, the next cam can start right away, (4) the cam turns back
 * to exactly A 0 (shortest way) with the A program profile. At rotation start
 * the wheel travels to the synchronized position with the same X program
 * profile (trapezoidal: ramp up, cruise, ramp down) and locks on once there.
 * A stop while X is still moving IN (approach, Feed X, falling flank) first
 * brakes that motion at the program deceleration.
 *
 * Optional pause before finishing (`grind.pauseBeforeFinish`): the auto feed
 * pauses exactly at the finishing allowance so the operator can set rpm /
 * infeed for the finishing cut, then resumes it.
 */
const FALLBACK_CONFIG = defaultConfig();

/**
 * Where X parks after Stop & retract: `parkClearanceMm` in front of the end
 * stop (never below the minimum position). Returning exactly onto the homing
 * stop lets the drive press against it and fault, which loses the reference.
 */
function parkX(c: MachineConfig): number {
  return Math.max(c.xMinMm, c.xEndStopMm - c.grind.parkClearanceMm);
}
/** The live machine config, or the factory defaults until it is loaded. */
const cfgOf = (ref: { current: MachineConfig | null }) => ref.current ?? FALLBACK_CONFIG;
/** Smoothing time constants of the displayed X speed / acceleration (s). */
const VEL_TAU_S = 0.03;
const ACCEL_TAU_S = 0.08;
const DEG = Math.PI / 180;
/** Retract brake: fraction of the hard A / X acceleration limits it may use. */
const BRAKE_MARGIN = 0.9;
/** Wheel-to-stock gap (mm) below which the contact marker shows "touching". */
const CONTACT_TOLERANCE_MM = 0.02;

export type Axis = "x" | "a";
/** What a manual nudge moves: an axis, or the grind approach offset. */
export type NudgeTarget = Axis | "feed";
/** Where a manual nudge comes from — selects the motion profile it runs with. */
export type NudgeSource = "jog" | "handwheel";
/**
 * Soft = on-screen E-stop, hard = pendant E-stop (drivers lose power),
 * motor = a ClearPath reported a fault (HLFB low) during the synchronous grind.
 */
export type EstopKind = "soft" | "hard" | "motor";

/** Axes whose drive reported a fault (motor error E-stop). */
export interface MotorFault {
  x: boolean;
  a: boolean;
}

/**
 * Cam rotation direction during the grind, as seen in the machine view:
 * "ccw" = positive A, "cw" = negative A.
 */
export type RotationDir = "cw" | "ccw";

const ROTATION_DIR_KEY = "cam-grinder.rotationDir";

function loadRotationDir(): RotationDir {
  try {
    return localStorage.getItem(ROTATION_DIR_KEY) === "cw" ? "cw" : "ccw";
  } catch {
    return "ccw";
  }
}

/**
 * How the cam rotation speed is controlled during the grind:
 *  - "cr":  constant rotation — the cam turns at the set rpm.
 *  - "ccs": constant cutting speed — the operator sets the cutting speed
 *           (mm/s) instead of the rpm; the cam slows down where the wheel's
 *           contact point races along the profile (flanks) and speeds up where
 *           it creeps (nose), within the A and X limits (see planCcs).
 */
export type SpeedMode = "cr" | "ccs";

const SPEED_MODE_KEY = "cam-grinder.speedMode";

function loadSpeedMode(): SpeedMode {
  try {
    return localStorage.getItem(SPEED_MODE_KEY) === "ccs" ? "ccs" : "cr";
  } catch {
    return "cr";
  }
}

export interface AccelTestParams {
  axis: Axis;
  /** The two taught positions (X mm, A deg unwrapped). */
  a: number;
  b: number;
  /** mm/s (X) or deg/s (A). */
  speed: number;
  /** mm/s² (X) or deg/s² (A). */
  accel: number;
  run: boolean;
}

/**
 * What the visualization is framed around:
 *  - "setup": show the wheel and the dressing diamond (X-axis setup / dressing).
 *  - "cam":   frame the cam large in the center; the wheel may be clipped.
 */
export type ViewFocus = "setup" | "cam";

/** What limits the grind rotation speed (see `MachineState.rpmLimit`). */
export type RpmLimit =
  | "rotation"
  | "x-speed"
  | "x-step-rate"
  | "x-accel";

/** Reactive snapshot of the machine, mirrored from the physics refs. */
export interface MachineState {
  /** Wheel-center X position (mm from real zero). */
  xMm: number;
  /** Cam rotation angle (deg, normalized 0..360). */
  aDeg: number;
  /** X move-to-target in progress (homing / retracting / typed position). */
  moving: boolean;
  /** A move-to-target in progress (travelling to a typed-in angle). */
  aMoving: boolean;
  /** X axis has been homed against the end stop. */
  homed: boolean;
  /** Measured grinding-wheel radius (mm), null until dressed & calculated. */
  wheelRadiusMm: number | null;
  /** A axis zero has been set. */
  aZeroed: boolean;
  /** Cam is rotating. */
  rotating: boolean;
  /**
   * The approach is confirmed and the grind is in the auto-feed stage (the
   * infeed itself may be paused — see {@link autoFeed}).
   */
  autoFeedStage: boolean;
  /** Automatic infeed is engaged (running, not paused). */
  autoFeed: boolean;
  /** Remaining approach offset above final dimension (mm). 0 = final size. */
  offsetMm: number;
  /** Final dimension reached (offset hit 0). */
  atFinalSize: boolean;
  /**
   * The auto feed paused itself at the finishing allowance (roughing done) —
   * set rpm / infeed for the finishing cut and resume. Cleared on resume.
   */
  pausedForFinish: boolean;
  /**
   * Finishing (spark-out) revolutions completed at final size. Open-ended: the
   * operator ends the grind by ear (Enable / Stop & retract) once the wheel no
   * longer removes material.
   */
  finishingPasses: number;
  /**
   * Wheel is retracting after a stop command: first lifted 2 mm while
   * synchronized, then the cam brakes to a stop, then X moves linearly home.
   */
  retracting: boolean;
  /** Retract phase 2: the cam is braking to a stop (X still synchronized). */
  braking: boolean;
  /** Wheel is travelling at constant speed to the synchronized grind position. */
  approaching: boolean;
  /** Grind finished: retracted to the end stop and stopped. */
  complete: boolean;
  /** Rotation speed in revolutions per minute. */
  rpm: number;
  /**
   * Effective max rotation speed (rpm): the rotation-profile limit, further
   * reduced so the synchronized X axis stays within its speed / accel limits for
   * the loaded profile and wheel.
   */
  maxRpm: number;
  /**
   * What sets `maxRpm`: the A grind-rotation profile, or the synchronized X
   * axis — its max speed, its max speed as capped by the step rate (X
   * resolution), or its max acceleration.
   */
  rpmLimit: RpmLimit;
  /** Auto-feed grinding progress, 0..1 (start offset down to final size). */
  grindProgress: number;
  /** Estimated seconds to final size while auto-feeding, null otherwise. */
  etaSec: number | null;
  /**
   * Latched emergency stop (null = none). All motion stopped, every command is
   * ignored until it is cleared:
   *  - "soft": on-screen button. Drivers keep their current, so positions stay
   *    valid; reset on screen.
   *  - "hard": pendant E-stop. Drivers lose power (positions lost: X un-homed,
   *    A un-zeroed); cleared only by releasing the hardware button.
   */
  estop: EstopKind | null;
  /**
   * With `estop === "motor"`: which drives reported the fault. Behaves like a
   * soft E-stop (drivers stay powered, positions kept).
   */
  motorFault: MotorFault | null;
  /** Cam rotation direction for the grind (fixed while rotating). */
  rotationDir: RotationDir;
  /** Rotation speed control for the grind (fixed while rotating). */
  speedMode: SpeedMode;
  /**
   * Live surface (cutting) speed of the cam at the wheel contact, mm/s — the
   * A speed times how fast the contact point travels along the finished
   * profile. Null without a profile / dressed wheel.
   */
  surfaceSpeedMmps: number | null;
  /** CCS: set cutting speed (mm/s). */
  cuttingSpeedMmps: number;
  /**
   * CCS: highest cutting speed (mm/s) that can be held over the whole
   * revolution with the current limits (null without profile / wheel).
   */
  ccsConstMaxMmps: number | null;
  /** CCS: average rpm over a revolution at the set cutting speed (null in CR). */
  ccsAvgRpm: number | null;
  /** CCS: share of the revolution (0..1) where the set cutting speed is held. */
  ccsHeld: number | null;
}

interface UseMachineArgs {
  profile: CamProfile | null;
  config: MachineConfig | null;
  grind: GrindSettings;
  /** How the visualization should be framed (depends on the active step). */
  viewFocus: ViewFocus;
  /**
   * Static rotational offset of the cam profile (degrees). This is the cam's
   * base position: the whole profile is rotated by this much in the view and in
   * all contact/envelope calculations, so A = 0 can be aligned with any feature.
   */
  camAngleOffsetDeg: number;
}


export interface MachineController {
  state: MachineState;
  /** Effective speed / acceleration limits derived from the machine config. */
  limits: DerivedLimits;
  /** Attach the visualization canvas (callback ref). */
  registerCanvas: (el: HTMLCanvasElement | null) => void;
  /** Current smoothed X-axis acceleration (mm/s²); read at display rate. */
  getXAccel: () => number;
  /** Current smoothed X-axis speed (mm/s); read at display rate. */
  getXSpeed: () => number;
  /** Drive the X axis into the end stop; establishes the X coordinate. */
  homeX: () => void;
  /** Set the X axis to an absolute wheel-center position (mm, clamped). */
  setX: (mm: number) => void;
  /** Set the A axis to an absolute angle (deg). */
  setA: (deg: number) => void;
  /** Dress done: compute wheel radius from the current X and diamond offset. */
  calculateWheelSize: () => void;
  /** Set the current A position as zero. */
  setAZero: () => void;
  /** Arm the grind: reset the stock and position the wheel just off the blank. */
  armGrind: () => void;
  /** Start cam rotation (the wheel follows the profile while rotating). */
  startRotation: () => void;
  /** Set rotation speed (rpm), clamped to the rotation-profile maximum. */
  setRpm: (rpm: number) => void;
  /** Choose the cam rotation direction; ignored while the cam rotates. */
  setRotationDir: (dir: RotationDir) => void;
  /** Choose constant rotation / constant cutting speed; ignored while rotating. */
  setSpeedMode: (mode: SpeedMode) => void;
  /** CCS: set the cutting speed (mm/s). */
  setCuttingSpeed: (mmps: number) => void;
  /**
   * Manual move by an exact signed amount — the single entry point for jog
   * buttons (tap and hold) and the handwheel: X in mm (+ = away from the cam),
   * A in degrees, "feed" = the grind approach offset (mm). The axis follows a
   * target within the jog or handwheel profile. Ignored while locked.
   * Returns true when a soft limit cut the move short (X outside
   * xMinMm..xEndStopMm, feed offset below 0).
   */
  nudge: (target: NudgeTarget, amount: number, source: NudgeSource) => boolean;
  /**
   * Set the material offset (mm above final size) to a typed value while the
   * cam turns synchronized (approach or auto-feed stage, not at final size).
   * The wheel moves there with the X program profile; a running auto feed is
   * paused first.
   */
  setOffset: (mm: number) => void;
  /**
   * Confirm the approach: leave the manual Feed X stage and enter the auto-feed
   * stage, with the infeed paused.
   */
  enterAutoFeed: () => void;
  /** Engage / disengage (pause) the automatic infeed. */
  setAutoFeed: (on: boolean) => void;
  /**
   * Pendant Enable button pressed: before the grind (idle / complete) it starts
   * the synchronous rotation, but only if `canStart` (the caller checks the
   * grind tab is open and the machine is ready); in the approach stage it
   * confirms the approach (→ auto-feed stage, paused); in the auto-feed stage
   * it toggles the infeed (play / pause); at final size (finishing passes) it
   * finishes the grind (Stop & retract). Ignored otherwise (e.g. retracting).
   */
  enablePressed: (canStart: boolean) => void;
  /**
   * Start the synchronous rotation; after a finished grind the blank is
   * re-armed first.
   */
  startGrind: () => void;
  /**
   * Stop grinding: keep rotating and synchronized, back off slowly to a safe
   * position, then move linearly to the park position before the end stop.
   */
  stopGrind: () => void;
  /**
   * Emergency stop: stop every axis immediately (no ramps), abort the grind and
   * latch the E-stop. "hard" (pendant: drivers lose power) also forgets the X
   * home and the A zero, and overrides a latched soft E-stop.
   */
  triggerEstop: (kind: EstopKind) => void;
  /** Clear the E-stop and unlock the machine. */
  resetEstop: () => void;
  /**
   * A drive reported a fault (HLFB low) during the synchronous grind: stop
   * everything like a soft E-stop and remember which axis it was.
   */
  triggerMotorFault: (axis: Axis) => void;
  /**
   * Reset a motor error: optionally disable the given drives first (clears a
   * latched ClearPath fault; their X home / A zero is lost), clear the E-stop,
   * reset the grind and — if X is still homed — retract the wheel to the park
   * position. The cam does not turn.
   */
  resetMotorError: (disableDrives: Axis[]) => void;
  /**
   * The motors were turned without the machine (motor test, shafts
   * decoupled): X must be homed and A zeroed again.
   */
  referencesLost: () => void;
  /**
   * Acceleration test: shuttle `axis` between two taught positions (X mm /
   * A deg, unwrapped) with the given speed / acceleration while `run` is set.
   * Clearing `run` brakes (at the test acceleration) and stops inside the
   * A–B span. See {@link AccelTestParams}.
   */
  startAccelTest: (p: AccelTestParams) => boolean;
  updateAccelTest: (p: Partial<Pick<AccelTestParams, "speed" | "accel" | "run">>) => void;
  /** Brake to a stop, then end the test. */
  stopAccelTest: () => void;
  /** Live position (X mm / A deg unwrapped), velocity and finished strokes. */
  getAxisMotion: (axis: Axis) => { pos: number; vel: number; strokes: number };
}

export function useMachine({
  profile,
  config,
  grind,
  viewFocus,
  camAngleOffsetDeg,
}: UseMachineArgs): MachineController {
  // --- Latest-props refs (read inside the rAF loop) ---
  const profileRef = useRef(profile);
  const configRef = useRef(config);
  const grindRef = useRef(grind);
  const viewFocusRef = useRef(viewFocus);
  const camAngleOffsetRef = useRef(camAngleOffsetDeg);
  const limits = useMemo(() => deriveLimits(config), [config]);
  const limitsRef = useRef(limits);
  // Mirror the latest props for the rAF loop and the action callbacks.
  useLayoutEffect(() => {
    profileRef.current = profile;
    configRef.current = config;
    grindRef.current = grind;
    viewFocusRef.current = viewFocus;
    camAngleOffsetRef.current = camAngleOffsetDeg;
    limitsRef.current = limits;
  });

  // --- Physics state (mutated in the loop, never triggers renders) ---
  const xMm = useRef(FALLBACK_CONFIG.xEndStopMm);
  const aRad = useRef(0);
  const wheelRadius = useRef<number | null>(null);
  const offset = useRef(0);
  // Commanded offset of a manual Feed X move / typed value (null = none), the
  // kinematics it runs with, and the current offset velocity (mm/s, negative
  // = infeed). The offset moves the synchronized X axis 1:1, so it is ramped
  // like any other X move.
  const offsetTarget = useRef<number | null>(null);
  const offsetKin = useRef<Kinematics>({ speed: 1, accel: 1 });
  const feedV = useRef(0);
  // The auto feed paused itself at the finishing allowance.
  const pausedForFinish = useRef(false);
  // Offset captured when auto-feed is engaged — the total amount to grind, used
  // to report progress as the offset is fed down to final size.
  const autoFeedStartOffset = useRef(0);
  // Wheel-center distance at the cam nose (max) and base circle (min), over a
  // full revolution. The grind floor runs between nose+MAX_LIFT and the min.
  const envelopeMaxD = useRef(0);
  const envelopeMinD = useRef(0);
  // Commanded rotation speed (rev/s) and the actual, ramped A speed (rad/s).
  const revPerSec = useRef(FALLBACK_CONFIG.grind.defaultRpm / 60);
  const rotSpeed = useRef(0);
  // X demand of the loaded profile (per unit of A motion) and the resulting
  // effective rotation-speed cap (rpm).
  const demand = useRef<SyncDemand | null>(null);
  // CCS: set cutting speed (mm/s), the plan for it, and the highest cutting
  // speed that can be held over the whole revolution.
  const cutSpeed = useRef(FALLBACK_CONFIG.grind.defaultCuttingSpeedMmps);
  const ccsPlan = useRef<CcsPlan | null>(null);
  const ccsMax = useRef<number | null>(null);
  const speedMode = useRef<SpeedMode>("cr");
  const maxRpm = useRef(limits.maxRpm);
  const rpmLimit = useRef<RpmLimit>("rotation");

  const homed = useRef(false);
  const aZeroed = useRef(false);
  const rotating = useRef(false);
  const autoFeed = useRef(false);
  const autoFeedStage = useRef(false);
  const atFinalSize = useRef(false);
  // Angle (rad) turned since final size was reached — counts finishing passes.
  const finishRad = useRef(0);
  const retracting = useRef(false);
  // Phase 1 of the retract: still following the profile while backing off.
  const syncRetract = useRef(false);
  // Seconds into phase 1 (drives the S-curve lift-off).
  const retractT = useRef(0);
  // How far (mm) the wheel has been lifted off the ground surface in phase 1.
  const retractLift = useRef(0);
  // Retract: the X position held by the "only out" ratchet, and the inward
  // velocity (mm/s, <= 0) X still had when the stop came — braked at the
  // program deceleration instead of stopping dead.
  const holdX = useRef(0);
  const holdV = useRef(0);
  // Phase 2 of the retract: the cam brakes to a stop, X still synchronized.
  const braking = useRef(false);
  // Wheel is still travelling (constant speed) to the synchronized position.
  const approaching = useRef(false);
  const complete = useRef(false);
  const estop = useRef<EstopKind | null>(null);
  const motorFault = useRef<MotorFault | null>(null);
  /** Retract after a motor error: X parks, the cam does NOT turn back to A 0. */
  const faultRetract = useRef(false);
  const rotDir = useRef<RotationDir>("ccw");

  // --- Real step output (see the header comment) ---
  const xHoming = useRef(false);
  const homingSince = useRef(0);
  // Motor coordinate = UI coordinate + offset (mm / deg).
  const xMotorOff = useRef(0);
  const aMotorOffDeg = useRef(0);
  // Motion time of the setpoint stream (sum of physics dt, s).
  const motionTime = useRef(0);
  const spBuf = useRef<[number, number, number][]>([]);
  const spInFlight = useRef(false);
  const lastSpFlush = useRef(0);

  // X-axis motion derivatives, tracked in the physics loop for the live
  // acceleration graph. Smoothed so the discrete finite differences read as a
  // continuous curve rather than per-frame spikes.
  const prevX = useRef(FALLBACK_CONFIG.xEndStopMm);
  // Raw speed + step length of the previous frame (for the accel difference).
  const prevVRaw = useRef(0);
  const prevDt = useRef(1 / 60);
  const xVel = useRef(0);
  const xAccel = useRef(0);

  // Program X move-to-target (homing / retracting / typed-in position); null =
  // none. Runs with the program acceleration at `rapidSpeed` (mm/s).
  const rapidTarget = useRef<number | null>(null);
  const rapidSpeed = useRef(0);
  // Program A move-to-target (typed-in angle, rad); null = none.
  const aTarget = useRef<number | null>(null);
  // Manual point-to-point targets (jog taps, handwheel) and the kinematics they
  // run with (jog or handwheel profile; X in mm, A in deg).
  const xManualTarget = useRef<number | null>(null);
  const xManualKin = useRef<Kinematics>({ speed: 1, accel: 1 });
  const aManualTarget = useRef<number | null>(null);
  /** Acceleration test (shuttle between two points), see startAccelTest. */
  const accelTest = useRef<
    | (AccelTestParams & { next: 0 | 1; strokes: number; ending: boolean })
    | null
  >(null);
  const aManualKin = useRef<Kinematics>({ speed: 1, accel: 1 });
  // Current axis velocities outside of synchronized grinding (mm/s, rad/s).
  const xV = useRef(0);
  const aV = useRef(0);

  // Ground (remaining stock) radius per bin, and cached unit vectors.
  const ground = useRef<Float64Array>(new Float64Array(0));
  const trigCos = useRef<Float64Array>(new Float64Array(0));
  const trigSin = useRef<Float64Array>(new Float64Array(0));

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const rafRef = useRef<number | null>(null);
  const lastTime = useRef(0);
  const lastSnapshot = useRef(0);

  const [state, setState] = useState<MachineState>({
    xMm: FALLBACK_CONFIG.xEndStopMm,
    aDeg: 0,
    moving: false,
    aMoving: false,
    homed: false,
    wheelRadiusMm: null,
    aZeroed: false,
    rotating: false,
    autoFeedStage: false,
    autoFeed: false,
    offsetMm: 0,
    atFinalSize: false,
    pausedForFinish: false,
    finishingPasses: 0,
    retracting: false,
    braking: false,
    approaching: false,
    complete: false,
    rpm: FALLBACK_CONFIG.grind.defaultRpm,
    maxRpm: limits.maxRpm,
    rpmLimit: "rotation",
    grindProgress: 0,
    etaSec: null,
    estop: null,
    motorFault: null,
    rotationDir: "ccw",
    speedMode: "cr",
    surfaceSpeedMmps: null,
    cuttingSpeedMmps: FALLBACK_CONFIG.grind.defaultCuttingSpeedMmps,
    ccsConstMaxMmps: null,
    ccsAvgRpm: null,
    ccsHeld: null,
  });

  // --- Step daemon link ---
  const onMotionEvent = useCallback((e: MotionEvent) => {
    if (e.event === "homed") {
      // Keep the motor coordinate continuous: the drive stands where it homed,
      // which is the end-stop position in UI coordinates.
      xMotorOff.current += xMm.current - cfgOf(configRef).xEndStopMm;
      xMm.current = cfgOf(configRef).xEndStopMm;
      prevX.current = cfgOf(configRef).xEndStopMm;
      xV.current = 0;
      xHoming.current = false;
      homed.current = !estop.current;
    } else if (e.event === "halted") {
      // Soft stop: the motors stopped where the daemon was, which lags the UI
      // model by the buffer. Adopt the real position.
      xMm.current = clamp(e.x - xMotorOff.current, cfgOf(configRef).xMinMm, cfgOf(configRef).xEndStopMm);
      prevX.current = xMm.current;
      aRad.current = (e.a - aMotorOffDeg.current) * DEG;
    }
  }, []);
  const motion = useMotion(onMotionEvent);
  const hwRef = useRef(false);
  const aEnabledRef = useRef(false);
  useLayoutEffect(() => {
    hwRef.current = motion.present;
    aEnabledRef.current = motion.aEnabled;
  });
  // X loses its home whenever the drive is not enabled (E-stop, daemon
  // restart); a homing sequence the daemon no longer runs is over.
  useEffect(() => {
    if (!motion.present) return;
    const settled = performance.now() - homingSince.current > 1000;
    if (motion.homing) {
      xHoming.current = true;
    } else if (settled) {
      xHoming.current = false;
      if (!motion.xEnabled) homed.current = false;
    }
  }, [motion.present, motion.homing, motion.xEnabled]);

  // Config (re)loaded: an un-homed X parks at the configured end stop, and the
  // start-up rpm preset is taken once. A changed end stop invalidates the X
  // reference (the drive did not move; the coordinate it was homed to did).
  const seededRpm = useRef(false);
  const lastEndStop = useRef<number | null>(null);
  useEffect(() => {
    if (!config) return;
    const end = config.xEndStopMm;
    if (lastEndStop.current != null && lastEndStop.current !== end && homed.current) {
      homed.current = false;
    }
    lastEndStop.current = end;
    if (!homed.current && rapidTarget.current == null && !rotating.current) {
      // Shift the motor offset with it so the streamed motor position stays put.
      xMotorOff.current += xMm.current - end;
      xMm.current = end;
      prevX.current = end;
    }
    if (!seededRpm.current && !rotating.current) {
      seededRpm.current = true;
      revPerSec.current = config.grind.defaultRpm / 60;
      cutSpeed.current = config.grind.defaultCuttingSpeedMmps;
      setState((s) => ({
        ...s,
        rpm: config.grind.defaultRpm,
        cuttingSpeedMmps: config.grind.defaultCuttingSpeedMmps,
      }));
    }
  }, [config]);

  // Rebuild the per-bin trig cache and reset the stock whenever the profile
  // changes. The blank is cylindrical raw stock at the cam's peak radius — the
  // grind removes everything down to the profile. There is no separate
  // allowance setting; the material offset is simply the live gap between the
  // wheel and the cam.
  const rebuildForProfile = useCallback(() => {
    const p = profileRef.current;
    if (!p) {
      ground.current = new Float64Array(0);
      return;
    }
    const bins = p.radii.length;
    if (trigCos.current.length !== bins) {
      const c = new Float64Array(bins);
      const s = new Float64Array(bins);
      for (let j = 0; j < bins; j++) {
        const a = (j / bins) * 2 * Math.PI;
        c[j] = Math.cos(a);
        s[j] = Math.sin(a);
      }
      trigCos.current = c;
      trigSin.current = s;
    }
    const g = new Float64Array(bins);
    g.fill(p.maxRadius);
    ground.current = g;
  }, []);

  /**
   * Re-derive the effective rotation-speed cap: the A rotation-profile limit,
   * or lower if the profile (with the current wheel) would otherwise drive the
   * synchronized X axis past its max speed / acceleration. Pass `reanalyze`
   * when the profile or the wheel changed (the X demand must be recomputed).
   */
  const updateRpmLimit = useCallback((reanalyze: boolean) => {
    const p = profileRef.current;
    const r = wheelRadius.current;
    if (reanalyze) {
      demand.current = p && r != null ? syncDemand(p.radii, r) : null;
    }
    const L = limitsRef.current;
    const dm = demand.current;
    const xCap = dm ? syncMaxRpm(dm, L.xAxis, L.a.rotation.accel) : null;
    // CCS: re-plan for the new limits / profile.
    ccsPlan.current = null;
    ccsMax.current = dm
      ? ccsConstMax(dm, L.a.rotation.speed * DEG, L.xAxis, L.a.rotation.accel)
      : null;
    if (xCap && xCap.rpm < L.maxRpm) {
      rpmLimit.current =
        xCap.limit === "accel"
          ? "x-accel"
          : L.xSpeedByStepRate
            ? "x-step-rate"
            : "x-speed";
      maxRpm.current = xCap.rpm;
    } else {
      rpmLimit.current = "rotation";
      maxRpm.current = L.maxRpm;
    }
    if (revPerSec.current * 60 > maxRpm.current) {
      revPerSec.current = maxRpm.current / 60;
    }
  }, []);

  /** Cam angle (rad) in profile coordinates: live A plus the static offset. */
  const camPhi = useCallback(
    (): number => aRad.current + (camAngleOffsetRef.current * Math.PI) / 180,
    [],
  );

  /** Wheel-center X for the finished profile at the current rotation. */
  const envelopeD = useCallback((): number => {
    const p = profileRef.current;
    const r = wheelRadius.current;
    if (!p || r == null) return xMm.current;
    const phi = aRad.current + (camAngleOffsetRef.current * Math.PI) / 180;
    return wheelContact(p.radii, p.radii.length, phi, 0, r).d;
  }, []);

  /** Carve the stock with the wheel disk at the current X / rotation. */
  const carve = useCallback((): boolean => {
    const p = profileRef.current;
    const r = wheelRadius.current;
    if (!p || r == null) return false;
    const g = ground.current;
    const bins = g.length;
    const d = xMm.current;
    const theta = aRad.current + (camAngleOffsetRef.current * Math.PI) / 180;
    const cth = Math.cos(theta);
    const sth = Math.sin(theta);
    const r2 = r * r;
    const cos = trigCos.current;
    const sin = trigSin.current;
    let removed = false;
    for (let j = 0; j < bins; j++) {
      const cw = cos[j] * cth - sin[j] * sth;
      if (cw <= 0) continue; // behind the wheel
      const sw = sin[j] * cth + cos[j] * sth;
      const under = r2 - d * d * sw * sw;
      if (under < 0) continue; // ray misses the wheel
      const tNear = d * cw - Math.sqrt(under);
      if (tNear < g[j]) {
        g[j] = tNear;
        removed = true;
      }
    }
    return removed;
  }, []);

  // --- Drawing -------------------------------------------------------------
  const draw = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const dpr = window.devicePixelRatio || 1;
    const rect = canvas.getBoundingClientRect();
    if (
      canvas.width !== Math.round(rect.width * dpr) ||
      canvas.height !== Math.round(rect.height * dpr)
    ) {
      canvas.width = Math.round(rect.width * dpr);
      canvas.height = Math.round(rect.height * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const w = rect.width;
    const h = rect.height;
    ctx.clearRect(0, 0, w, h);

    const p = profileRef.current;
    const cfg = configRef.current;
    const cx = w / 2;
    const cy = h / 2;

    const wheelR = wheelRadius.current ?? 0;
    const dressed = wheelRadius.current != null;
    const camR = p ? p.maxRadius : 30;
    const focus = viewFocusRef.current;

    // Framing. "setup" keeps the wheel and the dressing diamond in view along
    // the feed axis; "cam" frames the cam large in the center and lets the wheel
    // run off the edge.
    const viewR =
      focus === "setup"
        ? Math.max(
            xMm.current * 1.15,
            (cfg?.dressingDiamondOffsetMm ?? 0) * 1.3,
            camR * 1.4,
            30,
          )
        : Math.max(camR * 1.3, 20);
    const scale = Math.min(w, h) / 2 / viewR;

    // Rotate the whole cam by its static base-position offset plus the live A.
    const theta = aRad.current + (camAngleOffsetRef.current * Math.PI) / 180;
    const toCanvas = (binAngle: number, r: number): [number, number] => {
      const world = binAngle + theta;
      return [cx + r * scale * Math.cos(world), cy - r * scale * Math.sin(world)];
    };

    // Reference rings.
    ctx.strokeStyle = "rgba(159,176,192,0.15)";
    ctx.lineWidth = 1;
    for (let r = 10; r <= viewR; r += 10) {
      ctx.beginPath();
      ctx.arc(cx, cy, r * scale, 0, 2 * Math.PI);
      ctx.stroke();
    }
    // Feed axis (the +X line the wheel travels on).
    ctx.strokeStyle = "rgba(159,176,192,0.25)";
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(w, cy);
    ctx.stroke();

    if (p) {
      const bins = p.radii.length;
      const g = ground.current;

      // Remaining stock (shaded).
      ctx.beginPath();
      for (let i = 0; i <= bins; i++) {
        const bin = i % bins;
        const [px, py] = toCanvas((bin / bins) * 2 * Math.PI, g[bin] ?? p.radii[bin]);
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.fillStyle = "rgba(159,176,192,0.22)";
      ctx.fill();

      // Finished target profile outline.
      ctx.beginPath();
      for (let i = 0; i <= bins; i++) {
        const bin = i % bins;
        const [px, py] = toCanvas((bin / bins) * 2 * Math.PI, p.radii[bin]);
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.strokeStyle = "#2dd4bf";
      ctx.lineWidth = 2;
      ctx.stroke();
    } else {
      // No profile yet: draw a placeholder "cam" — a dashed circle with an arrow
      // through the center so the cam's orientation (bin 0, rotated by A + the
      // base-angle offset) is visible before a DXF is loaded.
      const rPx = camR * scale;
      ctx.beginPath();
      ctx.arc(cx, cy, rPx, 0, 2 * Math.PI);
      ctx.fillStyle = "rgba(159,176,192,0.10)";
      ctx.fill();
      ctx.setLineDash([7, 5]);
      ctx.strokeStyle = "rgba(159,176,192,0.5)";
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.setLineDash([]);

      // Orientation arrow from the center outward along the cam's 0° direction.
      const L = camR * 0.8 * scale;
      const tx = cx + L * Math.cos(theta);
      const ty = cy - L * Math.sin(theta);
      ctx.strokeStyle = "#9fb0c0";
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(tx, ty);
      ctx.stroke();
      // Arrowhead.
      const ah = camR * 0.22 * scale;
      for (const spread of [Math.PI * 0.82, -Math.PI * 0.82]) {
        ctx.beginPath();
        ctx.moveTo(tx, ty);
        ctx.lineTo(
          tx + ah * Math.cos(theta + spread),
          ty - ah * Math.sin(theta + spread),
        );
        ctx.stroke();
      }
    }

    // Dressing diamond marker (fixed point on the +X feed axis).
    if (cfg) {
      const dx = cx + cfg.dressingDiamondOffsetMm * scale;
      ctx.save();
      ctx.translate(dx, cy);
      ctx.rotate(Math.PI / 4);
      ctx.fillStyle = "#fbbf24";
      const s = 5;
      ctx.fillRect(-s, -s, 2 * s, 2 * s);
      ctx.restore();
    }

    // End stop marker.
    const ex = cx + cfgOf(configRef).xEndStopMm * scale;
    if (ex < w) {
      ctx.strokeStyle = "rgba(248,113,113,0.5)";
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(ex, cy - 14);
      ctx.lineTo(ex, cy + 14);
      ctx.stroke();
    }

    // Grinding wheel. Before it is dressed the drawn radius reaches exactly to
    // the dressing diamond (dashed rim); once dressed it is drawn at its
    // measured radius with a solid rim and a changed color.
    const drawR = dressed
      ? wheelR
      : Math.max(0, xMm.current - (cfg?.dressingDiamondOffsetMm ?? 0));
    if (drawR > 0) {
      const wcx = cx + xMm.current * scale;
      ctx.beginPath();
      ctx.arc(wcx, cy, drawR * scale, 0, 2 * Math.PI);
      ctx.fillStyle = dressed
        ? "rgba(248,113,113,0.20)"
        : "rgba(159,176,192,0.14)";
      ctx.fill();
      ctx.setLineDash(dressed ? [] : [7, 5]);
      ctx.strokeStyle = dressed ? "#f87171" : "#9fb0c0";
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.setLineDash([]);
      // Wheel center marker.
      ctx.fillStyle = dressed ? "#f87171" : "#9fb0c0";
      ctx.beginPath();
      ctx.arc(wcx, cy, 4, 0, 2 * Math.PI);
      ctx.fill();
    }

    // Contact point: drawn ON THE WHEEL RIM where the wheel meets the stock —
    // i.e. where it is removing material right now. It is the rim point
    // nearest to the remaining stock (or the deepest-cutting one). Filled
    // while the wheel touches the stock, hollow while there is still a gap
    // (then it marks where the wheel will touch first).
    if (dressed && p && focus === "cam" && wheelR > 0) {
      const bins = p.radii.length;
      const g = ground.current;
      const wx = xMm.current;
      let best = Infinity;
      let bx = 0;
      let by = 0;
      for (let j = 0; j < bins; j++) {
        const a = (j / bins) * 2 * Math.PI + theta;
        const r = g[j] ?? p.radii[j];
        const dx = r * Math.cos(a) - wx;
        const dy = r * Math.sin(a);
        const dist = Math.hypot(dx, dy);
        if (dist < best) {
          best = dist;
          bx = dx;
          by = dy;
        }
      }
      if (best > 1e-9 && Number.isFinite(best)) {
        const ux = bx / best;
        const uy = by / best;
        const mx = cx + (wx + ux * wheelR) * scale;
        const my = cy - uy * wheelR * scale;
        const touching = best - wheelR <= CONTACT_TOLERANCE_MM;
        ctx.beginPath();
        ctx.arc(mx, my, 5, 0, 2 * Math.PI);
        if (touching) {
          ctx.fillStyle = "#fbbf24";
          ctx.fill();
        } else {
          ctx.strokeStyle = "#fbbf24";
          ctx.lineWidth = 2;
          ctx.stroke();
        }
      }
    }

    // Rotation center.
    ctx.fillStyle = "#f2f6fa";
    ctx.beginPath();
    ctx.arc(cx, cy, 3, 0, 2 * Math.PI);
    ctx.fill();
  }, []);

  // --- Physics + render loop ----------------------------------------------
  useEffect(() => {
    // Integrate the free X velocity, stopping hard at the travel limits.
    const moveXFree = (dt: number) => {
      const nx = xMm.current + xV.current * dt;
      xMm.current = clamp(nx, Math.min(cfgOf(configRef).xMinMm, xMm.current), Math.max(cfgOf(configRef).xEndStopMm, xMm.current));
      if (xMm.current !== nx) xV.current = 0;
    };

    // Retract phase 2: how hard (rad/s²) the cam may brake at speed `omega`.
    // As hard as the A axis allows (BRAKE_MARGIN of its hard limit, so the
    // step daemon's limiter never has to clip), but X is still synchronized
    // and braking adds d'·α to its acceleration: keep
    //   d''·ω² + d'·α ≤ X max accel.
    // Never gentler than the grind-rotation ramp (the rpm cap already makes
    // that one fit the X limits).
    const brakeAccel = (omega: number): number => {
      const L = limitsRef.current;
      const floor = L.a.rotation.accel * DEG;
      let alpha = cfgOf(configRef).axes.a.maxAccel * DEG * BRAKE_MARGIN;
      const dm = demand.current;
      if (dm && dm.maxSlope > 1e-9) {
        const budget =
          L.xAxis.maxAccel * BRAKE_MARGIN - dm.maxCurvature * omega * omega;
        alpha = Math.min(alpha, budget / dm.maxSlope);
      }
      return Math.max(floor, alpha);
    };

    // Material offset while the cam turns synchronized (not retracting, not at
    // final size): the auto feed, a manual Feed X / typed target, or the ramp
    // down of a cancelled move. The offset moves X 1:1, so every change is
    // ramped (the auto feed's rate change is tiny, but ramped all the same).
    const advanceOffset = (dt: number) => {
      const L = limitsRef.current;
      const cfg = cfgOf(configRef);
      if (autoFeed.current) {
        // Infeed per revolution -> per second via the actual speed.
        const perSec =
          (grindRef.current.infeedPerRevHundredthMm / 100) *
          (rotSpeed.current / (2 * Math.PI));
        feedV.current = approachVelocity(feedV.current, -perSec, L.x.program.accel * dt);
        const prev = offset.current;
        let next = Math.max(0, prev + feedV.current * dt);
        const allowance = cfg.grind.finishAllowanceMm;
        if (
          cfg.grind.pauseBeforeFinish &&
          allowance > 0 &&
          prev > allowance + 1e-9 &&
          next <= allowance
        ) {
          // Roughing done: pause exactly at the allowance for the finishing
          // settings. (At infeed speed the remaining ramp is < 1 µm.)
          next = allowance;
          autoFeed.current = false;
          feedV.current = 0;
          pausedForFinish.current = true;
        }
        offset.current = next;
        if (offset.current <= 1e-6) {
          offset.current = 0;
          feedV.current = 0;
          atFinalSize.current = true;
          autoFeed.current = false;
          finishRad.current = 0;
        }
      } else if (offsetTarget.current != null) {
        const r = stepToward(
          offset.current,
          feedV.current,
          offsetTarget.current,
          offsetKin.current.speed,
          offsetKin.current.accel,
          dt,
        );
        offset.current = Math.max(0, r.pos);
        feedV.current = r.v;
        if (r.done) {
          offsetTarget.current = null;
          feedV.current = 0;
        }
      } else if (feedV.current !== 0) {
        feedV.current = approachVelocity(feedV.current, 0, L.x.program.accel * dt);
        offset.current = Math.max(0, offset.current + feedV.current * dt);
      }
    };

    // CCS plan for the set cutting speed, re-planned only when it changed (or
    // the limits / profile did: updateRpmLimit clears it). Null in CR or
    // without a profile analysis.
    const currentCcsPlan = (): CcsPlan | null => {
      const dm = demand.current;
      const v = cutSpeed.current;
      if (speedMode.current !== "ccs" || !dm || v <= 0) return null;
      const p = ccsPlan.current;
      if (p && p.vSet === v) return p;
      const L = limitsRef.current;
      ccsPlan.current = planCcs(dm, v, L.a.rotation.speed * DEG, L.xAxis, L.a.rotation.accel);
      return ccsPlan.current;
    };

    const step = (now: number) => {
      const dt = Math.min((now - lastTime.current) / 1000, 0.05);
      lastTime.current = now;

      const g = grindRef.current;

      const L = limitsRef.current;

      // --- Acceleration test: drive the manual target between A and B -------
      const at = accelTest.current;
      if (at) {
        const isX = at.axis === "x";
        const pos = isX ? xMm.current : aRad.current / DEG;
        const vel = isX ? xV.current : aV.current / DEG;
        const lo = Math.min(at.a, at.b);
        const hi = Math.max(at.a, at.b);
        const kin = { speed: at.speed, accel: at.accel };
        let target: number;
        if (at.run && !at.ending) {
          const pts = [at.a, at.b];
          if (Math.abs(pos - pts[at.next]) < 1e-6 && Math.abs(vel) < 1e-9) {
            at.next = at.next === 0 ? 1 : 0;
            at.strokes++;
          }
          target = pts[at.next];
        } else {
          // Brake at the test acceleration; the stop point always lies inside
          // the A–B span (it is never further than the planned turn-around).
          target = clamp(pos + (vel * Math.abs(vel)) / (2 * at.accel), lo, hi);
          if (at.ending && Math.abs(vel) < 1e-9) accelTest.current = null;
        }
        if (isX) {
          xManualKin.current = kin;
          xManualTarget.current = target;
        } else {
          aTarget.current = null;
          aManualKin.current = kin;
          aManualTarget.current = target * DEG;
        }
      }

      // --- X axis (outside of the synchronized grind) ----------------------
      if (rapidTarget.current != null) {
        // Program move (homing / typed position / final leg of the retract).
        const r = stepToward(
          xMm.current,
          xV.current,
          rapidTarget.current,
          rapidSpeed.current,
          L.x.program.accel,
          dt,
        );
        xMm.current = r.pos;
        xV.current = r.v;
        if (r.done) {
          rapidTarget.current = null;
          if (retracting.current && faultRetract.current) {
            // Motor-error retract: parked, done — the cam stays where it is.
            faultRetract.current = false;
            retracting.current = false;
          } else if (retracting.current) {
            // Parked with the cam standing still: turn the cam back to exactly
            // A 0 (the nearest full turn, i.e. the shortest way) — safe now that
            // the wheel is far away. The grind completes once A is there.
            const twoPi = 2 * Math.PI;
            aTarget.current = Math.round(aRad.current / twoPi) * twoPi;
          }
        }
      } else if (xManualTarget.current != null) {
        // Jog button / handwheel: point-to-point within the manual profile.
        const r = stepToward(
          xMm.current,
          xV.current,
          xManualTarget.current,
          xManualKin.current.speed,
          xManualKin.current.accel,
          dt,
        );
        xMm.current = r.pos;
        xV.current = r.v;
        if (r.done) xManualTarget.current = null;
      } else if (xV.current !== 0 && !rotating.current) {
        // Leftover velocity (e.g. a move was cancelled): decelerate to a stop.
        xV.current = approachVelocity(xV.current, 0, L.x.jog.accel * dt);
        moveXFree(dt);
      }

      // --- A axis (outside of the grind rotation) --------------------------
      if (!rotating.current) {
        if (aTarget.current != null) {
          const r = stepToward(
            aRad.current,
            aV.current,
            aTarget.current,
            L.a.program.speed * DEG,
            L.a.program.accel * DEG,
            dt,
          );
          aRad.current = r.pos;
          aV.current = r.v;
          if (r.done) {
            aTarget.current = null;
            if (retracting.current && rapidTarget.current == null) {
              // Retract finished: wheel parked and the cam back at A 0.
              retracting.current = false;
              complete.current = true;
            }
          }
        } else if (aManualTarget.current != null) {
          const r = stepToward(
            aRad.current,
            aV.current,
            aManualTarget.current,
            aManualKin.current.speed * DEG,
            aManualKin.current.accel * DEG,
            dt,
          );
          aRad.current = r.pos;
          aV.current = r.v;
          if (r.done) aManualTarget.current = null;
        } else if (aV.current !== 0) {
          aV.current = approachVelocity(aV.current, 0, L.a.jog.accel * DEG * dt);
          aRad.current += aV.current * dt;
        }
      }

      // Rotation (grind): advance A (or brake it during the retract) and grind.
      if (rotating.current) {
        // The spindle ramps to the commanded speed (capped by the rotation
        // profile) within the rotation acceleration. The retract brake
        // (phase 2) is quicker: see brakeAccel().
        const rotAcc = braking.current
          ? brakeAccel(rotSpeed.current)
          : L.a.rotation.accel * DEG;
        let cmd =
          Math.min(revPerSec.current, maxRpm.current / 60) * 2 * Math.PI;
        const plan = currentCcsPlan();
        if (plan) {
          // Constant cutting speed: follow the planned speed over the
          // revolution (see planCcs).
          cmd = sampleRevolution(plan.omega, camPhi());
        }

        {
          // Retract phase 2 brakes the cam to a stop.
          rotSpeed.current = approachVelocity(
            rotSpeed.current,
            braking.current ? 0 : cmd,
            rotAcc * dt,
          );
          // rotSpeed is the magnitude; the direction only sets the sign of A.
          aRad.current += (rotDir.current === "cw" ? -1 : 1) * rotSpeed.current * dt;

          if (syncRetract.current) {
            // Lift off gently while staying synchronized with the rotation:
            // an S-curve (smoothstep) over `retractLiftSec`, so X starts and
            // ends the lift without a velocity jump. The lift only starts
            // counting once the wheel is locked on (not while approaching).
            const gr = cfgOf(configRef).grind;
            if (!approaching.current) retractT.current += dt;
            const u = Math.min(1, retractT.current / Math.max(gr.retractLiftSec, 1e-3));
            retractLift.current = gr.retractLiftMm * u * u * (3 - 2 * u);
          } else if (atFinalSize.current && !retracting.current) {
            // Finishing passes: count the revolutions turned at final size.
            finishRad.current += rotSpeed.current * dt;
          } else if (!retracting.current) {
            advanceOffset(dt);
          }

          // Two-phase shaping (never plunges, never lifts > allowance over nose):
          //  1) Roughing (offset > allowance): a flat floor descends at the
          //     infeed rate, leaving a UNIFORM allowance over the whole cam — the
          //     wheel stays the allowance off the nose instead of over-grinding
          //     it, so the body and the tip end up equally worked.
          //  2) Finishing (offset <= allowance): follow the profile and remove
          //     the uniform allowance evenly down to final size.
          const synced =
            wheelRadius.current != null &&
            (!retracting.current || syncRetract.current || braking.current);
          if (synced) {
            const d = envelopeD();
            let target: number;
            if (offset.current > cfgOf(configRef).grind.finishAllowanceMm) {
              const floorX = envelopeMinD.current + offset.current;
              const roughTarget = d + cfgOf(configRef).grind.finishAllowanceMm;
              target = roughTarget > floorX ? roughTarget : floorX;
            } else {
              target = d + offset.current;
            }
            // Retract: lifted off the ground surface, still synchronized.
            target = clamp(target + retractLift.current, cfgOf(configRef).xMinMm, cfgOf(configRef).xEndStopMm);
            if (retracting.current) {
              // Retract (lift-off + braking): X only ever moves OUT. It
              // follows the profile outward wherever the cam rises toward the
              // wheel (the nose must never hit it) but holds its position where
              // the profile falls away — it never moves back in. Inward motion
              // X still had when the stop came (approach, Feed X, a falling
              // flank) is braked at the program deceleration, never below the
              // synchronized target.
              if (holdV.current < 0) {
                holdV.current = approachVelocity(holdV.current, 0, L.x.program.accel * dt);
                holdX.current += holdV.current * dt;
              }
              holdX.current = Math.max(holdX.current, target);
              xMm.current = holdX.current;
              xV.current = 0;
            } else if (approaching.current) {
              // Program move (ramp up, cruise, ramp down) from the current
              // position to the synchronized position; lock on once there.
              const r = stepToward(
                xMm.current,
                xV.current,
                target,
                L.x.program.speed,
                L.x.program.accel,
                dt,
              );
              xMm.current = r.pos;
              xV.current = r.v;
              if (r.done) {
                approaching.current = false;
                xV.current = 0;
              }
            } else {
              xMm.current = target; // X is slaved to the rotation here
              xV.current = 0;
            }
          }

          // Retract phase 1 -> 2: once the wheel is locked on and lifted
          // `retractLiftMm` off the surface, brake the cam to a stop
          // (X keeps following the profile while it slows down).
          if (
            syncRetract.current &&
            (!synced ||
              (!approaching.current &&
                retractT.current >= cfgOf(configRef).grind.retractLiftSec))
          ) {
            syncRetract.current = false;
            approaching.current = false;
            braking.current = true;
          }
          // Phase 2 -> 3: the cam stands still — leave the synchronization and
          // move linearly to the end stop (home).
          if (braking.current && rotSpeed.current <= 1e-9) {
            braking.current = false;
            rotSpeed.current = 0;
            rotating.current = false;
            rapidSpeed.current = L.x.program.speed;
            rapidTarget.current = parkX(cfgOf(configRef));
          }

          carve();
        }
      }

      // Real hardware: stream this frame's position (motor coordinates) to the
      // step daemon, batched to ~25 requests/s.
      motionTime.current += dt;
      if (hwRef.current) {
        spBuf.current.push([
          motionTime.current,
          xMm.current + xMotorOff.current,
          aRad.current / DEG + aMotorOffDeg.current,
        ]);
        if (!spInFlight.current && now - lastSpFlush.current >= 40) {
          const batch = spBuf.current;
          spBuf.current = [];
          spInFlight.current = true;
          lastSpFlush.current = now;
          void postMotion({ sp: batch }).finally(() => {
            spInFlight.current = false;
          });
        }
      } else {
        spBuf.current = [];
      }

      // Estimate X velocity / acceleration from the position change this frame.
      // Frame times on the Pi are irregular, so the acceleration is the change
      // of the per-frame speed over the time between the two speed samples'
      // midpoints (non-uniform central difference), and both are smoothed with
      // a fixed TIME constant instead of a per-frame factor.
      if (dt > 1e-4) {
        const vRaw = (xMm.current - prevX.current) / dt;
        const aRaw = (vRaw - prevVRaw.current) / ((dt + prevDt.current) / 2);
        xVel.current += (vRaw - xVel.current) * (1 - Math.exp(-dt / VEL_TAU_S));
        xAccel.current +=
          (aRaw - xAccel.current) * (1 - Math.exp(-dt / ACCEL_TAU_S));
        prevX.current = xMm.current;
        prevVRaw.current = vRaw;
        prevDt.current = dt;
      }

      draw();

      // Throttle the reactive snapshot to ~20 Hz; the canvas runs at full rate.
      if (now - lastSnapshot.current > 50) {
        lastSnapshot.current = now;
        const twoPi = 2 * Math.PI;
        const aNorm = ((aRad.current % twoPi) + twoPi) % twoPi;
        const startOff = autoFeedStartOffset.current;
        const grindProgress = atFinalSize.current
          ? 1
          : startOff > 1e-6
            ? Math.min(1, Math.max(0, (startOff - offset.current) / startOff))
            : 0;
        // CCS turns slower than the set rpm on parts of the revolution: use
        // the planned average for the ETA.
        const plan = currentCcsPlan();
        const feedPerSec =
          (g.infeedPerRevHundredthMm / 100) *
          (plan ? plan.avgRevPerSec : revPerSec.current);
        const etaSec = atFinalSize.current
          ? 0
          : autoFeed.current && feedPerSec > 1e-9
            ? offset.current / feedPerSec
            : null;
        const surfaceSpeedMmps = demand.current
          ? rotSpeed.current * sampleRevolution(demand.current.surfaceRate, camPhi())
          : null;
        const finishingPasses = atFinalSize.current
          ? Math.floor(finishRad.current / twoPi + 1e-9)
          : 0;
        setState({
          xMm: xMm.current,
          aDeg: (aNorm / twoPi) * 360,
          moving: rapidTarget.current != null || xHoming.current,
          aMoving: aTarget.current != null,
          homed: homed.current,
          wheelRadiusMm: wheelRadius.current,
          aZeroed: aZeroed.current,
          rotating: rotating.current,
          autoFeedStage: autoFeedStage.current,
          autoFeed: autoFeed.current,
          offsetMm: offset.current,
          atFinalSize: atFinalSize.current,
          pausedForFinish: pausedForFinish.current,
          finishingPasses,
          retracting: retracting.current,
          braking: braking.current,
          approaching: approaching.current,
          complete: complete.current,
          rpm: revPerSec.current * 60,
          maxRpm: maxRpm.current,
          rpmLimit: rpmLimit.current,
          grindProgress,
          etaSec,
          estop: estop.current,
          motorFault: motorFault.current,
          rotationDir: rotDir.current,
          speedMode: speedMode.current,
          surfaceSpeedMmps,
          cuttingSpeedMmps: cutSpeed.current,
          ccsConstMaxMmps: ccsMax.current,
          ccsAvgRpm: plan ? plan.avgRevPerSec * 60 : null,
          ccsHeld: plan ? plan.held : null,
        });
      }

      rafRef.current = requestAnimationFrame(step);
    };
    lastTime.current = performance.now();
    rafRef.current = requestAnimationFrame(step);
    return () => {
      if (rafRef.current != null) cancelAnimationFrame(rafRef.current);
    };
  }, [draw, carve, envelopeD, camPhi]);

  // Dev-only probe so end-to-end tests can sample the physics state.
  useEffect(() => {
    if (process.env.NODE_ENV === "production") return;
    const w = window as unknown as { __camGrinderProbe?: () => unknown };
    w.__camGrinderProbe = () => {
      const p = profileRef.current;
      // Deepest cut below the finished profile (mm), > 0 means the cam was hit.
      let overcut = 0;
      if (p) {
        const g = ground.current;
        for (let j = 0; j < g.length; j++) {
          overcut = Math.max(overcut, p.radii[j] - g[j]);
        }
      }
      return {
        x: xMm.current,
        offset: offset.current,
        rotating: rotating.current,
        approaching: approaching.current,
        autoFeed: autoFeed.current,
        autoFeedStage: autoFeedStage.current,
        atFinalSize: atFinalSize.current,
        finishingRevs: finishRad.current / (2 * Math.PI),
        braking: braking.current,
        retractLift: retractLift.current,
        syncRetract: syncRetract.current,
        retracting: retracting.current,
        complete: complete.current,
        overcut,
        maxD: envelopeMaxD.current,
        minD: envelopeMinD.current,
      };
    };
    return () => {
      delete w.__camGrinderProbe;
    };
  }, []);

  // Reset the stock when the profile changes.
  useEffect(() => {
    rebuildForProfile();
  }, [rebuildForProfile, profile]);

  // Re-analyze the X demand when the profile changes; re-cap on new limits.
  useEffect(() => {
    updateRpmLimit(true);
  }, [updateRpmLimit, profile]);
  useEffect(() => {
    updateRpmLimit(false);
  }, [updateRpmLimit, limits]);

  // --- Actions -------------------------------------------------------------
  const registerCanvas = useCallback((el: HTMLCanvasElement | null) => {
    canvasRef.current = el;
  }, []);

  const getXAccel = useCallback(() => xAccel.current, []);
  const getXSpeed = useCallback(() => xVel.current, []);

  const homeX = useCallback(() => {
    if (rotating.current || estop.current) return;
    if (hwRef.current) {
      // Real drive: enable X; the ClearPath homes on its own. The position is
      // adopted when the daemon reports "homed".
      if (xHoming.current) return;
      xManualTarget.current = null;
      rapidTarget.current = null;
      xV.current = 0;
      homed.current = false;
      xHoming.current = true;
      homingSince.current = performance.now();
      void postMotion({ cmd: "homeX" });
      return;
    }
    xManualTarget.current = null;
    rapidSpeed.current = limitsRef.current.x.program.speed;
    rapidTarget.current = cfgOf(configRef).xEndStopMm;
    homed.current = true; // position becomes known once the stop is reached
  }, []);

  // Move the X axis to an absolute position at the program speed.
  const setX = useCallback((mm: number) => {
    if (rotating.current || estop.current) return;
    if (hwRef.current && (!homed.current || xHoming.current)) return;
    xManualTarget.current = null;
    rapidSpeed.current = limitsRef.current.x.program.speed;
    rapidTarget.current = clamp(mm, cfgOf(configRef).xMinMm, cfgOf(configRef).xEndStopMm);
  }, []);

  // Move the A axis to an absolute angle at the program speed, taking the
  // shortest path (so e.g. 350° -> 10° turns 20° forward, not 340° back).
  const setA = useCallback((deg: number) => {
    if (rotating.current || estop.current) return;
    if (hwRef.current && !aEnabledRef.current) return;
    aManualTarget.current = null;
    const twoPi = 2 * Math.PI;
    const targetNorm = ((((deg * Math.PI) / 180) % twoPi) + twoPi) % twoPi;
    const curNorm = ((aRad.current % twoPi) + twoPi) % twoPi;
    let delta = targetNorm - curNorm;
    if (delta > Math.PI) delta -= twoPi;
    if (delta < -Math.PI) delta += twoPi;
    aTarget.current = aRad.current + delta;
  }, []);

  const calculateWheelSize = useCallback(() => {
    const cfg = configRef.current;
    if (!cfg || estop.current) return;
    const r = xMm.current - cfg.dressingDiamondOffsetMm;
    wheelRadius.current = r > 0 ? r : null;
    updateRpmLimit(true); // the X demand depends on the wheel size
  }, [updateRpmLimit]);

  const setAZero = useCallback(() => {
    if (estop.current) return;
    aTarget.current = null;
    aManualTarget.current = null;
    aV.current = 0;
    // Keep the motor coordinate continuous: re-zeroing must not move A.
    aMotorOffDeg.current += aRad.current / DEG;
    aRad.current = 0;
    aZeroed.current = true;
  }, []);

  const armGrind = useCallback(() => {
    rebuildForProfile();
    atFinalSize.current = false;
    pausedForFinish.current = false;
    offsetTarget.current = null;
    feedV.current = 0;
    finishRad.current = 0;
    autoFeed.current = false;
    autoFeedStage.current = false;
    autoFeedStartOffset.current = 0;
    retracting.current = false;
    syncRetract.current = false;
    retractT.current = 0;
    approaching.current = false;
    braking.current = false;
    retractLift.current = 0;
    complete.current = false;
    rapidTarget.current = null;
    aTarget.current = null;
    rotSpeed.current = 0;
    // The raw blank is a cylinder sitting one allowance above the cam nose; the
    // grind starts with the wheel just touching it. The wheel is NOT moved here —
    // it travels there at constant speed once the rotation starts. `offset` is the height of the grinding floor
    // above the base circle, fed down to 0 (final size): it crosses the allowance
    // when roughing ends and the finishing pass begins.
    const p = profileRef.current;
    const r = wheelRadius.current;
    if (p && r != null) {
      // Wheel-center distance at the nose (max) and base circle (min).
      const bins = p.radii.length;
      let maxD = -Infinity;
      let minD = Infinity;
      const SAMPLES = 360;
      for (let i = 0; i < SAMPLES; i++) {
        const phi = (i / SAMPLES) * 2 * Math.PI;
        const d = wheelContact(p.radii, bins, phi, 0, r).d;
        if (d > maxD) maxD = d;
        if (d < minD) minD = d;
      }
      envelopeMaxD.current = maxD;
      envelopeMinD.current = minD;
      const floorStart = maxD + cfgOf(configRef).grind.finishAllowanceMm;
      // The approach stops a safety distance before the nominal blank: real
      // raw stock may be larger, and the operator touches off by hand (Feed X).
      offset.current =
        floorStart - minD + cfgOf(configRef).grind.approachSafeDistanceMm;
      const blankRadius = floorStart - r;
      ground.current.fill(blankRadius);
    }
  }, [rebuildForProfile]);

  const startRotation = useCallback(() => {
    if (complete.current || estop.current) return;
    if (hwRef.current && !aEnabledRef.current) return;
    aTarget.current = null; // rotation takes over the A axis
    aManualTarget.current = null;
    aV.current = 0;
    rapidTarget.current = null; // the approach takes over the X axis
    xManualTarget.current = null;
    xV.current = 0;
    // Travel (constant speed) from wherever the wheel is to the synced position.
    approaching.current = true;
    rotating.current = true;
  }, []);

  // Remembered per browser (kiosk) across restarts.
  useEffect(() => {
    rotDir.current = loadRotationDir();
    setState((s) => ({ ...s, rotationDir: rotDir.current }));
  }, []);

  const setRotationDir = useCallback((dir: RotationDir) => {
    if (rotating.current) return;
    rotDir.current = dir;
    try {
      localStorage.setItem(ROTATION_DIR_KEY, dir);
    } catch {
      /* not persisted — fine */
    }
    setState((s) => ({ ...s, rotationDir: dir }));
  }, []);

  useEffect(() => {
    speedMode.current = loadSpeedMode();
    setState((s) => ({ ...s, speedMode: speedMode.current }));
    updateRpmLimit(false);
  }, [updateRpmLimit]);

  const setSpeedMode = useCallback(
    (mode: SpeedMode) => {
      if (rotating.current) return;
      speedMode.current = mode;
      try {
        localStorage.setItem(SPEED_MODE_KEY, mode);
      } catch {
        /* not persisted — fine */
      }
      updateRpmLimit(false); // CCS has its own (average-rpm) cap
      setState((s) => ({
        ...s,
        speedMode: mode,
        maxRpm: maxRpm.current,
        rpmLimit: rpmLimit.current,
        rpm: Math.min(s.rpm, maxRpm.current),
      }));
    },
    [updateRpmLimit],
  );

  const setCuttingSpeed = useCallback((mmps: number) => {
    const v = Math.max(0.1, mmps);
    cutSpeed.current = v;
    setState((s) => ({ ...s, cuttingSpeedMmps: v }));
  }, []);

  const setRpm = useCallback((rpm: number) => {
    const capped = Math.max(0, Math.min(rpm, maxRpm.current));
    revPerSec.current = capped / 60;
    setState((s) => ({ ...s, rpm: capped }));
  }, []);

  // Manual move by an exact amount — jog buttons (tap and hold) and the
  // handwheel all come through here, so they behave identically.
  const nudge = useCallback(
    (target: NudgeTarget, amount: number, source: NudgeSource) => {
      // Axis moves are queued as a target that the axis follows within the jog
      // / handwheel profile, so fast input can never exceed the axis limits.
      if (estop.current) return false;
      if (target === "x") {
        if (rapidTarget.current != null || rotating.current) return false;
        // Real drive: X only moves once it is enabled and homed.
        if (hwRef.current && (!homed.current || xHoming.current)) return false;
        xManualKin.current = limitsRef.current.x[source];
        const wanted = (xManualTarget.current ?? xMm.current) + amount;
        const next = clamp(wanted, cfgOf(configRef).xMinMm, cfgOf(configRef).xEndStopMm);
        xManualTarget.current = next;
        return Math.abs(next - wanted) > 1e-9;
      } else if (target === "a") {
        // Rotary axis: no soft limits.
        if (rotating.current) return false;
        if (hwRef.current && !aEnabledRef.current) return false;
        aTarget.current = null; // a manual move overrides a move-to-target
        aManualKin.current = limitsRef.current.a[source];
        aManualTarget.current =
          (aManualTarget.current ?? aRad.current) + amount * DEG;
        return false;
      } else {
        if (
          !rotating.current ||
          autoFeed.current ||
          retracting.current ||
          atFinalSize.current
        ) {
          return false;
        }
        // The offset moves X: follow the target within the X jog / handwheel
        // profile (speed also capped by the Feed X max speed).
        const k = limitsRef.current.x[source];
        offsetKin.current = { speed: Math.min(k.speed, limitsRef.current.feedJogMax), accel: k.accel };
        const wanted = (offsetTarget.current ?? offset.current) + amount;
        offsetTarget.current = Math.max(0, wanted);
        return wanted < 0;
      }
    },
    [],
  );

  const setOffset = useCallback((mm: number) => {
    if (
      !rotating.current ||
      retracting.current ||
      atFinalSize.current ||
      estop.current ||
      !Number.isFinite(mm)
    ) {
      return;
    }
    autoFeed.current = false; // a typed value overrides a running auto feed
    offsetKin.current = limitsRef.current.x.program;
    offsetTarget.current = Math.max(0, mm);
    setState((s) => ({ ...s, autoFeed: false }));
  }, []);

  const enterAutoFeed = useCallback(() => {
    if (
      !rotating.current ||
      retracting.current ||
      approaching.current ||
      estop.current
    ) {
      return;
    }
    autoFeedStage.current = true;
    autoFeed.current = false; // the auto-feed stage starts paused
    setState((s) => ({ ...s, autoFeedStage: true, autoFeed: false }));
  }, []);

  const setAutoFeed = useCallback((on: boolean) => {
    if (
      on &&
      (!autoFeedStage.current ||
        atFinalSize.current ||
        estop.current ||
        !rotating.current ||
        retracting.current ||
        approaching.current)
    ) {
      return;
    }
    // Capture the remaining offset on the FIRST engage so progress can be
    // reported (a pause / resume keeps counting from there).
    if (on && autoFeedStartOffset.current <= 1e-6) {
      autoFeedStartOffset.current = offset.current;
    }
    if (on) {
      // The auto feed takes over the offset (a running manual move hands its
      // velocity over smoothly).
      offsetTarget.current = null;
      pausedForFinish.current = false;
    }
    autoFeed.current = on;
    setState((s) => ({ ...s, autoFeed: on, pausedForFinish: pausedForFinish.current }));
  }, []);

  // Stop & retract. Phase 1: the rotation keeps running for `retractLiftSec`
  // and the wheel STAYS synchronized with the profile while it is lifted
  // `retractLiftMm` off the ground surface (S-curve), so the nose can never run
  // into it; X only moves out, never back in. Phase 2: the cam brakes
  // quickly (see brakeAccel), X still following the profile outward. Phase 3: with the cam
  // standing still, X moves linearly home; then the grind is complete.
  const stopGrind = useCallback(() => {
    if (retracting.current || estop.current) return;
    autoFeed.current = false;
    offsetTarget.current = null;
    feedV.current = 0;
    retracting.current = true;
    retractLift.current = 0;
    retractT.current = 0;
    if (!rotating.current) {
      rapidSpeed.current = limitsRef.current.x.program.speed;
      rapidTarget.current = parkX(cfgOf(configRef));
      return;
    }
    // X stops moving in from here on (see the retract ratchet in the loop):
    // brake whatever inward speed it has — the approach's own speed, or the
    // synchronized speed (profile / Feed X) of the last frame.
    holdX.current = xMm.current;
    holdV.current = Math.min(0, approaching.current ? xV.current : prevVRaw.current);
    approaching.current = false;
    xV.current = 0;
    syncRetract.current = true;
  }, []);

  const startGrind = useCallback(() => {
    if (complete.current) armGrind(); // reset the blank after a finished grind
    startRotation();
  }, [armGrind, startRotation]);

  const enablePressed = useCallback((canStart: boolean) => {
    if (retracting.current || estop.current) return;
    if (!rotating.current) {
      if (canStart && rapidTarget.current == null) startGrind();
      return;
    }
    if (!autoFeedStage.current) {
      enterAutoFeed();
      return;
    }
    if (atFinalSize.current) {
      stopGrind(); // finishing passes are ended by ear
      return;
    }
    setAutoFeed(!autoFeed.current);
  }, [enterAutoFeed, setAutoFeed, stopGrind, startGrind]);

  // Emergency stop: everything halts on the spot — no deceleration ramps (the
  // hardware E-stop also cuts the step signals, so the real axes stop dead).
  const triggerEstop = useCallback((kind: EstopKind) => {
    if (estop.current === "hard") return; // already the stronger state
    // Real drives: stop the step output dead and adopt where it stopped. (The
    // hard E-stop is handled server-side: drivers are disabled directly.)
    if (kind !== "hard" && hwRef.current) void postMotion({ cmd: "halt" });
    estop.current = kind;
    faultRetract.current = false;
    if (kind !== "motor") motorFault.current = null;
    rotating.current = false;
    rotSpeed.current = 0;
    autoFeed.current = false;
    autoFeedStage.current = false;
    retracting.current = false;
    syncRetract.current = false;
    retractT.current = 0;
    approaching.current = false;
    braking.current = false;
    retractLift.current = 0;
    holdV.current = 0;
    offsetTarget.current = null;
    feedV.current = 0;
    rapidTarget.current = null;
    aTarget.current = null;
    xManualTarget.current = null;
    aManualTarget.current = null;
    xV.current = 0;
    aV.current = 0;
    accelTest.current = null;
    if (kind === "hard") {
      // The drivers lost power: both positions must be re-established.
      homed.current = false;
      aZeroed.current = false;
      xHoming.current = false;
    }
  }, []);

  const resetEstop = useCallback(() => {
    if (hwRef.current) void postMotion({ cmd: "resume" });
    estop.current = null;
    motorFault.current = null;
  }, []);

  const triggerMotorFault = useCallback(
    (axis: Axis) => {
      if (estop.current === "hard") return; // the drivers are off anyway
      const prev = estop.current === "motor" ? motorFault.current : null;
      if (estop.current !== "motor") triggerEstop("motor");
      motorFault.current = { x: false, a: false, ...prev, [axis]: true };
    },
    [triggerEstop],
  );

  const resetMotorError = useCallback((axes: Axis[]) => {
    if (estop.current !== "motor") return;
    if (axes.includes("x")) {
      if (hwRef.current) void postMotion({ cmd: "resetDrive", axis: "x" });
      homed.current = false;
      xHoming.current = false;
    }
    if (axes.includes("a")) {
      if (hwRef.current) void postMotion({ cmd: "resetDrive", axis: "a" });
      aZeroed.current = false;
    }
    resetEstop();
    // Back to the start of the grind (fresh blank, idle card)…
    armGrind();
    // …and get the wheel away from the cam: straight out to the park position,
    // no synchronized lift-off and no A move (the cam stands still).
    if (homed.current && !xHoming.current) {
      retracting.current = true;
      faultRetract.current = true;
      rapidSpeed.current = limitsRef.current.x.program.speed;
      rapidTarget.current = parkX(cfgOf(configRef));
    }
  }, [resetEstop, armGrind]);

  const startAccelTest = useCallback((p: AccelTestParams) => {
    if (estop.current || rotating.current || rapidTarget.current != null) return false;
    if (p.axis === "x" && hwRef.current && (!homed.current || xHoming.current)) return false;
    if (p.axis === "a" && hwRef.current && !aEnabledRef.current) return false;
    accelTest.current = { ...p, next: 0, strokes: 0, ending: false };
    return true;
  }, []);

  const updateAccelTest = useCallback(
    (p: Partial<Pick<AccelTestParams, "speed" | "accel" | "run">>) => {
      const at = accelTest.current;
      if (!at || at.ending) return;
      Object.assign(at, p);
    },
    [],
  );

  const stopAccelTest = useCallback(() => {
    const at = accelTest.current;
    if (at) at.ending = true;
  }, []);

  const getAxisMotion = useCallback(
    (axis: Axis) =>
      axis === "x"
        ? { pos: xMm.current, vel: xV.current, strokes: accelTest.current?.strokes ?? 0 }
        : {
            pos: aRad.current / DEG,
            vel: aV.current / DEG,
            strokes: accelTest.current?.strokes ?? 0,
          },
    [],
  );

  const referencesLost = useCallback(() => {
    homed.current = false;
    aZeroed.current = false;
    xHoming.current = false;
  }, []);

  return {
    state,
    limits,
    registerCanvas,
    getXAccel,
    getXSpeed,
    homeX,
    setX,
    setA,
    calculateWheelSize,
    setAZero,
    armGrind,
    startRotation,
    setRpm,
    setRotationDir,
    setSpeedMode,
    setCuttingSpeed,
    nudge,
    setOffset,
    enterAutoFeed,
    setAutoFeed,
    enablePressed,
    startGrind,
    stopGrind,
    triggerEstop,
    resetEstop,
    triggerMotorFault,
    resetMotorError,
    referencesLost,
    startAccelTest,
    updateAccelTest,
    stopAccelTest,
    getAxisMotion,
  };
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}
