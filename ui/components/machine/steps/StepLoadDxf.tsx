"use client";

import { useMemo, useState } from "react";
import { UsbDxfPicker } from "@/components/machine/UsbDxfPicker";
import { Button } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { NumberField } from "@/components/ui/NumberField";
import type { CamProfile } from "@/lib/profile";
import { maxWheelRadius } from "@/lib/toolpath/maxWheel";

interface StepLoadDxfProps {
  fileName: string | null;
  profile: CamProfile | null;
  parseError: string | null;
  /** Called with the selected file's name and raw DXF text. */
  onLoad: (name: string, text: string) => void;
  /** Static cam angle offset (deg) — the cam's base position. */
  camAngleOffset: number;
  onCamAngleOffsetChange: (deg: number) => void;
  /** Measured grinding-wheel radius (mm), null until dressed in setup. */
  wheelRadiusMm: number | null;
}

/** Load the cam profile from a DXF file on USB and set its base angle. */
export function StepLoadDxf({
  fileName,
  profile,
  parseError,
  onLoad,
  camAngleOffset,
  onCamAngleOffsetChange,
  wheelRadiusMm,
}: StepLoadDxfProps) {
  const [pickerOpen, setPickerOpen] = useState(false);
  const maxRadius = useMemo(
    () => (profile ? maxWheelRadius(profile) : null),
    [profile],
  );

  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm text-muted">
        Import the finished cam outline as a DXF (closed polyline or spline,
        centered on the rotation axis, in millimeters) from a USB stick.
      </p>

      <Button
        variant="secondary"
        className="w-full"
        onClick={() => setPickerOpen(true)}
      >
        <Icon name="folder" className="h-[1.2em] w-[1.2em] text-accent" />
        <span className="truncate">{fileName ? fileName : "Load DXF file…"}</span>
      </Button>

      {parseError && <p className="text-sm text-danger">{parseError}</p>}

      {profile && (
        <dl className="grid grid-cols-3 gap-3">
          <Stat label="Base Ø" value={(profile.minRadius * 2).toFixed(1)} />
          <Stat label="Peak R" value={profile.maxRadius.toFixed(1)} />
          <Stat
            label="Lift"
            value={(profile.maxRadius - profile.minRadius).toFixed(2)}
          />
        </dl>
      )}

      <NumberField
        label="Cam angle offset"
        hint="Rotates the cam to its base position for all calculations"
        unit="deg"
        value={camAngleOffset}
        decimals={1}
        allowNegative
        onChange={onCamAngleOffsetChange}
      />

      {profile && (
        <WheelSizeCard maxRadiusMm={maxRadius} wheelRadiusMm={wheelRadiusMm} />
      )}

      <UsbDxfPicker
        open={pickerOpen}
        onClose={() => setPickerOpen(false)}
        onPick={onLoad}
      />
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-col gap-1 rounded-xl bg-surface-2 px-4 py-3">
      <dt className="text-xs font-semibold uppercase tracking-wide text-muted">
        {label}
      </dt>
      <dd className="font-mono text-lg tabular-nums text-text">
        {value} <span className="text-sm text-muted">mm</span>
      </dd>
    </div>
  );
}

/**
 * Largest wheel that can grind the loaded profile (limited by its concave
 * flanks). Turns into a warning when the measured wheel is larger.
 */
function WheelSizeCard({
  maxRadiusMm,
  wheelRadiusMm,
}: {
  maxRadiusMm: number | null;
  wheelRadiusMm: number | null;
}) {
  // Round the limit down so the displayed value is always safe.
  const maxDia = maxRadiusMm != null ? Math.floor(maxRadiusMm * 20) / 10 : null;
  const wheelDia = wheelRadiusMm != null ? wheelRadiusMm * 2 : null;
  const tooLarge = maxDia != null && wheelDia != null && wheelDia > maxDia;

  return (
    <div
      className={`flex items-start gap-3 rounded-xl border px-4 py-3 ${
        tooLarge ? "border-warning/50 bg-warning/10" : "border-border bg-surface-2"
      }`}
    >
      <Icon
        name={tooLarge ? "warning" : "diamond"}
        className={`mt-0.5 h-[1.4em] w-[1.4em] ${tooLarge ? "text-warning" : "text-accent"}`}
      />
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div className="flex items-baseline justify-between gap-3">
          <span
            className={`text-xs font-semibold uppercase tracking-wide whitespace-nowrap ${
              tooLarge ? "text-warning" : "text-muted"
            }`}
          >
            {tooLarge ? "Wheel too large" : "Max. wheel Ø"}
          </span>
          <span className="font-mono text-lg tabular-nums whitespace-nowrap text-text">
            {maxDia != null ? (
              <>
                {maxDia.toFixed(1)} <span className="text-sm text-muted">mm</span>
              </>
            ) : (
              <span className="text-muted">no limit</span>
            )}
          </span>
        </div>
        <p className={`text-sm ${tooLarge ? "text-warning" : "text-muted"}`}>
          {tooLarge
            ? `The wheel (Ø ${wheelDia!.toFixed(2)} mm) cannot reach into the concave flanks — the cam will not be ground to shape. Use a wheel of at most Ø ${maxDia!.toFixed(1)} mm.`
            : maxDia == null
              ? "The profile has no concave flanks — any wheel size works."
              : wheelDia != null
                ? `Current wheel Ø ${wheelDia.toFixed(2)} mm fits the concave flanks.`
                : "Limited by the concave flanks. Wheel not measured yet."}
        </p>
      </div>
    </div>
  );
}
