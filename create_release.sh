#!/usr/bin/env bash
#
# create_release.sh - bump the version, package the extension into dist/, publish the
# update to the Chrome Web Store, then commit/PR/merge the bump on GitHub and tag it.
#
#   https://chromewebstore.google.com/detail/apna-time-aayega/lfcghbipgldelgpiacbiaaocekjddpof
#
# Usage:
#   ./create_release.sh [patch|minor|major|X.Y.Z] [options]
#
#   patch|minor|major|X.Y.Z   How to bump the version (default: patch).
#
# Options:
#   --PR n[,n...]    Required. Draft release_notes.txt from these pull requests
#                    with Grok, show the notes, and ask before continuing.
#                    Commas and spaces are both fine:
#                      ./create_release.sh --PR 1, 3,8,9,11
#   --no-publish     Bump the version and build dist/ only; do not touch the Web Store
#                    or GitHub (implies --no-git).
#   --no-submit      Upload the new package as a draft; do not submit it for review.
#   --no-git         Skip the GitHub commit / PR / merge / tag steps.
#   --all            Commit every uncommitted change in the release commit. By default the
#                    script refuses to release from a tree with changes besides
#                    manifest.json, package.json and release_notes.txt.
#   --skip-tests     Do not run the unit tests before packaging.
#   -h, --help       Show this help.
#
# What it does:
#   1. Runs the unit tests (npm test).
#   2. Bumps "version" in manifest.json (and package.json to match).
#   3. Stages manifest.json, release_notes.txt, src/ and icons/ with the dev-only localhost host permission
#      (http://127.0.0.1:8765/*) stripped out of the manifest.
#   4. Writes dist/apna-time-aayega-<version>.tar.gz (the tarball) and
#      dist/apna-time-aayega-<version>.zip (the Web Store only accepts .zip uploads).
#   5. Uploads the zip to the Web Store and publishes it.
#      If the upload fails, the version bump is rolled back.
#   6. Commits the bump (and release_notes.txt) on branch release/v<version>, pushes it,
#      opens a PR, squash-merges it into the default branch, and pulls.
#   7. Creates an annotated tag v<version> whose message is release_notes.txt and pushes it.
#
# A release requires --PR. The script drafts release_notes.txt, prints it, and
# asks whether to continue (default: no). It asks again before publishing to the
# Chrome Web Store (default: no). The notes must differ from the previous tag.
# Git steps need the GitHub CLI (gh) to be logged in. If you are not on the
# default branch (main), the script offers to stash local changes and switch
# to it (default: no).
#
# Publishing needs Chrome Web Store API credentials in the environment (or in a
# git-ignored .release.env file next to this script):
#   CWS_CLIENT_ID       OAuth client ID
#   CWS_CLIENT_SECRET   OAuth client secret
#   CWS_REFRESH_TOKEN   OAuth refresh token (scope https://www.googleapis.com/auth/chromewebstore)
# Setup guide: https://developer.chrome.com/docs/webstore/using-api
#
# --PR drafts the notes with Grok through the Cursor API. Same file:
#   CURSOR_API_KEY      user API key (https://cursor.com/dashboard/api)
#   CURSOR_MODEL        optional model id (default: grok-4.7)
#
# Env: EXTENSION_ID overrides the extension to publish to.

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT"

EXTENSION_ID="${EXTENSION_ID:-lfcghbipgldelgpiacbiaaocekjddpof}"
NAME="apna-time-aayega"
DIST="$ROOT/dist"
DEV_HOST="http://127.0.0.1:8765/*"
NOTES_FILE="$ROOT/release_notes.txt"

log()  { printf '\033[1;34m==>\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33mwarning:\033[0m %s\n' "$*" >&2; }
die()  { printf '\033[1;31merror:\033[0m %s\n' "$*" >&2; exit 1; }
usage() { sed -n '2,/^$/p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; }

# Ask a yes/no question on the terminal. Empty answer, "no", and EOF mean no.
# Returns 0 for yes.
confirm() {
  local answer
  printf '%s [yes/no] (default: no) ' "$1"
  if ! IFS= read -r answer; then
    answer=""
  fi
  case "$answer" in
    y|Y|yes|YES) return 0 ;;
    *) return 1 ;;
  esac
}

