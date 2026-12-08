import path from "node:path";

/** Drive label shown for the virtual dev stick in the USB picker. */
export const DEV_USB_DRIVE = "DEV-USB";

/**
 * Dev mode surfaces a local folder in the USB picker as a virtual USB stick so
 * cam profiles can be loaded without real removable media. It is on
 * automatically in development (`next dev`) and can be forced on elsewhere
 * (e.g. a production build during testing) by setting CAM_GRINDER_DEV_USB.
 *
 * The folder defaults to the repo's `test-cams` directory (one level up from the
 * `ui/` working directory); override it with CAM_GRINDER_DEV_CAMS_DIR.
 *
 * Returns the resolved folder path, or null when dev mode is off.
 */
export function getDevUsbDir(): string | null {
  const enabled =
    process.env.NODE_ENV !== "production" || !!process.env.CAM_GRINDER_DEV_USB;
  if (!enabled) return null;
  const override = process.env.CAM_GRINDER_DEV_CAMS_DIR;
  return override
    ? path.resolve(override)
    : path.resolve(process.cwd(), "..", "test-cams");
}
