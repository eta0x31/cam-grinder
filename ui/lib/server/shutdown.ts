import { motionHub } from "@/lib/server/motion";
import { pendantHub } from "@/lib/server/pendant";

let installed = false;

/**
 * SIGTERM / SIGINT: stop motiond and the pendant helper cleanly, then end the
 * process.
 *
 * `process.exit()` does not return in `next start` (it hangs at exit, most
 * likely joining Next's native tokio runtime threads), which is why systemd
 * used to wait for its stop timeout and SIGKILL everything. Once the hardware
 * helpers are down there is nothing left to clean up, so the process kills
 * itself; the unit treats SIGKILL as a clean exit (SuccessExitStatus).
 */
export function installShutdown() {
  if (installed) return;
  installed = true;
  let exiting = false;
  const onSignal = (sig: NodeJS.Signals) => {
    if (exiting) return;
    exiting = true;
    console.log(`[server] ${sig}: stopping hardware helpers`);
    const end = () => {
      console.log("[server] hardware helpers stopped — exiting");
      process.kill(process.pid, "SIGKILL");
    };
    // Hard cap, in case a helper hangs: still well inside systemd's timeout.
    setTimeout(end, 6000).unref();
    void Promise.allSettled([motionHub.shutdown(), pendantHub.shutdown()]).then(end);
  };
  process.on("SIGTERM", onSignal);
  process.on("SIGINT", onSignal);
}