# Fetch the named pull requests and ask Grok to write release_notes.txt.
# Numbers are a comma-separated list; blanks are ignored.
draft_release_notes() {
  local -a nums=()
  local -a parts=()
  local n seen=" " bundle prev out
  IFS=, read -ra parts <<< "${1//[[:space:]]/}"
  for n in "${parts[@]}"; do
    [ -n "$n" ] || continue
    [[ "$n" =~ ^[1-9][0-9]*$ ]] || die "not a pull request number: $n"
    case "$seen" in
      *" $n "*) continue ;;
    esac
    seen+="$n "
    nums+=("$n")
  done
  [ "${#nums[@]}" -gt 0 ] || die "--PR needs at least one pull request number."

  command -v gh   >/dev/null 2>&1 || die "the GitHub CLI (gh) is required to read pull requests."
  command -v node >/dev/null 2>&1 || die "node is required to draft release notes."
  command -v npm  >/dev/null 2>&1 || die "npm is required to draft release notes."
  [ -n "${CURSOR_API_KEY:-}" ] || die "CURSOR_API_KEY is not set.
       Add it to .release.env (https://cursor.com/dashboard/api)."
  gh auth status >/dev/null 2>&1 || die "gh is not logged in (run: gh auth login)."

  bundle="$(mktemp -d)"
  prev="$(git describe --tags --abbrev=0 2>/dev/null || true)"
  printf '%s\n' "$prev" > "$bundle/since"
  printf '%s\n' "$(IFS=,; echo "${nums[*]}")" > "$bundle/order"

  for n in "${nums[@]}"; do
    log "Reading pull request #$n"
    gh pr view "$n" --json number,title,body,url,files,commits > "$bundle/$n.json" \
      || die "could not read pull request #$n"
    gh pr diff "$n" > "$bundle/$n.diff" \
      || die "could not read the diff for pull request #$n"
  done

  if [ ! -d "$ROOT/node_modules/@cursor/sdk" ]; then
    log "Installing @cursor/sdk (used to call the Cursor API)"
    npm install --no-save --no-package-lock --no-fund --no-audit @cursor/sdk \
      || die "could not install @cursor/sdk"
  fi

  log "Drafting release notes with Grok"
  out="$(mktemp)"
  if ! CURSOR_API_KEY="$CURSOR_API_KEY" CURSOR_MODEL="${CURSOR_MODEL:-grok-4.7}" \
      node "$ROOT/dev/releaseNotes.mjs" "$bundle" > "$out"; then
    rm -rf "$bundle" "$out"
    die "could not draft release notes"
  fi
  if ! grep -q '[^[:space:]]' "$out"; then
    rm -rf "$bundle" "$out"
    die "Grok returned empty release notes"
  fi
  mv "$out" "$NOTES_FILE"
  rm -rf "$bundle"
}

# A release is made from the default branch. Offer to stash a dirty tree and
# switch there. Declining stops the release.
offer_switch_to_main() {
  command -v git >/dev/null 2>&1 || die "git is required."
  git rev-parse --git-dir >/dev/null 2>&1 || die "not a git repository."
  git fetch --quiet origin || die "could not fetch from origin."
  BASE_BRANCH="$(git symbolic-ref --short refs/remotes/origin/HEAD 2>/dev/null | sed 's|^origin/||')"
  [ -n "$BASE_BRANCH" ] || BASE_BRANCH="main"
  local current
  current="$(git rev-parse --abbrev-ref HEAD)"
  [ "$current" = "$BASE_BRANCH" ] && return 0

  local prompt="Switch from $current to $BASE_BRANCH?"
  if [ -n "$(git status --porcelain)" ]; then
    prompt="Stash local changes and switch from $current to $BASE_BRANCH?"
  fi
  if ! confirm "$prompt"; then
    die "releases must be made from $BASE_BRANCH (you are on $current)."
  fi
  if [ -n "$(git status --porcelain)" ]; then
    git stash push -u -m "create_release.sh: before switching to $BASE_BRANCH" \
      || die "could not stash local changes."
    log "Stashed local changes (restore later with: git stash pop)"
  fi
  if git show-ref --verify --quiet "refs/heads/$BASE_BRANCH"; then
    git checkout "$BASE_BRANCH" || die "could not switch to $BASE_BRANCH."
  else
    git checkout -t "origin/$BASE_BRANCH" || die "could not switch to $BASE_BRANCH."
  fi
  log "Switched to $BASE_BRANCH"
  git pull --ff-only origin "$BASE_BRANCH" || die "could not fast-forward $BASE_BRANCH."
}

