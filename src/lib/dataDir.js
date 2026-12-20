import fs from "node:fs";
import path from "path";
import { createRequire } from "node:module";

const APP_NAME = "ngerouter";
const requireCjs = createRequire(import.meta.url);
const { resolveDataDir } = requireCjs("../../cli/hooks/dataDirMigrate.js");

function defaultDir() {
  return resolveDataDir();
}

export function getDataDir() {
  const configured = process.env.DATA_DIR;
  if (!configured) return defaultDir();

  // On Windows, ignore Unix-style absolute paths (e.g. /var/lib/...) that come
  // from a Linux-targeted .env or Docker config — they are not valid here.
  if (process.platform === "win32" && /^\//.test(configured)) {
    console.warn(`[DATA_DIR] '${configured}' is a Unix path on Windows → fallback to default`);
    return defaultDir();
  }

  try {
    fs.mkdirSync(configured, { recursive: true });
    return configured;
  } catch (e) {
    if (e?.code === "EACCES" || e?.code === "EPERM") {
      console.warn(`[DATA_DIR] '${configured}' not writable → fallback default data dir`);
      return defaultDir();
    }
    throw e;
  }
}

export const DATA_DIR = getDataDir();
