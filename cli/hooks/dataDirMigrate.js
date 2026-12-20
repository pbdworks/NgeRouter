// Shared data-dir migration: ~/.9router (legacy) -> ~/.ngerouter (current).
// Idempotent, best-effort, never throws. Used by every data-dir resolver so
// the server, updater, MITM and CLI hooks all agree on one location.
//
// Rules:
//  - DATA_DIR env always wins (no migration, no rename).
//  - If the new dir has content already, the legacy dir is left untouched.
//  - If only the legacy dir exists, it is renamed to the new name.
//  - If neither exists, callers create the new dir as before.
//
// Published as cli/hooks/dataDirMigrate.js (CJS) and imported by the ESM
// resolvers (src/lib/dataDir.js etc.) to avoid duplicating the logic.
const fs = require("fs");
const os = require("os");
const path = require("path");

const NEW_NAME = "ngerouter";
const LEGACY_NAME = "9router";

function defaultDataDir() {
  if (process.platform === "win32") {
    return path.join(process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming"), NEW_NAME);
  }
  return path.join(os.homedir(), `.${NEW_NAME}`);
}

function legacyDataDir() {
  if (process.platform === "win32") {
    return path.join(process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming"), LEGACY_NAME);
  }
  return path.join(os.homedir(), `.${LEGACY_NAME}`);
}

function dirHasContent(dir) {
  try {
    return fs.existsSync(dir) && fs.readdirSync(dir).length > 0;
  } catch {
    return false;
  }
}

let migrated = false;

// Returns the active data dir, migrating the legacy dir on first call this
// process when appropriate. Safe to call repeatedly (cached after first).
function resolveDataDir() {
  if (process.env.DATA_DIR) return process.env.DATA_DIR;

  const next = defaultDataDir();
  if (migrated) return next;
  migrated = true;

  try {
    if (dirHasContent(next)) return next; // already migrated / fresh install in use
    const legacy = legacyDataDir();
    if (dirHasContent(legacy)) {
      try {
        if (fs.existsSync(next) && !dirHasContent(next)) fs.rmdirSync(next);
      } catch {}
      fs.renameSync(legacy, next);
      try {
        console.log(`[ngerouter] migrated data dir: ${legacy} -> ${next}`);
      } catch {}
    }
  } catch (e) {
    try {
      console.warn(`[ngerouter] data dir migration skipped: ${e && e.message}`);
    } catch {}
  }
  return next;
}

module.exports = { resolveDataDir, defaultDataDir, legacyDataDir };
