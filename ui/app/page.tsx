"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { AxisReadout } from "@/components/machine/AxisReadout";
import { MachineView } from "@/components/machine/MachineView";
import { TabBar, type TabDef } from "@/components/machine/Tabs";
import { SettingsScreen } from "@/components/settings/SettingsScreen";
import { UpdateDialog } from "@/components/update/UpdateDialog";
import { StepGrind } from "@/components/machine/steps/StepGrind";
import { StepLoadDxf } from "@/components/machine/steps/StepLoadDxf";
import { StepSetup } from "@/components/machine/steps/StepSetup";
import { parseDxf } from "@/lib/dxf/parse";
import { useMachine, type EstopKind, type MotorFault } from "@/lib/machine/useMachine";
import { buildProfile, type CamProfile } from "@/lib/profile";
import type { GrindSettings } from "@/lib/types";
import { useConfig } from "@/lib/useConfig";
import { reportMachineLocked, usePendant, type PendantInfo } from "@/lib/useMpg";
import { useUpdate } from "@/lib/useUpdate";

/** Until the machine config is loaded (then: its start-up default). */
const DEFAULT_GRIND: GrindSettings = {
  infeedPerRevHundredthMm: 5,
};

type TabId = "setup" | "load" | "grind";

/**
 * Unified cam-grinder workstation: icon tabs on the left switch between machine
 * setup, loading the cam profile and grinding; the machine visualization on the
 * right (axis readout, view) reflects the (currently mocked)
 * machine state at all times.
 */
