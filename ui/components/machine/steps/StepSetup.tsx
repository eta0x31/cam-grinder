"use client";

import { Button } from "@/components/ui/Button";
import type { MachineController } from "@/lib/machine/useMachine";
import type { MachineConfig } from "@/lib/types";

interface StepSetupProps {
  machine: MachineController;
  config: MachineConfig | null;
  /** Open the full-screen settings (network, machine limits). */
  onOpenSettings: () => void;
}

/**
 * Machine setup tab. Jogging is done with the ±/numpad on the axis readout; this
 * tab just holds the three setup actions:
 *  - Home X: drive the wheel into the end stop to establish the X zero.
 *  - Wheel dressed: compute the wheel radius from the current X and the diamond.
 *  - Zero A: set the current rotary angle as A zero.
 * plus the entry to the full-screen settings.
 */
export function StepSetup({ machine, config, onOpenSettings }: StepSetupProps) {
  const { state, homeX, calculateWheelSize, setAZero } = machine;

  return (
    <div className="flex flex-1 flex-col gap-4">
      <section className="flex flex-col gap-1">
        <Button
          variant={state.homed ? "secondary" : "primary"}
          className="w-full"
          disabled={state.moving || state.rotating}
          onClick={homeX}
        >
          {state.moving
            ? "⏳ Homing…"
            : state.homed
              ? "✓ X homed — re-home"
              : "⌂ Home X axis"}
        </Button>
      </section>

      <section className="flex flex-col gap-1">
        <Button
          variant={state.wheelRadiusMm != null ? "secondary" : "primary"}
          className="w-full"
          disabled={!state.homed || state.moving}
          onClick={calculateWheelSize}
        >
          {state.wheelRadiusMm != null
            ? "✓ Wheel dressed — measure again"
            : "📐 Wheel dressed"}
        </Button>
        <p className="px-1 text-xs text-muted">
          Jog the wheel onto the diamond (
          {config ? `${config.dressingDiamondOffsetMm} mm from zero` : "—"}) with
          the X ± buttons, then confirm.
          {state.wheelRadiusMm != null && (
            <>
              {" "}
              <span className="font-mono text-text">
                Ø {(state.wheelRadiusMm * 2).toFixed(2)} mm
              </span>
            </>
          )}
        </p>
      </section>

      <section className="flex flex-col gap-1">
        <Button
          variant={state.aZeroed ? "secondary" : "primary"}
          className="w-full"
          disabled={state.rotating}
          onClick={setAZero}
        >
          {state.aZeroed ? "✓ A zeroed — set again" : "⊙ Zero A axis"}
        </Button>
        <p className="px-1 text-xs text-muted">
          Rotate the cam to the start angle with the A ± buttons, then set it as
          zero.
        </p>
      </section>

      <section className="mt-auto border-t border-border pt-4">
        <Button
          variant="ghost"
          className="w-full"
          disabled={state.moving || state.rotating}
          onClick={onOpenSettings}
        >
          ⚙ Settings
        </Button>
      </section>
    </div>
  );
}
