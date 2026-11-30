#!/usr/bin/env bash
#
# run_tests.sh - install what's needed, then open an incognito browser window with
# this extension loaded, so you can check a change by eye.
#
# Usage:  ./run_tests.sh             incognito Chromium window (Playwright's build)
#         ./run_tests.sh --browser   your real Chrome, normal window (see dev/openBrowser.mjs)
#         ./run_tests.sh --browser --setup   same, after guiding the one-time "Load unpacked"
#
# Steps:
#   1. Make sure Node.js 18+ is installed (installs it with Homebrew if missing).
#   2. Install the Playwright dependency in e2e/ and download its Chromium.
#   3. Launch Chromium in incognito mode with the extension loaded and allowed in incognito
#      (a temporary copy with "incognito": "split"; see dev/incognito.mjs for why).
#
# Why Playwright's Chromium and not Google Chrome: Chrome 137+ ignores --load-extension.
# Settings from .test.env (see .test.env.example) are loaded in both modes; DEV_SEED=0 skips them.
# Env: CHECK_BROWSER_PAGE=src/popup.html  open a different extension page (incognito mode).
#      BROWSER_APP="Google Chrome"        app used by --browser.

set -euo pipefail

MODE=incognito
SETUP=
for arg in "$@"; do
  case "$arg" in
    --browser) MODE=browser ;;
    --setup) SETUP=--setup ;;
    -h|--help) sed -n '2,19p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) printf 'unknown option: %s (try --help)\n' "$arg" >&2; exit 2 ;;
  esac
done

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT"

log() { printf '\033[1;34m==>\033[0m %s\n' "$*"; }
die() { printf '\033[1;31merror:\033[0m %s\n' "$*" >&2; exit 1; }

node_ok() {
  command -v node >/dev/null 2>&1 || return 1
  local major
  major="$(node -p 'process.versions.node.split(".")[0]')"
  [ "$major" -ge 18 ]
}

# 1. Node.js
if node_ok; then
  log "Node.js $(node -v) found"
else
  log "Node.js 18+ is missing"
  if ! command -v brew >/dev/null 2>&1; then
    for b in /opt/homebrew/bin/brew /usr/local/bin/brew; do
      [ -x "$b" ] && eval "$("$b" shellenv)" && break
    done
  fi
  command -v brew >/dev/null 2>&1 || die "Homebrew is not installed. Install Node.js 18+ from https://nodejs.org and re-run."
  log "Installing Node.js with Homebrew"
  brew install node
  node_ok || die "Node.js 18+ is still not available after the install."
fi
command -v npm >/dev/null 2>&1 || die "npm is missing. Reinstall Node.js."

# --browser needs only Node: it opens your installed Chrome.
if [ "$MODE" = browser ]; then
  log "Opening the dashboard in your browser"
  exec node dev/openBrowser.mjs $SETUP
fi

# 2. Playwright + Chromium (both are no-ops when already installed)
log "Installing dependencies (e2e/)"
npm --prefix e2e install --no-audit --no-fund --loglevel=error

log "Making sure Playwright's Chromium is installed"
( cd e2e && npx playwright install chromium )

# 3. Launch
log "Launching Chromium in incognito mode with the extension"
exec node dev/incognito.mjs
