"use client";

import { useState } from "react";
import type { MachineConfig } from "@/lib/types";
import type { SaveInfo } from "@/lib/useConfig";
import { MachineSettings } from "./MachineSettings";
import { AccelTest } from "./AccelTest";
import { MotorTest } from "./MotorTest";
import type { MachineController } from "@/lib/machine/useMachine";
import { NetworkSettings } from "./NetworkSettings";
import { SoftwareSettings } from "./SoftwareSettings";
import type { UseUpdate } from "@/lib/useUpdate";

type SettingsTab = "network" | "machine" | "speedTest" | "accelTest" | "software";

const TABS: { id: SettingsTab; label: string; icon: string }[] = [
  { id: "network", label: "Network", icon: "📶" },
  { id: "machine", label: "Machine", icon: "⚙️" },
  { id: "speedTest", label: "Speed test", icon: "🌀" },
  { id: "accelTest", label: "Acceleration test", icon: "📈" },
  { id: "software", label: "Software", icon: "⬆️" },
];

interface SettingsScreenProps {
  config: MachineConfig | null;
  onSaveConfig: (config: MachineConfig, info?: SaveInfo) => Promise<MachineConfig>;
  /** Restore a saved config version (Settings > Machine > History). */
  onRestoreConfig: (id: string) => Promise<MachineConfig>;
  /** The motor test was unlocked: X / A references are lost. */
  onMotorTestArmed: () => void;
  machine: MachineController;
  update: UseUpdate;
  onClose: () => void;
}

/**
 * Full-screen settings, opened from the machine-setup card. A tab strip along
 * the top switches between the settings pages; Close returns to the
 * workstation. Machine parameters are edited on a draft and saved as versions.
 */
export function SettingsScreen({
  config,
  onSaveConfig,
  onRestoreConfig,
  onMotorTestArmed,
  machine,
  update,
  onClose,
}: SettingsScreenProps) {
  const [tab, setTab] = useState<SettingsTab>("network");

  return (
    <div className="fixed inset-0 z-40 flex flex-col bg-bg">
      <header className="flex shrink-0 items-stretch gap-3 border-b border-border bg-surface px-4 pt-3">
        <div className="flex gap-2" role="tablist">
          {TABS.map((t) => {
            const active = t.id === tab;
            return (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setTab(t.id)}
                className={[
                  "flex items-center gap-2 whitespace-nowrap rounded-t-xl border border-b-0 px-4 py-3 text-lg font-semibold transition-colors",
                  active
                    ? "border-accent bg-bg text-accent"
                    : "border-transparent text-muted hover:text-text",
                ].join(" ")}
              >
                <span aria-hidden>{t.icon}</span>
                {t.label}
              </button>
            );
          })}
        </div>
        <button
          type="button"
          onClick={onClose}
          className="mb-3 ml-auto flex items-center gap-2 rounded-xl border border-border bg-surface-2 px-5 text-lg font-semibold active:bg-accent active:text-bg"
        >
          ✕ Close
        </button>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        {tab === "network" && <NetworkSettings />}
        {tab === "machine" && (
          <MachineSettings
            config={config}
            onSave={onSaveConfig}
            onRestore={onRestoreConfig}
          />
        )}
        {tab === "speedTest" && (
          <MotorTest config={config} onArmed={onMotorTestArmed} />
        )}
        {tab === "accelTest" && (
          <AccelTest config={config} machine={machine} onSaveConfig={onSaveConfig} />
        )}
        {tab === "software" && <SoftwareSettings update={update} />}
      </div>
    </div>
  );
}
