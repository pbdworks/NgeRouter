#!/usr/bin/env bash
# NgeRouter one-liner installer (macOS / Linux)
#
#   curl -fsSL https://raw.githubusercontent.com/pbdworks/NgeRouter/master/install.sh | bash
#
# What it does:
#   1. Checks Node.js >= 20.18
#   2. Clones (or fast-forward updates) the source into ~/.local/share/ngerouter/source
#   3. Builds + packs the CLI bundle (npm run cli:pack)
#   4. Installs it globally into ~/.local  -> command: ngerouter (alias: 9router)
#   5. Makes sure ~/.local/bin is on PATH (adds it to .bashrc/.zshrc if needed)
#   6. Enables autostart (best effort) and starts the tray server on port 20128
#
# Env knobs:
#   NGEROUTER_REF=master         git branch/tag to install
#   NGEROUTER_PORT=20128         port for the first start
#   NGEROUTER_NO_START=1         don't start the server afterwards
#   NGEROUTER_NO_AUTOSTART=1     don't enable OS autostart
#   NGEROUTER_HOME=~/.local/share/ngerouter   install/source home
#
# Re-running this script updates an existing install (git pull --ff-only).

set -euo pipefail

REPO="https://github.com/pbdworks/NgeRouter.git"
REF="${NGEROUTER_REF:-master}"
PORT="${NGEROUTER_PORT:-20128}"
NG_HOME="${NGEROUTER_HOME:-$HOME/.local/share/ngerouter}"
SRC_DIR="$NG_HOME/source"
PREFIX="$HOME/.local"

log()  { printf '\n\033[1m▶ %s\033[0m\n' "$*"; }
ok()   { printf '  \033[32m✓\033[0m %s\n' "$*"; }
warn() { printf '  \033[33m!\033[0m %s\n' "$*"; }
die()  { printf '\n\033[31m✗ %s\033[0m\n' "$*" >&2; exit 1; }

command -v git >/dev/null 2>&1 || die "git is required but not found. Install git first, then re-run this installer."

# ---- 1. Node.js >= 20.18 ----------------------------------------------------
need_node() {
  command -v node >/dev/null 2>&1 || return 1
  local major minor
  major=$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)
  minor=$(node -p 'process.versions.node.split(".")[1]' 2>/dev/null || echo 0)
  [ "${major:-0}" -gt 20 ] || { [ "${major:-0}" -eq 20 ] && [ "${minor:-0}" -ge 18 ]; }
}

# Pick up nvm-installed node if this shell doesn't have it on PATH yet.
if ! need_node && [ -s "$HOME/.nvm/nvm.sh" ]; then
  # shellcheck disable=SC1091
  . "$HOME/.nvm/nvm.sh" >/dev/null 2>&1 || true
fi

if ! need_node; then
  die "Node.js >= 20.18 is required (found: $(command -v node >/dev/null && node --version || echo none)).
Install it from https://nodejs.org (or: nvm install 22 / brew install node), then re-run."
fi
ok "node $(node --version)"

# ---- 2. Source --------------------------------------------------------------
log "Fetching NgeRouter source ($REF)"
mkdir -p "$NG_HOME"
if [ -d "$SRC_DIR/.git" ]; then
  git -C "$SRC_DIR" fetch --depth 1 origin "$REF" >/dev/null 2>&1 || true
  git -C "$SRC_DIR" pull --ff-only origin "$REF" >/dev/null 2>&1 \
    || die "$SRC_DIR has local changes/conflicts. Resolve them or remove the folder, then re-run."
  ok "source updated"
else
  rm -rf "$SRC_DIR"
  git clone --depth 1 --branch "$REF" "$REPO" "$SRC_DIR" >/dev/null 2>&1 \
    || die "git clone failed (network?). Try manually: git clone $REPO"
  ok "source cloned -> $SRC_DIR"
fi

# ---- 3. Build + pack + install ---------------------------------------------
cd "$SRC_DIR"
log "Installing dependencies & building (this can take a few minutes)"
npm install --no-audit --no-fund >/dev/null 2>&1 || die "npm install failed — check the output above by re-running manually in $SRC_DIR"
npm run cli:pack >/dev/null 2>&1 || die "npm run cli:pack failed — check the output above by re-running manually in $SRC_DIR"

TARBALL=$(ls -t ./9router-*.tgz 2>/dev/null | head -n 1 || true)
[ -n "$TARBALL" ] || die "no 9router-*.tgz produced by cli:pack"
npm install -g --prefix "$PREFIX" "$TARBALL" >/dev/null 2>&1 || die "global install into $PREFIX failed"
ok "installed -> $PREFIX/bin/ngerouter (alias: 9router)"

# ---- 4. PATH -----------------------------------------------------------------
export PATH="$PREFIX/bin:$PATH"
case ":$PATH:" in
  *":$PREFIX/bin:"*) ;;
  *) warn "$PREFIX/bin is not on PATH yet" ;;
esac
for rc in "$HOME/.bashrc" "$HOME/.zshrc"; do
  [ -f "$rc" ] || continue
  if ! grep -q 'ngerouter.*\.local/bin\|\.local/bin.*ngerouter' "$rc" 2>/dev/null; then
    printf '\n# NgeRouter (added by install.sh)\nexport PATH="$HOME/.local/bin:$PATH"\n' >> "$rc"
    ok "added ~/.local/bin to PATH in $rc"
  fi
done

# ---- 5. Autostart + start (best effort) --------------------------------------
if [ "${NGEROUTER_NO_AUTOSTART:-}" != "1" ]; then
  if "$PREFIX/bin/ngerouter" --version >/dev/null 2>&1; then
    node -e "try{require('$PREFIX/lib/node_modules/9router/src/cli/tray/autostart.js').enableAutoStart()}catch(e){}" >/dev/null 2>&1 || true
    ok "autostart enabled (best effort)"
  fi
fi

if [ "${NGEROUTER_NO_START:-}" != "1" ]; then
  if (command -v ss >/dev/null && ss -ltn 2>/dev/null | grep -q ":$PORT ") || \
     (command -v netstat >/dev/null && netstat -an 2>/dev/null | grep -q ":$PORT "); then
    warn "port $PORT already in use — server not started (stop the old instance or use NGEROUTER_PORT)"
  else
    nohup "$PREFIX/bin/ngerouter" --tray --skip-update -p "$PORT" >"/tmp/ngerouter.log" 2>&1 &
    ok "server starting in tray on http://localhost:$PORT (log: /tmp/ngerouter.log)"
  fi
fi

log "Done 🎉"
printf '  Dashboard : http://localhost:%s/dashboard\n' "$PORT"
printf '  Endpoint  : http://localhost:%s/v1\n' "$PORT"
printf '  Command   : ngerouter --tray --skip-update -p %s\n' "$PORT"
printf '  Open a new terminal so the updated PATH applies.\n'
printf '  To update later: re-run this same curl command.\n'
