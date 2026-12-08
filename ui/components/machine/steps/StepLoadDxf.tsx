"use client";

import { useState } from "react";
import { UsbDxfPicker } from "@/components/machine/UsbDxfPicker";
import { Button } from "@/components/ui/Button";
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
        <FolderIcon className="h-6 w-6 text-accent" />
        {fileName ? fileName : "Load DXF file…"}
      </Button>

      {parseError && <p className="text-sm text-danger">{parseError}</p>}

      {profile && (
        <dl className="grid grid-cols-3 gap-2 text-center font-mono text-sm">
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
    <div className="rounded-lg bg-surface-2 px-2 py-2">
      <div className="text-xs text-muted">{label}</div>
      <div className="text-base text-text">{value}</div>
    </div>
  );
}

function FolderIcon({ className = "" }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden>
      <path
        d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinejoin="round"
      />
    </svg>
  );
}