export default function Home() {
  const {
    config,
    error: configError,
    loading: configLoading,
    save: saveConfig,
    restore: restoreConfig,
  } = useConfig();
  const [settingsOpen, setSettingsOpen] = useState(false);

  const [fileName, setFileName] = useState<string | null>(null);
  const [profile, setProfile] = useState<CamProfile | null>(null);
  const [parseError, setParseError] = useState<string | null>(null);
  const [grind, setGrind] = useState<GrindSettings>(DEFAULT_GRIND);
  // Take the start-up infeed from the machine config once it is loaded.
  const [grindSeeded, setGrindSeeded] = useState(false);
  if (config && !grindSeeded) {
    setGrindSeeded(true);
    setGrind({ infeedPerRevHundredthMm: config.grind.defaultInfeedHundredthMm });
  }
  const [camAngleOffset, setCamAngleOffset] = useState(0);
  const [tab, setTab] = useState<TabId>("setup");

  // The setup tab frames the wheel + dressing diamond; the others frame the cam.
  const machine = useMachine({
    profile,
    config,
    grind,
    viewFocus: tab === "setup" ? "setup" : "cam",
    camAngleOffsetDeg: camAngleOffset,
  });
  const { state } = machine;
  const pendant = usePendant();
  const update = useUpdate();

  // Hardware E-stop (GPIO4 low) is coupled to the machine's E-stop: pressing it
  // latches a "hard" E-stop (drivers lose power). It cannot be reset on screen;
  // releasing it clears the E-stop and jumps to the setup tab, where X has to be
  // homed and A zeroed again.
  const hwEstop = pendant.present && !pendant.estopOk;
  const { triggerEstop, resetEstop } = machine;
  const hwEstopWas = useRef(false);
  useEffect(() => {
    if (hwEstop) {
      triggerEstop("hard");
    } else if (hwEstopWas.current) {
      resetEstop();
      setTab("setup");
    }
    hwEstopWas.current = hwEstop;
  }, [hwEstop, triggerEstop, resetEstop]);
  const estopActive = state.estop != null;
  // Worklight = "the machine can be moved": off during every E-stop. The
  // pendant E-stop is seen by the server itself; soft / motor-error E-stops
  // are reported (again whenever the pendant link comes back, e.g. after a
  // server restart).
  useEffect(() => {
    reportMachineLocked(estopActive);
  }, [estopActive, pendant.present]);

  // Motor monitoring (ClearPath HLFB, high = healthy) — active only during the
  // synchronous grind. A drop (even one that is already over: the helper
  // counts falling edges) or a low line stops everything like a soft E-stop.
  const { triggerMotorFault, resetMotorError } = machine;
  const hlfbSeen = useRef({ x: pendant.hlfbXDrops, a: pendant.hlfbADrops });
  useEffect(() => {
    const seen = hlfbSeen.current;
    hlfbSeen.current = { x: pendant.hlfbXDrops, a: pendant.hlfbADrops };
    if (!pendant.present || !state.rotating) return;
    // "> seen": a restarted helper counts from 0 again — not a fault.
    if (!pendant.hlfbX || pendant.hlfbXDrops > seen.x) triggerMotorFault("x");
    if (!pendant.hlfbA || pendant.hlfbADrops > seen.a) triggerMotorFault("a");
  }, [
    pendant.present,
    pendant.hlfbX,
    pendant.hlfbA,
    pendant.hlfbXDrops,
    pendant.hlfbADrops,
    state.rotating,
    triggerMotorFault,
  ]);

  const canStart =
    profile != null &&
    state.homed &&
    state.wheelRadiusMm != null &&
    state.aZeroed &&
    !estopActive;

  // Pendant Enable button (momentary): on the grind tab it starts the
  // synchronous rotation, confirms the approach, then toggles the automatic
  // infeed (play / pause); at final size (finishing passes, ended by ear) it
  // finishes the grind (Stop & retract). Rising edge only, with a short
  // lock-out against contact bounce.
  const { enablePressed } = machine;
  const enableWas = useRef(false);
  const lastEnablePress = useRef(0);
  useEffect(() => {
    // While the settings are open (motor test: Enable = hold-to-run) the
    // button must not act on the grind.
    // Same while the update dialog is open.
    const pressed =
      pendant.present && pendant.enable && !settingsOpen && update.phase === "closed";
    if (pressed && !enableWas.current) {
      const now = performance.now();
      // Ignore a second press within the lock-out (contact bounce).
      if (now - lastEnablePress.current > (config?.pendant.enableLockoutMs ?? 300)) {
        lastEnablePress.current = now;
        // Starting the rotation from Enable only on the grind tab, so a press
        // in setup / load can never set the cam turning.
        enablePressed(tab === "grind" && canStart);
      }
    }
    enableWas.current = pressed;
  }, [pendant.present, pendant.enable, enablePressed, settingsOpen, update.phase, config, tab, canStart]);

  // Grind state drives both the top-right readout and the tab locking.
  const grindActive = state.rotating || state.autoFeed || state.retracting;
  const readoutMode = state.complete
    ? "axes"
    : state.retracting && !state.rotating
      ? "axes" // cam stopped, wheel moving home — show X/A
      : state.autoFeedStage || state.atFinalSize
        ? "rotation-infeed"
        : state.rotating
          ? "rotation-feed"
          : "axes";

  const handleDxf = (name: string, text: string) => {
    setParseError(null);
    try {
      const geometry = parseDxf(text);
      if (geometry.points.length === 0) {
        throw new Error("No supported geometry found in this DXF.");
      }
      setProfile(buildProfile(geometry.polylines));
      setFileName(name);
    } catch (err) {
      setProfile(null);
      setFileName(null);
      setParseError((err as Error).message);
    }
  };

  // While grinding is running the first two tabs are locked.
  const tabs: TabDef[] = useMemo(
    () => [
      {
        id: "setup",
        label: "Set up machine",
        icon: <Icon name="wrench" className="h-8 w-8" strokeWidth={1.6} />,
        disabled: grindActive || estopActive,
      },
      {
        id: "load",
        label: "Load cam profile",
        icon: <Icon name="file" className="h-8 w-8" strokeWidth={1.6} />,
        disabled: grindActive || estopActive,
      },
      {
        id: "grind",
        label: "Grind cam",
        icon: <Icon name="grind" className="h-8 w-8" strokeWidth={1.6} />,
        disabled: estopActive,
      },
    ],
    [grindActive, estopActive],
  );

  const activeTab = tabs.find((t) => t.id === tab)!;

  return (
    <main className="flex h-dvh flex-col">
      <div className="grid min-h-0 flex-1 grid-cols-1 gap-4 p-4 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]">
        {/* Left: icon tabs + active tab content */}
        <div className="relative flex min-h-0 flex-col gap-4 overflow-hidden">
          {configLoading && (
            <p className="text-muted">Loading machine config…</p>
          )}
          {configError && (
            <p className="rounded-xl border border-danger/50 bg-danger/10 p-3 text-danger">
              Config error: {configError}
            </p>
          )}

          <TabBar
            tabs={tabs}
            active={tab}
            onSelect={(id) => setTab(id as TabId)}
          />

          <section className="flex min-h-0 flex-1 flex-col overflow-y-auto rounded-2xl border border-border bg-surface p-4">
            <h2 className="mb-4 text-lg font-semibold">{activeTab.label}</h2>

            {tab === "setup" && (
              <StepSetup
                machine={machine}
                config={config}
                onOpenSettings={() => setSettingsOpen(true)}
              />
            )}
            {tab === "load" && (
              <StepLoadDxf
                fileName={fileName}
                profile={profile}
                parseError={parseError}
                onLoad={handleDxf}
                camAngleOffset={camAngleOffset}
                onCamAngleOffsetChange={setCamAngleOffset}
                wheelRadiusMm={state.wheelRadiusMm}
              />
            )}
            {tab === "grind" && (
              <StepGrind
                machine={machine}
                canStart={canStart}
              />
            )}
          </section>

          {state.estop && (
            <EstopPanel
              kind={state.estop}
              motorFault={state.motorFault}
              pendant={pendant}
              onReset={resetEstop}
              onResetMotorError={() => {
                resetMotorError([]);
                setTab("grind");
              }}
              onResetDrives={(axes) => {
                resetMotorError(axes);
                setTab("setup");
              }}
            />
          )}
        </div>

        {/* Right: axis readout and machine visualization (fills the rest) */}
        <div className="flex min-h-0 flex-col gap-4">
          <AxisReadout
            machine={machine}
            pendant={pendant}
            mode={readoutMode}
            grind={grind}
            onGrindChange={setGrind}
          />
          <MachineView
            machine={machine}
            onEstop={() => triggerEstop("soft")}
          />
        </div>
      </div>

      {settingsOpen && (
        <SettingsScreen
          config={config}
          onSaveConfig={saveConfig}
          onRestoreConfig={restoreConfig}
          onMotorTestArmed={machine.referencesLost}
          machine={machine}
          update={update}
          onClose={() => setSettingsOpen(false)}
        />
      )}
      <UpdateDialog update={update} machineBusy={state.rotating || state.moving} />
    </main>
  );
}