# ---- arguments ---------------------------------------------------------------------
BUMP="patch"
PUBLISH=1
SUBMIT=1
RUN_TESTS=1
GIT=1
COMMIT_ALL=0
BUMP_SET=0
PR_RAW=""

# A --PR value, or a following shell word that is only pull-request numbers.
pr_token() { [[ "$1" =~ ^[0-9]+(,[0-9]+)*,?$ ]]; }

while [ $# -gt 0 ]; do
  case "$1" in
    -h|--help)    usage; exit 0 ;;
    --no-publish) PUBLISH=0; shift ;;
    --no-submit)  SUBMIT=0; shift ;;
    --skip-tests) RUN_TESTS=0; shift ;;
    --no-git)     GIT=0; shift ;;
    --all)        COMMIT_ALL=1; shift ;;
    --PR|--pr)
      shift
      [ $# -gt 0 ] || die "--PR needs pull request numbers, e.g. --PR 1,3,8"
      while [ $# -gt 0 ] && pr_token "$1"; do
        PR_RAW="${PR_RAW:+$PR_RAW,}$1"
        shift
      done
      ;;
    --PR=*|--pr=*)
      PR_RAW="${PR_RAW:+$PR_RAW,}${1#*=}"
      shift
      ;;
    patch|minor|major) BUMP="$1"; BUMP_SET=1; shift ;;
    [0-9]*.[0-9]*.[0-9]*) BUMP="$1"; BUMP_SET=1; shift ;;
    *) die "unknown argument: $1 (try --help)" ;;
  esac
done
[ "$BUMP_SET" -eq 1 ] || BUMP="patch"
[ "$PUBLISH" -eq 1 ] || GIT=0

# shellcheck disable=SC1091
[ -f "$ROOT/.release.env" ] && . "$ROOT/.release.env"

[ -n "$PR_RAW" ] || die "a release needs --PR, for example: ./create_release.sh --PR 1,3,8"

if [ "$GIT" -eq 1 ]; then
  offer_switch_to_main
fi

draft_release_notes "$PR_RAW"
printf '\n%s\n' '-------- release_notes.txt --------'
cat "$NOTES_FILE"
printf '%s\n\n' '----------------------------------'
if ! confirm "Continue the release with these notes?"; then
  log "Stopped. release_notes.txt was left in place."
  exit 0
fi

# ---- prerequisites -----------------------------------------------------------------
for tool in node tar zip; do
  command -v "$tool" >/dev/null 2>&1 || die "$tool is required but not installed."
done

if [ "$PUBLISH" -eq 1 ]; then
  command -v curl >/dev/null 2>&1 || die "curl is required to publish."
  missing=()
  for v in CWS_CLIENT_ID CWS_CLIENT_SECRET CWS_REFRESH_TOKEN; do
    [ -n "${!v:-}" ] || missing+=("$v")
  done
  if [ "${#missing[@]}" -gt 0 ]; then
    die "missing Web Store credentials: ${missing[*]}
       Set them in the environment or in .release.env, or use --no-publish to only build dist/."
  fi
fi

