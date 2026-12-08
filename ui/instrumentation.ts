/**
 * Server start hook (Next.js instrumentation). Installs the shutdown handler.
 *
 * Why: `next start` drains open requests on SIGTERM, but the kiosk keeps an
 * SSE stream (/api/mpg) open forever, so the server never exited and systemd
 * SIGKILLed everything after its stop timeout — motiond included, in the
 * middle of a PIO DMA transfer, which wedges the RP1 DMA channel until reboot.
 * Now: stop the hardware helpers cleanly, then exit.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { installShutdown } = await import("./lib/server/shutdown");
  installShutdown();
}
