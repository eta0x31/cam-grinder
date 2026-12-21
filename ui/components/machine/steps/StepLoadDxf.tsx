"use client";

import { useState } from "react";
import { UsbDxfPicker } from "@/components/machine/UsbDxfPicker";
import { Button } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { NumberField } from "@/components/ui/NumberField";
import type { CamProfile } from "@/lib/profile";

interface StepLoadDxfProps {
  fileName: string | null;
  profile: CamProfile | null;
  parseError: string | null;
  /** Called with the selected file's name and raw DXF text. */
  onLoad: (name: string, text: string) => void;
  /** Static cam angle offset (deg) — the cam's base position. */
  camAngleOffset: number;
  onCamAngleOffsetChange: (deg: number) => void;
}

/** Load the cam profile from a DXF file on USB and set its base angle. */
export function StepLoadDxf({
  fileName,
  profile,
  parseError,
  onLoad,
  camAngleOffset,
  onCamAngleOffsetChange,
}: StepLoadDxfProps) {
  const [pickerOpen, setPickerOpen] = useState(false);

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