/**
 * Covers the left column while the E-stop is latched (locks the tabs and all
 * step actions). A soft E-stop is reset here; a hard (pendant) E-stop clears
 * itself when the button is released.
 */
function EstopPanel({
  kind,
  motorFault,
  pendant,
  onReset,
  onResetMotorError,
  onResetDrives,
}: {
  kind: EstopKind;
  motorFault: MotorFault | null;
  pendant: PendantInfo;
  onReset: () => void;
  onResetMotorError: () => void;
  onResetDrives: (axes: ("x" | "a")[]) => void;
}) {
  if (kind === "motor") {
    return (
      <MotorErrorPanel
        fault={motorFault ?? { x: false, a: false }}
        pendant={pendant}
        onReset={onResetMotorError}
        onResetDrives={onResetDrives}
      />
    );
  }
  const hard = kind === "hard";
  return (
    <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-4 rounded-2xl border-2 border-danger bg-surface p-6 text-center">
      <Icon name="warning" className="h-16 w-16 text-danger" strokeWidth={1.5} />
      <span className="text-4xl font-bold tracking-wide text-danger">
        EMERGENCY STOP
      </span>
      <span className="text-sm font-semibold uppercase tracking-wide text-muted">
        {hard ? "Pendant E-stop pressed" : "Soft E-stop"}
      </span>
      {hard ? (
        <>
          <p className="max-w-md text-sm text-muted">
            The stepper drivers are without power and the axes may have moved.
            After releasing, home the X axis and zero the A axis again.
          </p>
          <p className="rounded-xl border border-warning/50 bg-warning/10 px-4 py-2 text-sm font-semibold text-warning">
            Release the E-stop button on the pendant to continue.
          </p>
        </>
      ) : (
        <>
          <p className="max-w-md text-sm text-muted">
            All motion stopped and the grind was aborted. The drivers stay
            powered, so the axis positions are kept.
          </p>
          <Button
            variant="danger"
            className="mt-2 w-full max-w-sm"
            icon="refresh"
            onClick={onReset}
          >
            Reset E-stop
          </Button>
        </>
      )}
    </div>
  );
}

