import { diffParams } from "@/lib/machine/params";
import { motionHub } from "@/lib/server/motion";
import { pendantHub } from "@/lib/server/pendant";
import type { MachineConfig } from "@/lib/types";

/**
 * Make a saved config take effect in the running helper processes: steps and
 * limits are pushed into motiond live; options that motiond only reads at
 * start-up restart it; pendant timing restarts the GPIO helper.
 */
export async function applyConfigChange(before: MachineConfig | null, after: MachineConfig) {
  const changed = before ? diffParams(before, after).map((d) => d.param) : [];
  if (changed.some((p) => p.restart === "motiond")) await motionHub.restart();
  else await motionHub.reconfigure();
  await pendantHub.reconfigure();
}
