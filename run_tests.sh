#!/usr/bin/env bash
#
# run_tests.sh - open this extension in a browser so you can check a change by eye.
#
# Usage:  ./run_tests.sh                       your real Chrome, normal window (default)
#         ./run_tests.sh --setup               same, after guiding the one-time "Load unpacked"
#         ./run_tests.sh --incognito           incognito Chromium window (Playwright's build)
#         ./run_tests.sh --notifications       artificial leave reminders, popping up in 30s
#
# Default mode (dev/openBrowser.mjs):
#   Needs only Node.js 18+ (installed with Homebrew if missing). Opens the dashboard in
#   Google Chrome, which must have this folder loaded once via "Load unpacked" (--setup guides it).
#   Branded Chrome 137+ cannot be told to load extensions from the command line.
#
# --incognito mode (dev/incognito.mjs):
#   Also installs the Playwright dependency in e2e/ and its Chromium, then launches Chromium
#   in incognito with the extension loaded and allowed in incognito (a temporary copy with
#   "incognito": "split"; see dev/incognito.mjs for why).
#
# --notifications mode (dev/notifications.mjs):
#   Same Chromium install, then a normal window with two planted reminders (Reach, and
#   Home → Office). Both desktop notifications appear about 30 seconds later. Close the
#   window or press Ctrl+C to stop. Does not use your Chrome profile or .test.env.
#
# Settings from .test.env (see .test.env.example) load in the browser and incognito modes;
# DEV_SEED=0 skips them. --notifications plants its own data and ignores .test.env.
# Env: BROWSER_APP="Google Chrome"        app opened by the default mode.
#      CHECK_BROWSER_PAGE=src/popup.html  open a different extension page (--incognito).
#
# (--browser is still accepted and means the default mode.)

set -euo pipefail

MODE=browser
SETUP=
for arg in "$@"; do
  case "$arg" in
    --browser) MODE=browser ;;
    --incognito) MODE=incognito ;;
    --notifications) MODE=notifications ;;
    --setup) SETUP=--setup ;;
    -h|--help) sed -n '2,30p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; exit 0 ;;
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

# The default mode needs only Node: it opens your installed Chrome.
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
if [ "$MODE" = notifications ]; then
  log "Scheduling artificial reminders (they pop up in about 30 seconds)"
  exec node dev/notifications.mjs
fi

log "Launching Chromium in incognito mode with the extension"
exec node dev/incognito.mjs