BASE_BRANCH=""
if [ "$GIT" -eq 1 ]; then
  command -v git >/dev/null 2>&1 || die "git is required."
  command -v gh  >/dev/null 2>&1 || die "the GitHub CLI (gh) is required for the PR/merge steps; use --no-git to skip them."
  gh auth status >/dev/null 2>&1 || die "gh is not logged in (run: gh auth login), or use --no-git."
  git rev-parse --git-dir >/dev/null 2>&1 || die "not a git repository."

  [ -s "$NOTES_FILE" ] && grep -q '[^[:space:]]' "$NOTES_FILE" \
    || die "release_notes.txt is missing or empty; write what changed in this release."

  git fetch --quiet origin || die "could not fetch from origin."
  BASE_BRANCH="$(git symbolic-ref --short refs/remotes/origin/HEAD 2>/dev/null | sed 's|^origin/||')"
  [ -n "$BASE_BRANCH" ] || BASE_BRANCH="main"
  CURRENT_BRANCH="$(git rev-parse --abbrev-ref HEAD)"
  [ "$CURRENT_BRANCH" = "$BASE_BRANCH" ] \
    || die "releases must be made from $BASE_BRANCH (you are on $CURRENT_BRANCH)."
  [ "$(git rev-list --count "HEAD..origin/$BASE_BRANCH")" -eq 0 ] \
    || die "local $BASE_BRANCH is behind origin/$BASE_BRANCH; run: git pull"

  if [ "$COMMIT_ALL" -eq 0 ]; then
    other="$(git status --porcelain | cut -c4- | grep -vxE 'manifest\.json|package\.json|release_notes\.txt' || true)"
    if [ -n "$other" ]; then
      printf '%s\n' "$other" >&2
      die "the files above have uncommitted changes. Commit them first, or pass --all to include them in the release commit."
    fi
  fi

  PREV_TAG="$(git describe --tags --abbrev=0 2>/dev/null || true)"
  if [ -n "$PREV_TAG" ] && git cat-file -e "$PREV_TAG:release_notes.txt" 2>/dev/null \
     && git diff --quiet "$PREV_TAG" -- release_notes.txt; then
    die "release_notes.txt is unchanged since $PREV_TAG; update it for this release."
  fi
fi

# ---- 1. tests ----------------------------------------------------------------------
if [ "$RUN_TESTS" -eq 1 ]; then
  log "Running unit tests"
  npm test --silent || die "unit tests failed; fix them or pass --skip-tests."
fi

# ---- 2. bump version ---------------------------------------------------------------
OLD_VERSION="$(node -p "require('./manifest.json').version")"

NEW_VERSION="$(OLD="$OLD_VERSION" BUMP="$BUMP" node -e '
  const old = process.env.OLD.split(".").map(Number);
  const bump = process.env.BUMP;
  let next;
  if (/^\d+\.\d+\.\d+$/.test(bump)) {
    next = bump.split(".").map(Number);
    const cmp = next.findIndex((n, i) => n !== old[i]);
    if (cmp === -1 || next[cmp] < old[cmp]) {
      console.error("new version " + bump + " must be greater than " + process.env.OLD);
      process.exit(1);
    }
  } else {
    const [maj, min, pat] = old;
    next = bump === "major" ? [maj + 1, 0, 0]
         : bump === "minor" ? [maj, min + 1, 0]
         : [maj, min, pat + 1];
  }
  process.stdout.write(next.join("."));
')" || die "could not compute the new version"

log "Version: $OLD_VERSION -> $NEW_VERSION"

if [ "$GIT" -eq 1 ]; then
  git rev-parse -q --verify "refs/tags/v$NEW_VERSION" >/dev/null \
    && die "tag v$NEW_VERSION already exists."
  git ls-remote --exit-code --tags origin "refs/tags/v$NEW_VERSION" >/dev/null 2>&1 \
    && die "tag v$NEW_VERSION already exists on origin."
fi

BACKUP="$(mktemp -d)"
cp manifest.json "$BACKUP/manifest.json"
cp package.json  "$BACKUP/package.json"
UPLOADED=0
GIT_PHASE=0
STAGE=""

