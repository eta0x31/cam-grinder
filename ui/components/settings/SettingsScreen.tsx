"use client";

import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { Icon, type IconName } from "@/components/ui/Icon";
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

const TABS: { id: SettingsTab; label: string; icon: IconName }[] = [
  { id: "network", label: "Network", icon: "wifi" },
  { id: "machine", label: "Machine", icon: "sliders" },
  { id: "speedTest", label: "Speed test", icon: "gauge" },
  { id: "accelTest", label: "Acceleration test", icon: "chart" },
  { id: "software", label: "Software", icon: "download" },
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
      <header className="flex shrink-0 items-center gap-4 border-b border-border bg-surface px-4">
        <div className="flex gap-1 self-stretch pt-3" role="tablist">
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
                  "-mb-px flex items-center gap-2.5 whitespace-nowrap rounded-t-xl border border-b-0 px-4 py-3 text-lg font-semibold transition-colors",
                  active
                    ? "border-border bg-bg text-accent"
                    : "border-transparent text-muted hover:text-text",
                ].join(" ")}
              >
                <Icon name={t.icon} />
                {t.label}
              </button>
            );
          })}
        </div>
        {/* Same box as the tabs (pt-3 + tab height), so Close lines up with
            the tab labels. */}
        <div className="ml-auto flex items-center self-stretch pt-3">
          <Button variant="secondary" size="sm" icon="close" onClick={onClose}>
            Close
          </Button>
        </div>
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
