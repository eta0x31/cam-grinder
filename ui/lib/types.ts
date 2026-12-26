/** Hard kinematic limits of one axis (what the drive + mechanics can do). */
export interface AxisLimits {
  /** Maximum speed: mm/s for X, deg/s for A. */
  maxSpeed: number;
  /** Maximum acceleration: mm/s² for X, deg/s² for A. */
  maxAccel: number;
}

/**
 * A motion profile is a fraction of the axis limits, in percent (1–100). Every
 * kind of motion derives its speed / acceleration from the per-axis maximum, so
 * tuning the machine means setting two numbers per axis and then only scaling.
 */
export interface MotionProfile {
  speedPct: number;
  accelPct: number;
}

/** Which motions get their own profile. */
export interface MotionProfiles {
  /**
   * Automatic moves of the program: homing, go-to-position, the approach to
   * the grind position, retract / park and the turn back to A 0.
   */
  program: MotionProfile;
  /** Manual jogging with the on-screen −/+ buttons (tap and hold). */
  jog: MotionProfile;
  /** Manual jogging with the MPG handwheel. */
  handwheel: MotionProfile;
  /** Cam rotation while grinding (A axis only): max rpm and spin-up ramp. */
  rotation: MotionProfile;
}

/** Machine configuration loaded from (and saved to) the repo-root `config.yaml`. */
export interface MachineConfig {
  /** Stepper steps for one full revolution of the rotary (A) axis. */
  aAxisSteps: number;
  /** Stepper steps per millimeter of the linear grinding-wheel (X) axis. */
  xAxisSteps: number;
  /**
   * Distance (mm) of the dressing diamond from the machine's real zero (the cam
   * rotation center). Used to derive the grinding-wheel radius: when the wheel
   * face just touches the diamond, wheelRadius = wheelCenterX − dressingDiamondOffset.
   */
  dressingDiamondOffsetMm: number;
  /**
   * X position (mm from the real zero) of the home / end stop. Homing drives
   * the wheel here, which establishes the X coordinate; it is also the upper X
   * soft limit and where the wheel parks after a grind.
   */
  xEndStopMm: number;
  /** Lower X soft limit (mm from the real zero) — the wheel never goes below. */
  xMinMm: number;
  /** Per-axis hard limits. */
  axes: { x: AxisLimits; a: AxisLimits };
  /** Percentages of the axis limits per kind of motion. */
  profiles: MotionProfiles;
  /** Grind process parameters (approach, retract, allowance, defaults). */
  grind: GrindProcess;
  /** Step/dir output to the drives (ui/server/motiond). */
  output: MotionOutput;
  /** Pendant / worklight timing. */
  pendant: PendantSettings;
}

/** Grind sequence parameters (see lib/machine/useMachine.ts). */
export interface GrindProcess {
  /**
   * Safety distance (mm): the start-rotation approach stops this far before
   * the nominal blank (nose + finishing allowance), so oversized raw stock is
   * not hit at approach speed. The operator touches off with Feed X.
   */
  approachSafeDistanceMm: number;
  /**
   * Stop & retract phase 1: duration (s) of the synchronized lift-off — the
   * cam keeps turning this long while the wheel lifts along an S-curve.
   */
  retractLiftSec: number;
  /** Stop & retract phase 1: lift-off distance (mm) before the cam brakes. */
  retractLiftMm: number;
  /**
   * Stop & retract phase 3: the wheel parks this far (mm) in front of the end
   * stop instead of driving back onto it — the drive must never press against
   * its homing stop, or it faults and the X reference is lost.
   */
  parkClearanceMm: number;
  /** Uniform roughing allowance (mm) left before the finishing phase. */
  finishAllowanceMm: number;
  /**
   * Pause the auto feed when the material offset reaches the finishing
   * allowance, so rpm / infeed can be set for the finishing cut.
   */
  pauseBeforeFinish: boolean;
  /** Rotation speed (rpm) preset at start-up. */
  defaultRpm: number;
  /** Cutting speed (mm/s) preset at start-up (constant-cutting-speed mode). */
  defaultCuttingSpeedMmps: number;
  /** Infeed per revolution (1/100 mm) preset at start-up. */
  defaultInfeedHundredthMm: number;
  /** Max speed (mm/s) of the manual Feed X jog during the approach. */
  feedJogMaxMmps: number;

}