cleanup() {
  local status=$?
  [ -n "$STAGE" ] && rm -rf "$STAGE"
  if [ "$status" -ne 0 ] && [ "$UPLOADED" -eq 0 ]; then
    cp "$BACKUP/manifest.json" manifest.json
    cp "$BACKUP/package.json"  package.json
    rm -f "$DIST/$NAME-$NEW_VERSION.tar.gz" "$DIST/$NAME-$NEW_VERSION.zip"
    warn "release failed before the upload finished; version bump rolled back to $OLD_VERSION"
  fi
  rm -rf "$BACKUP"
  if [ "$status" -ne 0 ] && [ "$GIT_PHASE" -eq 1 ]; then
    warn "version $NEW_VERSION is already on the Web Store, but the git steps did not finish."
    warn "finish by hand: merge the release PR, then: git tag -a v$NEW_VERSION -F release_notes.txt && git push origin v$NEW_VERSION"
  fi
}
trap cleanup EXIT

# Rewrite only the "version" line so the files keep their formatting.
set_version() {
  VERSION="$NEW_VERSION" FILE="$1" node -e '
    const fs = require("fs");
    const f = process.env.FILE;
    const src = fs.readFileSync(f, "utf8");
    const out = src.replace(/("version"\s*:\s*")[^"]*(")/, "$1" + process.env.VERSION + "$2");
    if (out === src && !src.includes("\"" + process.env.VERSION + "\"")) process.exit(1);
    fs.writeFileSync(f, out);
  ' || die "failed to update version in $1"
}
set_version manifest.json
set_version package.json

# ---- 3. stage ----------------------------------------------------------------------
log "Staging files"
STAGE="$(mktemp -d)"
cp -R manifest.json release_notes.txt src icons "$STAGE/"
find "$STAGE" -name '.DS_Store' -delete

# Strip the dev-only localhost host permission (used by live reload) from the shipped manifest.
STAGE="$STAGE" DEV_HOST="$DEV_HOST" node -e '
  const fs = require("fs");
  const f = process.env.STAGE + "/manifest.json";
  const m = JSON.parse(fs.readFileSync(f, "utf8"));
  m.host_permissions = (m.host_permissions || []).filter((h) => h !== process.env.DEV_HOST);
  fs.writeFileSync(f, JSON.stringify(m, null, 2) + "\n");
'

# ---- 4. package --------------------------------------------------------------------
mkdir -p "$DIST"
TARBALL="$DIST/$NAME-$NEW_VERSION.tar.gz"
ZIPFILE="$DIST/$NAME-$NEW_VERSION.zip"
rm -f "$TARBALL" "$ZIPFILE"

log "Creating $(basename "$TARBALL")"
# COPYFILE_DISABLE stops macOS tar from adding ._* AppleDouble files.
( cd "$STAGE" && COPYFILE_DISABLE=1 tar -czf "$TARBALL" manifest.json release_notes.txt src icons )

log "Creating $(basename "$ZIPFILE") (Web Store upload format)"
( cd "$STAGE" && zip -qr -X "$ZIPFILE" manifest.json release_notes.txt src icons )

# ---- 5. publish --------------------------------------------------------------------
if [ "$PUBLISH" -eq 0 ]; then
  UPLOADED=1  # keep the bump; the user asked for a local build only
  log "Skipping publish (--no-publish). Built:"
  ls -lh "$TARBALL" "$ZIPFILE"
  exit 0
fi

PUBLISH_Q="Publish $NAME $NEW_VERSION to the Chrome Web Store?"
[ "$SUBMIT" -eq 1 ] || PUBLISH_Q="Upload $NAME $NEW_VERSION to the Chrome Web Store as a draft?"
if ! confirm "$PUBLISH_Q"; then
  log "Not publishing. Version bump rolled back to $OLD_VERSION."
  cp "$BACKUP/manifest.json" manifest.json
  cp "$BACKUP/package.json" package.json
  rm -f "$TARBALL" "$ZIPFILE"
  exit 0
fi

# Parse a JSON value from stdin: json_get <js expression on `j`>
json_get() { node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{const j=JSON.parse(s);const v=('"$1"');process.stdout.write(v==null?"":String(v))}catch(e){}})'; }

log "Requesting an access token"
TOKEN_RESPONSE="$(curl -sS https://oauth2.googleapis.com/token \
  -d "client_id=$CWS_CLIENT_ID" \
  -d "client_secret=$CWS_CLIENT_SECRET" \
  -d "refresh_token=$CWS_REFRESH_TOKEN" \
  -d "grant_type=refresh_token")"
ACCESS_TOKEN="$(printf '%s' "$TOKEN_RESPONSE" | json_get 'j.access_token')"
[ -n "$ACCESS_TOKEN" ] || die "could not get an access token: $TOKEN_RESPONSE"

API="https://www.googleapis.com"
AUTH=(-H "Authorization: Bearer $ACCESS_TOKEN" -H "x-goog-api-version: 2")

log "Uploading $(basename "$ZIPFILE") to extension $EXTENSION_ID"
UPLOAD_RESPONSE="$(curl -sS -X PUT "${AUTH[@]}" -T "$ZIPFILE" \
  "$API/upload/chromewebstore/v1.1/items/$EXTENSION_ID")"
UPLOAD_STATE="$(printf '%s' "$UPLOAD_RESPONSE" | json_get 'j.uploadState')"
if [ "$UPLOAD_STATE" != "SUCCESS" ]; then
  die "upload failed: $UPLOAD_RESPONSE"
fi
UPLOADED=1  # from here on, the new version exists on the Web Store; keep the bump
log "Upload succeeded"

if [ "$SUBMIT" -eq 0 ]; then
  log "Skipping submission (--no-submit); the new version is saved as a draft."
else
  log "Submitting version $NEW_VERSION for review"
  PUBLISH_RESPONSE="$(curl -sS -X POST "${AUTH[@]}" -H "Content-Length: 0" \
    "$API/chromewebstore/v1.1/items/$EXTENSION_ID/publish")"
  STATUS="$(printf '%s' "$PUBLISH_RESPONSE" | json_get 'j.status && j.status.join(",")')"
  case "$STATUS" in
    *OK*|*ITEM_PENDING_REVIEW*) log "Published: $STATUS" ;;
    *) die "publish failed (the draft was uploaded, so retry from the dashboard or re-run with a higher version): $PUBLISH_RESPONSE" ;;
  esac
