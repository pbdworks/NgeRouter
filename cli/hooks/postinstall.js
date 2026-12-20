#!/usr/bin/env node

// Postinstall: warm-up SQLite deps into ~/.ngerouter/runtime so the first
// `ngerouter` start doesn't need network. Failure here is non-fatal —
// cli.js will retry at runtime if anything is missing.
// `npx ngerouter …` (npm_command=exec) is typically a one-shot `connect` — skip
// the runtime warm-up; cli.js self-heals it if the server is started later.
if (process.env.npm_command === "exec") process.exit(0);

const { ensureSqliteRuntime } = require("./sqliteRuntime");
const { ensureTrayRuntime } = require("./trayRuntime");

try {
  ensureSqliteRuntime({ silent: false });
  console.log("[ngerouter] runtime SQLite deps ready");
} catch (e) {
  console.warn(`[ngerouter] runtime warm-up skipped: ${e.message}`);
}

try {
  ensureTrayRuntime({ silent: false });
} catch (e) {
  console.warn(`[ngerouter] tray runtime skipped: ${e.message}`);
}

process.exit(0);