/** Step/dir output settings of the step daemon (ui/server/motiond). */
export interface MotionOutput {
  /** Setpoint buffer of the step daemon (ms): smoothing vs. latency. */
  bufferMs: number;
  xInvertDir: boolean;
  aInvertDir: boolean;
  /** Driver enable input is active-low (false: high = enabled). */
  enableActiveLow: boolean;
}

/** Pendant + worklight timing (ui/server/pendant_gpio.py, lib/server/pendant.ts). */
export interface PendantSettings {
  /** Ignore a second Enable press within this time (contact bounce), ms. */
  enableLockoutMs: number;
  /** A new axis-selector position must be stable this long (ms). */
  axisDebounceMs: number;
  /** Blink the worklight when a handwheel detent is blocked by a soft limit. */
  blinkOnLimit: boolean;
  /** Worklight blink half period (ms). */
  blinkHalfPeriodMs: number;
  /** Keep blinking this long after the last blocked detent (ms). */
  limitBlinkHoldMs: number;
}

/** A 2D point in millimeters. */
export interface Point {
  x: number;
  y: number;
}

/** User-editable parameters for toolpath generation. */
export interface ToolpathSettings {
  /**
   * Material allowance in mm: how much larger (radially) the pre-milled blank
   * is compared to the finished cam. This is the total depth to grind away.
   */
  materialAllowanceMm: number;
  /**
   * Infeed per revolution in hundredths of a millimeter (1/100 mm).
   * Amount of material removed per full rotation of the cam.
   */
  infeedPerRevHundredthMm: number;
  /**
   * Number of finishing revolutions spent at the final dimension
   * (spark-out passes with zero additional infeed).
   */
  finalPasses: number;
  /** Grinding-wheel diameter in mm. Used for the simulation drawing only. */
  wheelDiameterMm: number;
}

/**
 * Live grinding parameters for the interactive grind step. Unlike
 * {@link ToolpathSettings} these drive the real-time simulation (and later the
 * machine), not an offline toolpath generation.
 */
export interface GrindSettings {
  /**
   * Automatic infeed per cam revolution in hundredths of a millimeter.
   * Applied once the operator enables the automatic feed, until the cam reaches
   * its final dimension.
   */
  infeedPerRevHundredthMm: number;
}

/**
 * One synchronized motion tick. Each axis moves by at most one step.
 *  +1 = step in the positive direction, -1 = negative, 0 = hold.
 * For the A axis +1 means forward rotation; for X +1 means moving the wheel
 * away from the rotation center (increasing radius).
 */
export interface Tick {
  a: -1 | 0 | 1;
  x: -1 | 0 | 1;
}

/**
 * Result of generating a toolpath. Ticks are stored as two compact Int8Arrays
 * (values -1/0/+1) because a single run can contain hundreds of thousands of
 * them; one object per tick would be far too heavy.
 */
export interface Toolpath {
  /** Per-tick A axis motion (-1/0/+1). */
  a: Int8Array;
  /** Per-tick X axis motion (-1/0/+1). */
  x: Int8Array;
  /** Number of ticks (length of `a` and `x`). */
  length: number;
  /** Total A steps emitted (equals revolutions * aAxisSteps). */
  totalASteps: number;
  /** Absolute X step position at the start (the machine's zero reference). */
  startXStepAbs: number;
  /** Peak X step position reached, relative to start. */
  maxXStep: number;
  /** Minimum X step position reached, relative to start. */
  minXStep: number;
  /** Revolutions spent roughing (spiraling the allowance down to zero). */
  roughingRevs: number;
  /** Revolutions spent finishing at final dimension. */
  finalPasses: number;
}