fi

# ---- 6. commit, PR, merge ----------------------------------------------------------
if [ "$GIT" -eq 0 ]; then
  log "Done: $NAME $NEW_VERSION (git steps skipped)"
  exit 0
fi

GIT_PHASE=1
RELEASE_BRANCH="release/v$NEW_VERSION"
MSG_FILE="$(mktemp)"
{ printf 'Release %s\n\n' "$NEW_VERSION"; cat "$NOTES_FILE"; } > "$MSG_FILE"

log "Creating branch $RELEASE_BRANCH and committing"
git checkout -q -b "$RELEASE_BRANCH"
if [ "$COMMIT_ALL" -eq 1 ]; then
  git add -A
else
  git add manifest.json package.json release_notes.txt
fi
git commit -q -F "$MSG_FILE"

log "Pushing $RELEASE_BRANCH"
git push -q -u origin "$RELEASE_BRANCH"

log "Opening pull request"
PR_URL="$(gh pr create --base "$BASE_BRANCH" --head "$RELEASE_BRANCH" \
  --title "Release $NEW_VERSION" --body-file "$NOTES_FILE")"
log "PR: $PR_URL"

log "Merging pull request (squash)"
git checkout -q "$BASE_BRANCH"
gh pr merge "$PR_URL" --squash --delete-branch \
  || die "could not merge $PR_URL (required checks or reviews?). Merge it, then tag by hand."
git branch -D "$RELEASE_BRANCH" >/dev/null 2>&1 || true
git pull -q --ff-only origin "$BASE_BRANCH"

# ---- 7. tag ------------------------------------------------------------------------
log "Tagging v$NEW_VERSION with release_notes.txt"
{ printf '%s %s\n\n' "$NAME" "$NEW_VERSION"; cat "$NOTES_FILE"; } > "$MSG_FILE"
git tag -a "v$NEW_VERSION" -F "$MSG_FILE"
git push -q origin "v$NEW_VERSION"
rm -f "$MSG_FILE"
GIT_PHASE=0

log "Done: $NAME $NEW_VERSION is on the Web Store, merged to $BASE_BRANCH and tagged v$NEW_VERSION"