/**
 * Motor error (ClearPath HLFB went low during the grind). Two cases, decided
 * live from the HLFB lines:
 *  - the signal came back (the motor briefly did not hold its position):
 *    everything is stopped, Reset continues like after a soft E-stop;
 *  - the signal stays low (drive in shutdown): the drive has to be disabled to
 *    clear the fault, and the axis homed (X) / zeroed (A) again.
 */
function MotorErrorPanel({
  fault,
  pendant,
  onReset,
  onResetDrives,
}: {
  fault: MotorFault;
  pendant: PendantInfo;
  onReset: () => void;
  onResetDrives: (axes: ("x" | "a")[]) => void;
}) {
  const axes = (["x", "a"] as const).filter((ax) => fault[ax]);
  const stillLow = axes.filter((ax) => (ax === "x" ? !pendant.hlfbX : !pendant.hlfbA));
  const name = (ax: "x" | "a") => (ax === "x" ? "X axis" : "A axis");
  const list = (l: readonly ("x" | "a")[]) => l.map(name).join(" + ");
  const latched = stillLow.length > 0;
  return (
    <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-4 rounded-2xl border-2 border-danger bg-surface p-6 text-center">
      <Icon name="warning" className="h-16 w-16 text-danger" strokeWidth={1.5} />
      <span className="text-4xl font-bold tracking-wide text-danger">MOTOR ERROR</span>
      <span className="text-sm font-semibold uppercase tracking-wide text-muted">
        {list(axes) || "Drive fault"}
      </span>
      <div className="flex gap-3">
        {axes.map((ax) => {
          const low = stillLow.includes(ax);
          return (
            <span
              key={ax}
              className={`rounded-xl border px-4 py-2 text-sm font-bold ${
                low
                  ? "border-danger bg-danger/10 text-danger"
                  : "border-warning/50 bg-warning/10 text-warning"
              }`}
            >
              {ax.toUpperCase()}: {low ? "fault active" : "signal back"}
            </span>
          );
        })}
      </div>
      {latched ? (
        <>
          <p className="max-w-md text-sm text-muted">
            The {list(stillLow)} drive still reports a fault. All motion stopped and
            the grind was aborted. The drive must be disabled to clear the fault;
            afterwards {stillLow.includes("x") ? "home the X axis" : ""}
            {stillLow.length > 1 ? " and " : ""}
            {stillLow.includes("a") ? "zero the A axis" : ""} again.
            {!stillLow.includes("x") &&
              " The wheel then retracts to the park position (the cam does not turn)."}
          </p>
          <Button
            variant="danger"
            className="mt-2 w-full max-w-md"
            icon="power"
            onClick={() => onResetDrives(stillLow)}
          >
            Disable {list(stillLow)} drive &amp; re-home
          </Button>
        </>
      ) : (
        <>
          <p className="max-w-md text-sm text-muted">
            The motor briefly did not hold its position. All motion stopped and the
            grind was aborted. The drive is healthy again and the positions are
            kept. Reset retracts the wheel to the park position (the cam does not
            turn) and resets the grind.
          </p>
          <Button
            variant="danger"
            className="mt-2 w-full max-w-sm"
            icon="refresh"
            onClick={onReset}
          >
            Reset motor error
          </Button>
        </>
      )}
    </div>
  );
}
