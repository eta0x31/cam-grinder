import path from "node:path";

/**
 * Where the app keeps its machine data (config.yaml, config-history/, the
 * update log).
 *
 * On the Raspberry Pi the installer sets CAM_GRINDER_DATA_DIR to
 * /opt/cam-grinder/data, which lives outside the release directories, so
 * updates never touch it. In development it defaults to the repo root (one
 * level above the `ui/` working directory); those files are git-ignored.
 */
export const DATA_DIR = process.env.CAM_GRINDER_DATA_DIR
  ? path.resolve(process.env.CAM_GRINDER_DATA_DIR)
  : path.resolve(process.cwd(), "..");

/** Root of this release (the repo root: contains ui/, deploy/, RELEASE). */
export const RELEASE_DIR = path.resolve(process.cwd(), "..");
