#!/bin/sh
# Ship a production release to Cloudflare from a frozen copy of a green, tagged milestone.
#
#   tools/release.sh <n> "note"             build, freeze, deploy, smoke test the public address
#   tools/release.sh <n> "note" --dry-run   the same, but serve the frozen copy with
#                                           `wrangler dev --local` instead of deploying, and also
#                                           smoke test it through a 150 ms latency proxy
#   tools/release.sh <n> "note" --immediate reset every occupied room at once (see below)
#   tools/release.sh <n> "note" --staging   freeze, deploy to the staging Worker and check it there;
#                                           production is not touched and nothing is recorded
#   tools/release.sh <n> "note" --beta      freeze, deploy the frozen copy UNEDITED to the staging
#                                           Worker, check it there and at https://beta.mira.cc/,
#                                           and record it in release-notes/betas.tsv. Production
#                                           is not touched and no production tag is made.
#   tools/release.sh <n> "note" --promote <frozen-id> --approved <version> --approval "<words>"
#                                           take the frozen copy a beta shipped, byte for byte, to
#                                           production: no build. Refuses unless <version> is the
#                                           version inside that copy; records the owner's approving
#                                           words beside it in ../Syn3h-stable/approvals.tsv.
#
# Beta first, production only on the owner's approval in their own words (ops/RELEASE.md, 25
# November 2026). A plain production release (no option) builds a new copy and deploys it straight
# to production: it is refused unless MIRA_DIRECT_RELEASE=<reason> gives the reason the Foreman
# gave, which is then recorded beside the release in ../Syn3h-stable/approvals.tsv.
#
# Every deploy first checks the secrets the frozen copy's config declares (`[secrets] required`)
# exist on the Worker it will run on: a beta checks both Workers, since its bytes are promoted
# unchanged. A beta records the copy's fingerprint (tools/frozen-fingerprint.mjs: dist, both
# configs and the bundled Worker script); a promote recomputes it and refuses on any difference.
#
# Run from the integration checkout with a clean tree whose HEAD carries a tag. Steps:
#  1. tools/promote-stable.sh freezes the build into ../Syn3h-stable/<id> (dist, server,
#     shared, src, wrangler.toml) and repoints ../Syn3h-stable/current at it, so the stable
#     channel and the release are the same build.
#  2. Source maps stay in the frozen copy (to read stack traces) but are not uploaded.
#  3. `wrangler deploy` runs from the frozen copy, never from the moving checkout.
#  4. tools/net-smoke.mjs runs against the public address; any failure exits non zero.
#  5. The release is recorded in ../Syn3h-stable/releases.tsv, the line for ops/RELEASES.md is
#     printed, and the local git tag release-<n> is created (not pushed).
# Once the deploy has started, any failure before the release is accepted (a failed check on
# either address, an error that stops the script, Ctrl-C or a kill) rolls back to the release
# that was live before, verifies both public addresses serve it, and says so. To roll back by
# hand later, use tools/rollback.sh.
#
# MIRA_RELEASE_STUB=1 proves that path without touching Cloudflare: the deploy and the
# rollback are printed instead of run, the frozen copy is served locally as in a dry run, and
# the run fails before the record step. MIRA_RELEASE_FORCE_FAIL=smoke fails the smoke step
# without running it. The rollback's verification of the live addresses is real (read only).
#
# --immediate. By default Cloudflare defers the new room code for a room with players in it:
# the room runs the old code for up to five minutes, then is reset and everyone in it
# reconnects (docs/CUTOVER.md, "Releasing while people are playing"). --immediate passes
# `--durable-objects-code-update-mode immediate` to the deploy, so every occupied room is
# reset now, at a moment you chose, not five minutes later. Players reconnect within a second
# and keep the world; scores and the round start again. Leave it off for a normal release
# made while nobody is playing.
. "$(dirname "$0")/lib/legacy-env.sh" # legacy environment names, see docs/NAMES.md
set -eu
cd "$(dirname "$0")/.."
. tools/cloudflare-token.sh
. tools/smoke-run.sh
# A promotion has no dry form. The setting used to be ignored, so a promotion somebody meant as a
# rehearsal would have shipped to production (#1103). tools/ship.sh passes 0, which is no request.
# Asked first, so a refusal neither holds the machine nor waits for a slot.
if [ "${3:-}" = "--promote" ]; then
  case "${MIRA_SHIP_DRY:-0}" in 0) ;; *) echo "release.sh: MIRA_SHIP_DRY=$MIRA_SHIP_DRY is refused on a promotion: there is no dry promotion, and this would ship to production. To check a promotion without making one, run the read-only check: node tools/release-tiers.mjs production --frozen <copy> --fingerprint <fingerprint> --receipt <receipt> --require-receipt (ops/RELEASE.md)." >&2; exit 2 ;; esac
fi
# A release builds, runs wrangler and two Chromes: hold one machine-wide heavy slot throughout.
# It also holds the machine until it exits: the hold names this PID, which exec keeps through
# heavy.sh, so the hold lifts by itself when the release ends or dies. It starts as 'gate', the
# full hold tools/ship.sh had while it waited for the load to fall, so no job slips in between.
# A beta reads its unit suite's result from Nexus (#1050) and, like other releases, goes 'running', which lets one other
# job share a slot. From each deploy (or a dry run's smoke) to the end of its checks the hold says
# 'quiet' again: see machine().
if [ -z "${MIRA_RELEASE_SLOT:-}" ] && [ -x tools/heavy.sh ]; then
  # Refused, with nothing started, while another release has the machine (#832).
  python3 tools/heavy.py hold gate "$$" || exit 3
  # A release may run long (R2, both addresses, a rollback): its own limit, not the 30 minute default.
  MIRA_HEAVY_TIMEOUT_S="${MIRA_HEAVY_TIMEOUT_S:-7200}" MIRA_HEAVY_RELEASE=1 MIRA_RELEASE_SLOT=1 exec tools/heavy.sh env MIRA_RELEASE_SLOT=1 "$(pwd)/tools/release.sh" "$@"
fi
REPO="$(pwd)"
N="${1:-}"
NOTE="${2:-}"
MODE="${3:-}"
case "$N" in ''|*[!0-9]*) echo "usage: tools/release.sh <n> \"note\" [--dry-run | --immediate | --staging | --beta | --promote <frozen-id> --approved <version> --approval \"<words>\"]" >&2; exit 2 ;; esac
[ -n "$NOTE" ] || { echo "release.sh: give a note" >&2; exit 2; }
case "$MODE" in ''|--dry-run|--immediate|--staging|--beta|--promote) ;; *) echo "release.sh: unknown option $MODE" >&2; exit 2 ;; esac
DRY=""; [ "$MODE" = "--dry-run" ] && DRY=1
STAGE_ONLY=""; [ "$MODE" = "--staging" ] && STAGE_ONLY=1
BETA=""; [ "$MODE" = "--beta" ] && BETA=1
# --beta --resume <frozen-id> --fingerprint <hash>: a beta whose staging deploy happened but whose
# checks or record did not (the deploy is not repeated: no second room reset, the same bytes).
RESUME=""; RESUME_ID=""; RESUME_FP=""
if [ -n "$BETA" ] && [ "${4:-}" = "--resume" ]; then
  RESUME=1; RESUME_ID="${5:-}"; [ "${6:-}" = "--fingerprint" ] && RESUME_FP="${7:-}"
  case "$RESUME_ID" in ''|*/*|.*) echo "release.sh: --resume needs a frozen id from ../Syn3h-stable (a directory name)" >&2; exit 2 ;; esac
  [ -n "$RESUME_FP" ] || { echo "release.sh: --resume needs --fingerprint <hash>: the one printed when that copy was deployed" >&2; exit 2; }
fi
PROMOTE=""; PROMOTE_ID=""; APPROVED=""; APPROVAL=""
if [ "$MODE" = "--promote" ]; then
  PROMOTE=1; PROMOTE_ID="${4:-}"
  [ -z "${MIRA_SKIP_TIER:-}" ] || { echo "release.sh: MIRA_SKIP_TIER=1 is refused on a promotion: it would ship with no production check at all. The only way past the M5's receipt is MIRA_PRODUCTION_TIER_ON_MAC=<reason>, on the coordinator's word." >&2; exit 2; }
  shift 4 2>/dev/null || { echo "release.sh: --promote needs <frozen-id> --approved <version> --approval \"<words>\"" >&2; exit 2; }
  while [ $# -gt 0 ]; do
    case "$1" in
      --approved) APPROVED="${2:-}"; shift 2 ;;
      --approval) APPROVAL="${2:-}"; shift 2 ;;
      *) echo "release.sh: unknown argument $1 after --promote" >&2; exit 2 ;;
    esac
  done
  case "$PROMOTE_ID" in ''|*/*|.*) echo "release.sh: --promote needs a frozen id from ../Syn3h-stable (a directory name)" >&2; exit 2 ;; esac
  [ -n "$APPROVED" ] || { echo "release.sh: --promote refuses without --approved <version>: the version the owner approved" >&2; exit 2; }
  [ -n "$APPROVAL" ] || { echo "release.sh: --promote refuses without --approval \"<the owner's approving words>\"" >&2; exit 2; }
fi
# Beta first, production only on the owner's approval: a plain release builds and ships straight
# to production, so it needs an explicit reason (a recorded exception from the Foreman).
if [ -z "$MODE" ] || [ "$MODE" = "--immediate" ]; then
  [ -n "${MIRA_DIRECT_RELEASE:-}" ] || { echo "release.sh: production releases go through --beta, then --promote with the owner's approval (ops/RELEASE.md). Set MIRA_DIRECT_RELEASE=<reason> only on the Foreman's explicit word." >&2; exit 2; }
  # A direct release freezes a new build in this run, so no receipt from the M5 can exist for it.
  # The owner's rule holds here too: the checks run on this machine only for a named reason.
  [ -z "${MIRA_SKIP_TIER:-}" ] || { echo "release.sh: MIRA_SKIP_TIER=1 is refused on a release to production: it would ship with no production check at all." >&2; exit 2; }
  [ -n "${MIRA_PRODUCTION_TIER_ON_MAC:-}" ] || { echo "release.sh: a direct release would run the production checks on this machine, and they always run on the M5 (ops/RELEASE.md). Ship a beta and promote it, or name MIRA_PRODUCTION_TIER_ON_MAC=<reason> on the coordinator's word." >&2; exit 2; }
fi
STUB="${MIRA_RELEASE_STUB:-}"; [ -z "$DRY" ] || STUB=""
# Served locally (a dry run or a stub) there is no R2, so the frozen checks look at this release alone.
FROZEN_SCOPE=""; { [ -n "$DRY" ] || [ -n "$STUB" ]; } && FROZEN_SCOPE="--new-only"
# Extra deploy arguments: empty for a normal release.
UPDATE_MODE=""; [ "$MODE" = "--immediate" ] && UPDATE_MODE="--durable-objects-code-update-mode immediate"

fail() { printf '\nRELEASE FAILED: %s\n' "$*" >&2; exit 1; }

# need_secrets <config in the frozen copy> <worker>: refuse, before anything is deployed, if the
# Worker lacks a secret that config declares in [secrets] required.
need_secrets() {
  _warn="${3:-}"
  _need="$(node tools/frozen-fingerprint.mjs secrets "$DEST/$1")" || fail "could not read [secrets] from $DEST/$1"
  [ -n "$_need" ] || return 0
  if [ -n "${MIRA_SECRETS_STUB:-}" ]; then
    # Tests only: "worker=NAME,NAME;worker=..." stands in for wrangler secret list.
    _have="$(printf '%s' "$MIRA_SECRETS_STUB" | tr ';' '\n' | awk -F= -v w="$2" '$1 == w { print $2 }' | tr ',' '\n')"
  else
    _have=""
    for _try in 1 2 3; do
      if _have="$(with_cf_token node "$WRANGLER" secret list --name "$2" --format json </dev/null 2>/dev/null | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{console.log(JSON.parse(s).map(x=>x.name).join("\n"))}catch{process.exit(1)}})')" ; then
        break
      fi
      _have=""
      [ "$_try" = 3 ] && fail "could not list the secrets of Worker $2 (nothing deployed)"
      echo "secret list on $2 failed (attempt $_try/3); retrying in 3 s..." >&2
      sleep 3
    done
  fi
  _missing=""
  for _s in $_need; do printf '%s\n' "$_have" | grep -qx "$_s" || _missing="$_missing $_s"; done
  if [ -z "$_missing" ]; then echo "Secrets ok on $2: $(printf '%s ' $_need)"; return 0; fi
  if [ -n "$_warn" ]; then
    printf '\nWARNING: promote will need:%s on %s (set it in the same minute as the promote: ops/RELEASE.md, Secrets).\n\n' "$_missing" "$2" >&2
    return 0
  fi
  fail "Worker $2 has no secret$_missing, which $1 requires: set it on $2 (wrangler secret put <name> --name $2) before this build is deployed there. Nothing was deployed."
}

# run_tier <beta|production> [args...]: run the stage's test tier and print result-line counts.
run_tier() {
  _tier="$1"; shift
  if [ -n "$STUB" ]; then
    echo "STUB: node tools/release-tiers.mjs $_tier $*"
    return 0
  fi
  if [ -n "${MIRA_SKIP_TIER:-}" ]; then
    echo "WARNING: MIRA_SKIP_TIER=1 skipped the $_tier tier." >&2
    return 0
  fi
  _tier_timeout="${MIRA_HEAVY_TIMEOUT_S:-7200}"
  echo "Running $_tier test tier (heavy timeout ${_tier_timeout} s)..."
  MIRA_HEAVY_TIMEOUT_S="$_tier_timeout" node tools/release-tiers.mjs "$_tier" "$@" \
    || fail "$_tier test tier failed (see counts above)"
}

# --- Preconditions --------------------------------------------------------------------------
[ -z "$(git status --porcelain)" ] || fail "the working tree is not clean"
if [ -n "$RESUME" ]; then
  # Resume: the frozen copy already on staging; its commit and version, never HEAD's or today's.
  DEST="$(cd ../Syn3h-stable/"$RESUME_ID" 2>/dev/null && pwd)" || fail "no frozen copy ../Syn3h-stable/$RESUME_ID"
  _bj() { node -e 'const b=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));process.stdout.write(String(b[process.argv[2]]??""))' "$DEST/dist/build.json" "$1"; }
  [ "$(_bj id)" = "$RESUME_ID" ] || fail "$DEST/dist/build.json names $(_bj id), not $RESUME_ID"
  COMMIT_FULL="$(_bj commit)"; COMMIT="$(git rev-parse --short "$COMMIT_FULL" 2>/dev/null)" || fail "commit $COMMIT_FULL of $RESUME_ID is not in this repository"
  MILESTONE="$(git tag --points-at "$COMMIT_FULL" | grep '^m-' | head -1)"; [ -n "$MILESTONE" ] || MILESTONE="untagged"
  ! awk -F '\t' -v id="$RESUME_ID" '$5 == id { found = 1 } END { exit !found }' release-notes/betas.tsv 2>/dev/null || fail "$RESUME_ID is already recorded as a beta: nothing to resume"
elif [ -n "$PROMOTE" ]; then
  # Promote: the build, its commit and its version all come from the frozen copy the beta
  # shipped, never from HEAD or today's date.
  DEST="$(cd ../Syn3h-stable/"$PROMOTE_ID" 2>/dev/null && pwd)" || fail "no frozen copy ../Syn3h-stable/$PROMOTE_ID"
  [ -f "$DEST/dist/build.json" ] || fail "$DEST has no dist/build.json"
  _bj() { node -e 'const b=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));process.stdout.write(String(b[process.argv[2]]??""))' "$DEST/dist/build.json" "$1"; }
  [ "$(_bj id)" = "$PROMOTE_ID" ] || fail "$DEST/dist/build.json names $(_bj id), not $PROMOTE_ID"
  COMMIT_FULL="$(_bj commit)"; COMMIT="$(git rev-parse --short "$COMMIT_FULL" 2>/dev/null)" || fail "commit $COMMIT_FULL of $PROMOTE_ID is not in this repository"
  awk -F '\t' -v id="$PROMOTE_ID" '$5 == id { found = 1 } END { exit !found }' release-notes/betas.tsv 2>/dev/null \
    || fail "$PROMOTE_ID was never shipped as a beta (no line in release-notes/betas.tsv): only what the owner tested on beta can be promoted"
  MILESTONE="$(awk -F '\t' -v id="$PROMOTE_ID" '$5 == id { m = $2 } END { print m }' release-notes/betas.tsv)"
else
  if ! MILESTONE="$(git describe --exact-match --tags HEAD 2>/dev/null)"; then
    [ -n "$DRY" ] || fail "HEAD is not on a tag: tag a green milestone first"
    MILESTONE="untagged"
    echo "Warning: HEAD is not on a tag (allowed for a dry run only)."
  fi
  COMMIT="$(git rev-parse --short HEAD)"; COMMIT_FULL="$(git rev-parse HEAD)"
fi
# The version this release ships as, first: it is named by the Pacific date, so a train
# prepared before midnight ships with the next day's number. Resolved before building, so the
# UI and frozen metadata agree; the dry run, staging and the release all check it here.
if [ -n "$RESUME" ]; then
  CALVER="$(_bj version)"; [ -n "$CALVER" ] || fail "$RESUME_ID records no version"
elif [ -n "$PROMOTE" ]; then
  # The version was fixed when the beta was built and is promoted unchanged, on any later day.
  CALVER="$(_bj version)"; [ -n "$CALVER" ] || fail "$PROMOTE_ID records no version"
  [ "$APPROVED" = "$CALVER" ] || fail "the approval names $APPROVED, but $PROMOTE_ID is $CALVER: nothing promoted"
else
  CALVER="$(node tools/release-notes.mjs next)" || fail "could not compute the calendar version"
fi
export MIRA_RELEASE_VERSION="$CALVER"
echo "Version: $CALVER"
# The notes are published after the release is live, so check now, before anything is built,
# that the publish tool will accept them: their name, heading, every version-bearing link and
# the player digest name $CALVER (on 22 November a renamed file still said the day before), and
# every required section is there. release-notes.mjs check names the fix when they do not.
node tools/release-notes.mjs check "$CALVER" || fail "the release notes are not for $CALVER (see above); nothing was built"
# tools/ship.sh asks this before it waits for the machine. Asked again here, a beta started by hand, or a
# train that changed during the wait, cannot leave accepted work behind either (tools/accepted.mjs, #1063).
if [ -n "$BETA" ] && [ -z "$RESUME" ]; then
  node tools/accepted.mjs check || fail "the train leaves accepted work behind, or the accepted list could not be read (see TRAIN CHECK above); nothing was built"
fi
# The living documents (docs/living-docs.json) carry tables generated from the code; a release
# does not go out while one says the old thing. Plain node, under a second, names the fix.
node tools/living-docs.mjs check || fail "a living document is out of step with the code (see above): run node tools/living-docs.mjs sync and commit; nothing was built"
NOTES="release-notes/releases/$CALVER.md"
for _section in Features Fixes Handling Play Performance "Known issues"; do
  grep -q "^### $_section\$" "$NOTES" || fail "$NOTES has no '### $_section' section"
done
BROWSER_CORE="$(node -e 'const fs=require("node:fs"),p=process.argv[1];const a=JSON.parse(fs.readFileSync(p,"utf8"));if(!Array.isArray(a)||!a.length||a.some(x=>typeof x!=="string"||!fs.existsSync(`tests/ui/${x}.mjs`)))process.exit(1);process.stdout.write(String(a.length))' ops/browser-core.json)" \
  || fail "ops/browser-core.json is missing, invalid, or names a missing browser check"
echo "Core browser checks: $BROWSER_CORE (ops/browser-core.json)"
if [ -z "$DRY" ] && git rev-parse -q --verify "refs/tags/release-$N" >/dev/null; then
  fail "tag release-$N already exists"
fi
WRANGLER="$REPO/node_modules/wrangler/bin/wrangler.js"
[ -f "$WRANGLER" ] || fail "wrangler is not installed in node_modules"
if [ -z "$DRY" ]; then
  if with_cf_token node "$WRANGLER" whoami 2>&1 | grep -qi "not authenticated"; then
    fail "wrangler is not authenticated (put the token in $MIRA_CLOUDFLARE_TOKEN_FILE, set CLOUDFLARE_API_TOKEN, or npx wrangler login)"
  fi
fi
# Every earlier release must be whole in R2 before anything is built: deploys no longer carry
# them, so the Worker serves them from R2 alone. A version without a verified row in
# ../Syn3h-stable/r2-verified.tsv is uploaded and verified here; if that fails, the release stops
# with nothing frozen, deployed or recorded. (A local dry run has no R2 to serve from: skipped.)
if [ -z "$DRY" ] && [ -z "$STUB" ]; then
  with_cf_token node tools/frozen-versions.mjs r2-preflight >"/tmp/syn3h-release-$N-r2-preflight.log" 2>&1 \
    || { cat "/tmp/syn3h-release-$N-r2-preflight.log"; fail "earlier releases are not all verified in R2; nothing was built or deployed"; }
  tail -1 "/tmp/syn3h-release-$N-r2-preflight.log"
fi

# Attempt records include rolled-back deployments. Draft against the last accepted
# production milestone, not the latest attempted release tag.
PREV="$(awk -F '\t' '$5 == "production" { previous = $2 } END { print previous }' release-notes/history.tsv)"

# The release live now, to return to if this one is not accepted, and the stable pointer's
# target, to restore with it.
staging_build_id() {
  curl -fsS --max-time 15 "${1}build.json" | node -e '
    const {id} = JSON.parse(require("node:fs").readFileSync(0, "utf8"))
    if (typeof id !== "string" || !id.length) process.exit(1)
    process.stdout.write(id)'
}
if [ -n "$BETA$STAGE_ONLY" ]; then
  STAGING_RESTORE_URL="https://syn3h-staging.af-4e7.workers.dev/" # rename-keep: staging Worker address
  [ -z "$BETA" ] || STAGING_RESTORE_URL="https://beta.mira.cc/"
  if [ -z "$RESUME" ]; then
    if [ -n "$STUB" ]; then
      STAGING_PREV_VERSION="stub-staging-version"
      STAGING_LIVE_ID="stub-staging-build"
    else
      _deployment="$(with_cf_token node "$WRANGLER" deployments status --config wrangler.staging.toml --name syn3h-staging --json </dev/null)" || fail "could not read the active staging deployment"
      STAGING_PREV_VERSION="$(printf '%s' "$_deployment" | node -e '
        const {versions} = JSON.parse(require("node:fs").readFileSync(0, "utf8"))
        if (versions.length !== 1 || versions[0].percentage !== 100 || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(versions[0].version_id)) process.exit(1)
        process.stdout.write(versions[0].version_id)')" || fail "staging needs one identifiable live Worker version for rollback"
      STAGING_LIVE_ID="$(staging_build_id "$STAGING_RESTORE_URL")" || fail "could not read the current staging build at $STAGING_RESTORE_URL"
    fi
  fi
else
  # The release live now is the one mira.cc serves, not necessarily the last row of
  # releases.tsv: a hand rollback (tools/rollback.sh) leaves production on an older release.
  LIVE_ID="$(curl -sf --max-time 15 https://mira.cc/build.json | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{process.stdout.write(JSON.parse(s).id||"")}catch{}})' 2>/dev/null || true)"
  PREV_LINE="$(awk -F '\t' -v id="$LIVE_ID" 'id != "" && $7 == id' ../Syn3h-stable/releases.tsv 2>/dev/null | tail -1)"
  if [ -z "$PREV_LINE" ]; then
    PREV_LINE="$(tail -1 ../Syn3h-stable/releases.tsv 2>/dev/null || true)"
    [ -n "$DRY" ] || echo "Warning: could not match the live build (${LIVE_ID:-unreadable}) in releases.tsv; a rollback would return to its last row."
  fi
  PREV_REL="$(printf '%s' "$PREV_LINE" | cut -f1)"
  PREV_ID="$(printf '%s' "$PREV_LINE" | cut -f7)"
  [ -n "$DRY" ] || [ -n "$PREV_REL" ] || fail "no earlier release in ../Syn3h-stable/releases.tsv to roll back to"
fi
PREV_CURRENT="$(readlink ../Syn3h-stable/current 2>/dev/null || true)"
if [ -n "$PROMOTE" ]; then
  # The beta's frozen build lists every version production had when it was built. If production
  # has moved on since, promoting it would drop a version from ?v=: build a new beta instead.
  LIVE_VER="$(curl -sf --max-time 15 https://mira.cc/build.json | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{process.stdout.write(JSON.parse(s).version||"")}catch{}})' 2>/dev/null || true)"
  [ -n "$LIVE_VER" ] || fail "could not read the live version from https://mira.cc/build.json"
  node -e 'const l=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));const v=process.argv[2].replace(/^v/,"");process.exit((l.versions||l).includes(v)?0:1)' "$DEST/dist/v/versions.json" "$LIVE_VER" \
    || fail "production is on $LIVE_VER, which $PROMOTE_ID does not know: production moved on after this beta was built. Ship a new beta."
fi

# machine quiet|running: change this release's own hold. Quiet lets no heavy job start beside the
# unit suite, smoke tests and public checks, and first waits (at most ten minutes, before the deploy, never
# after it) for one already running; typechecks and named unit tests go on. Never fails a release.
machine() { [ -z "${MIRA_RELEASE_SLOT:-}" ] || python3 tools/heavy.py phase "$1" || true; }

if [ -n "$BETA" ] && [ -z "$RESUME" ]; then
  # A beta's typecheck, unit suite and tool tests run on Nexus, not here (#1050; the owner, 24 December
  # 2026: "This box needs to be responsive at all times."). The tier reads the result Nexus wrote for this
  # exact commit and fails closed without one (tools/release-tiers.mjs). So the machine is held 'quiet'
  # only when something does run here: extra checks, or the suite itself under MIRA_BETA_SUITE_ON_MAC,
  # where on 24 December 2026 a test that needs 5 s ran past its 60 s limit beside other jobs, load 72.
  if [ -n "${MIRA_BETA_EXTRA_CHECKS:-}${MIRA_BETA_SUITE_ON_MAC:-}" ]; then machine quiet; else machine running; fi
  if [ -n "${MIRA_BETA_EXTRA_CHECKS:-}" ]; then
    run_tier beta --extra "$MIRA_BETA_EXTRA_CHECKS"
  else
    run_tier beta
  fi
else
  machine running
fi

# --- Freeze ---------------------------------------------------------------------------------
if [ -n "$RESUME" ]; then
  ID="$RESUME_ID"
  echo "Resuming the beta $CALVER ($MILESTONE $COMMIT) frozen as $ID: no build, no deploy"
elif [ -n "$PROMOTE" ]; then
  # No build: the beta's frozen copy, its versions list and its .assetsignore as they were shipped.
  ID="$PROMOTE_ID"
  # MIRA_SKIP_TIER is for a beta, whose suite ran elsewhere on the exact commit. On a promotion it
  # would ship with no receipt at all, so it is refused (the coordinator, 24 December 2026).
  [ -z "${MIRA_SKIP_TIER:-}" ] || fail "MIRA_SKIP_TIER=1 is refused on a promotion: production checks always run on the M5 and the promotion reads their receipt. The only way past the receipt is MIRA_PRODUCTION_TIER_ON_MAC=<reason>, on the coordinator's word."
  # Everything that can refuse this promotion is asked first, so a refusal leaves nothing changed
  # (#1103): ../Syn3h-stable/current still names what production serves.
  FINGERPRINT="$(node tools/frozen-fingerprint.mjs hash "$DEST")" || fail "could not fingerprint $DEST"
  echo "Fingerprint: $FINGERPRINT"
  _tested="$(awk -F '\t' -v id="$PROMOTE_ID" '$5 == id { f = $6 } END { print f }' release-notes/betas.tsv)"
  [ -n "$_tested" ] || fail "release-notes/betas.tsv has no fingerprint for $PROMOTE_ID: it cannot be shown to be what the owner tested"
  [ "$_tested" = "$FINGERPRINT" ] || fail "$PROMOTE_ID changed since it shipped as a beta (fingerprint $_tested then, $FINGERPRINT now): nothing promoted. Ship a new beta."
  echo "Fingerprint matches the beta the owner tested."
  # The owner, 24 December 2026: "Production checks always run on your M5." A promotion reads the
  # receipt carried from there, which names the bytes of the copy it was made on, and runs none of
  # the checks on this machine unless MIRA_PRODUCTION_TIER_ON_MAC names a reason.
  if [ -z "${MIRA_PRODUCTION_TIER_ON_MAC:-}" ]; then
    [ -z "${MIRA_TIER_FORCE:-}" ] || fail "MIRA_TIER_FORCE=1 discards a receipt, and a promotion only reads the one made on the M5: make a new receipt there, or name MIRA_PRODUCTION_TIER_ON_MAC=<reason> to run the checks here"
    run_tier production --frozen "$DEST" --fingerprint "$FINGERPRINT" --receipt "../Syn3h-stable/tiers/$ID.json" --require-receipt
  else
    # Here too before anything moves: a failed check must not leave `current` on this build.
    echo "The production checks run on this machine (MIRA_PRODUCTION_TIER_ON_MAC=$MIRA_PRODUCTION_TIER_ON_MAC)."
    export MIRA_TIER_PROMOTING=1 # the tier's LOOK count then reads READ THIS: the promotion goes on in this run
    if [ -n "${MIRA_TIER_FORCE:-}" ]; then
      run_tier production --frozen "$DEST" --fingerprint "$FINGERPRINT" --receipt "../Syn3h-stable/tiers/$ID.json" --force
    else
      run_tier production --frozen "$DEST" --fingerprint "$FINGERPRINT" --receipt "../Syn3h-stable/tiers/$ID.json"
    fi
  fi
  ln -sfn "$ID" ../Syn3h-stable/current
  echo "Promoting the frozen copy $ID ($CALVER, $MILESTONE $COMMIT) unchanged; approved as \"$APPROVAL\""
else
echo "Freezing $MILESTONE ($COMMIT)..."
if ! PROMOTE_OUT="$(tools/promote-stable.sh "release-$N: $NOTE")"; then
  [ -z "${PROMOTE_OUT:-}" ] || printf '%s\n' "$PROMOTE_OUT" >&2
  fail "freeze failed (promote-stable.sh exited non-zero)"
fi
ID="$(printf '%s\n' "$PROMOTE_OUT" | tail -1)"
DEST="$(cd ../Syn3h-stable/"$ID" && pwd)"
printf '*.map\n' > "$DEST/dist/.assetsignore"
# Frozen versions (https://mira.cc/?v=<version>): the Worker serves this release's own
# version from this build and every earlier one from R2 (bucket syn3h-versions, checked by the
# preflight above). The build carries no old versions, only dist/v/versions.json listing them
# all, and `prepare` refuses a build that changes a root file an earlier version also serves.
# After a rollback, frozen versions are served by the restored Worker: see tools/rollback.sh.
node tools/frozen-versions.mjs prepare "$DEST" "$CALVER" || fail "could not prepare the frozen versions list"
fi
echo "Frozen copy: $DEST"
if [ -z "$PROMOTE" ] && { [ -n "$BETA" ] || [ -n "${MIRA_DIRECT_RELEASE:-}" ]; }; then
  FINGERPRINT="$(node tools/frozen-fingerprint.mjs hash "$DEST")" || fail "could not fingerprint $DEST"
  echo "Fingerprint: $FINGERPRINT"
fi
if [ -n "$RESUME" ]; then
  [ "$RESUME_FP" = "$FINGERPRINT" ] || fail "$RESUME_ID fingerprints as $FINGERPRINT, not the $RESUME_FP it was deployed with: nothing resumed"
  echo "Fingerprint matches the copy deployed to staging."
fi
# Secrets, before any deploy. A beta needs them on staging (it deploys there) and only warns about
# production, which gets a new secret in the same minute as the promote (setting one redeploys the
# Worker and resets occupied rooms: one reset, at the moment the owner chose). A promote, or any
# release that deploys to production, refuses without them.
if { [ -z "$DRY" ] && [ -z "$STUB" ]; } || [ -n "${MIRA_SECRETS_STUB:-}" ]; then
  [ -n "$PROMOTE" ] || need_secrets wrangler.staging.toml syn3h-staging
  if [ -n "$BETA" ] || [ -n "$STAGE_ONLY" ]; then need_secrets wrangler.toml syn3h warn # rename-keep: the production Worker's name
  else need_secrets wrangler.toml syn3h; fi # rename-keep: the production Worker's name
fi
echo "Assets: $(find "$DEST/dist" -type f ! -name '*.map' ! -name .assetsignore | wc -l | tr -d ' ') files, $(du -sh "$DEST/dist" | cut -f1) with maps"
node tools/build-size-check.mjs "$DEST/dist" || fail "build size check failed (production untouched)"

# Kill a process and all its descendants, by PID only.
killtree() {
  for c in $(pgrep -P "$1" 2>/dev/null); do killtree "$c"; done
  kill "$1" 2>/dev/null || true
}
PIDS=""
cleanup() { for p in $PIDS; do killtree "$p"; done; }

# Wait until an address serves a frozen build everywhere we can see: Cloudflare's edges switch
# versions over minutes, and a page can get one build's HTML and the other's missing files.
# settle <url> <frozen dir> <log> [--feed] [--frozen [--new-only]]: five entry passes in a row
# about 6 s apart (any failure starts the count again), giving up after 180 s. With --frozen, the
# full frozen check must then pass too; an edge still answering the new release's routes from the
# previous deployment starts the count again, and that settle gives up after 300 s instead: the
# last passing release needed about 125 s for its entry settle alone, and each frozen pass adds
# about 15 s (tools/settle-gate.mjs, #723: release 3452 failed on such an edge after its entry
# check settled).
# The log exists from the start, so a failure path can always tail it.
settle() { : >>"$3"; node tools/settle-gate.mjs "$@"; }

# Set from the moment the deploy starts until the release is accepted. Leaving the script
# while it is set, for any reason, rolls back.
DEPLOYED=""
STAGING_DEPLOYED=""
# Set at each place this script really ends well. On an unset variable the shell on macOS stops the
# script but hands the exit trap 0, so a release that died halfway read as rc=0 (#1103).
FINISHED=""

roll_back_staging() {
  echo "Rolling staging back to Worker version $STAGING_PREV_VERSION (build $STAGING_LIVE_ID)." >&2
  if [ -n "$STUB" ]; then
    echo "STUB: rollback staging syn3h-staging to $STAGING_PREV_VERSION" >&2
    return
  fi
  with_cf_token node "$WRANGLER" rollback "$STAGING_PREV_VERSION" --config "$DEST/wrangler.staging.toml" --name syn3h-staging --message "Failed staging release $N" --yes </dev/null || {
    echo "STAGING ROLLBACK FAILED: inspect syn3h-staging immediately." >&2
    return 1
  }
  _passes=0; _start=$(date +%s)
  while [ "$_passes" -lt 5 ]; do
    if [ "$(staging_build_id "$STAGING_RESTORE_URL" 2>/dev/null || true)" = "$STAGING_LIVE_ID" ]; then _passes=$((_passes + 1)); else _passes=0; fi
    if [ $(( $(date +%s) - _start )) -ge 180 ]; then
      echo "STAGING ROLLBACK UNVERIFIED: $STAGING_RESTORE_URL did not settle on $STAGING_LIVE_ID." >&2
      return 1
    fi
    [ "$_passes" -ge 5 ] || sleep 6
  done
  echo "Staging restored: $STAGING_RESTORE_URL serves $STAGING_LIVE_ID." >&2
}
roll_back() {
  trap '' INT TERM
  printf '\nROLLING BACK: release-%s was not accepted; returning production to %s (frozen copy %s)...\n' "$N" "$PREV_REL" "$PREV_ID" >&2
  _rlog="/tmp/syn3h-release-$N-rollback-check.log"; : >"$_rlog"
  if [ -n "$STUB" ]; then
    echo "STUB: tools/rollback.sh $PREV_REL" >&2
  elif ! tools/rollback.sh "$PREV_REL" >&2; then
    # rollback.sh fails on its own smoke too, and a smoke right after the switch can load a
    # page from an edge still serving the other build. Settle, then smoke once more.
    echo "rollback.sh did not verify; waiting for the edges to settle and smoking once more..." >&2
    if ! settle https://syn3h.af-4e7.workers.dev/ "../Syn3h-stable/$PREV_ID" "$_rlog" \
      || ! node tools/net-smoke.mjs https://syn3h.af-4e7.workers.dev/ >"$_rlog-smoke" 2>&1; then
      tail -5 "$_rlog" "$_rlog-smoke" >&2 2>/dev/null
      printf '\nROLLBACK FAILED: production may still serve release-%s. Run tools/rollback.sh %s now.\n' "$N" "$PREV_REL" >&2; return 1
    fi
    grep '^NET SMOKE SUMMARY' "$_rlog-smoke" >&2 || true
  fi
  # Verify both addresses, the owner-facing domain included: rollback.sh checks workers.dev only.
  for url in https://syn3h.af-4e7.workers.dev/ https://mira.cc/; do
    settle "$url" "../Syn3h-stable/$PREV_ID" "$_rlog" || { tail -5 "$_rlog" >&2; printf '\nROLLBACK FAILED: %s does not serve %s. Run tools/rollback.sh %s now.\n' "$url" "$PREV_REL" "$PREV_REL" >&2; return 1; }
    printf 'Verified %s (5 passes in a row): %s\n' "$url" "$(tail -1 "$_rlog")" >&2
  done
  [ -z "$PREV_CURRENT" ] || ln -sfn "$PREV_CURRENT" ../Syn3h-stable/current
  printf '\nROLLED BACK: production serves %s again, verified on workers.dev and mira.cc. release-%s was not recorded or tagged.\n' "$PREV_REL" "$N" >&2
}
on_exit() {
  status=$?
  trap - EXIT
  if [ "$status" -eq 0 ] && [ -z "${FINISHED:-}" ]; then
    status=1
    printf '\nRELEASE DID NOT FINISH: the script stopped before its end; the reason is above. Check what is live before running it again.\n' >&2
  fi
  if [ -n "$STAGING_DEPLOYED" ]; then
    trap '' INT TERM
    roll_back_staging || true
    if [ "$(readlink ../Syn3h-stable/current 2>/dev/null || true)" = "$ID" ]; then
      if [ -n "$PREV_CURRENT" ]; then ln -sfn "$PREV_CURRENT" ../Syn3h-stable/current
      else rm ../Syn3h-stable/current; fi
    fi
    [ "$status" -ne 0 ] || status=1
  fi
  cleanup
  # The staging clone is only needed while staging is checked; its logs stay in /tmp.
  [ -z "${STAGING_DEST:-}" ] || rm -rf "$STAGING_DEST"
  if [ -n "$DEPLOYED" ]; then roll_back || true; [ "$status" -ne 0 ] || status=1; fi
  exit "$status"
}
trap on_exit EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

# Wait for an HTTP server to answer, up to $2 seconds.
wait_http() {
  i=0
  until curl -sf -o /dev/null "$1"; do
    i=$((i + 1)); [ "$i" -le "$2" ] || return 1; sleep 1
  done
}

LOG="/tmp/syn3h-release-$N"
if [ -n "$DRY" ]; then
  # --- Dry run: the deploy checks, then the frozen copy served locally ----------------------
  echo "Checking the deploy bundle (wrangler deploy --dry-run)..."
  (cd "$DEST" && with_cf_token node "$WRANGLER" deploy --dry-run --outdir "$LOG-bundle") >"$LOG-check.log" 2>&1 \
    || { tail -30 "$LOG-check.log"; fail "wrangler deploy --dry-run"; }
  grep -iE "Total Upload|gzip|bindings|ROOMS|ASSETS" "$LOG-check.log" || true
  machine quiet
  PORT="${RELEASE_DRY_PORT:-8795}"
  PROXY_PORT=$((PORT + 1))
  # Serve the frozen copy with all file watchers disabled (#265): wrangler dev --local watches
  # dist/ unconditionally and false macOS FSEvents notifications on dist/assets/*.js.map reload
  # workerd and drop every live WebSocket with close code 1006 mid-smoke.
  (cd "$DEST" && exec node "$REPO/tools/dry-run-server.mjs" --dir "$DEST" --port "$PORT" --ip 127.0.0.1) >"$LOG-dev.log" 2>&1 &
  PIDS="$PIDS $!"
  wait_http "http://127.0.0.1:$PORT/" 90 || { tail -30 "$LOG-dev.log"; fail "wrangler dev did not start"; }
  URL="http://127.0.0.1:$PORT/"
  echo "Serving the frozen copy at $URL"
else
  # --- Staging --------------------------------------------------------------------------------
  # The same frozen build on the staging Worker first (wrangler.staging.toml: its own name, its
  # own rooms, no routes), checked on Cloudflare's real network before production is touched.
  # A failed beta or staging-only release restores the previous staging Worker.
  # Promote skips this: the same bytes were deployed and checked here when they shipped as a beta.
  if [ -z "$PROMOTE" ]; then
  machine quiet
  # Wait for an idle machine here, before the deploy: after it, an unchecked build is on the beta address.
  [ -n "$STUB" ] || python3 tools/smoke-busy.py wait staging || true
  if [ -n "$RESUME" ]; then
  # Nothing is copied or deployed: the checks read the frozen copy itself. (STAGING_DEST stays
  # unset: on_exit removes it, and it must never name a frozen copy.)
  STAGING_CHECK="$DEST"
  else
  STAGING_DEST="$DEST.staging"; STAGING_CHECK="$STAGING_DEST"
  rm -rf "$STAGING_DEST"; cp -Rc "$DEST" "$STAGING_DEST" 2>/dev/null || cp -R "$DEST" "$STAGING_DEST"
  if [ -z "$BETA" ]; then
    # --staging only: mark the page so a stray visitor cannot take staging for the real game.
    # A beta is deployed unedited: the bytes the owner tests are the bytes that ship, and the
    # Worker tells beta from production by hostname (robots, noindex, the beta mark).
    printf 'User-agent: *\nDisallow: /\n' > "$STAGING_DEST/dist/robots.txt"
    sed 's#<title>#<title>[staging] #' "$STAGING_DEST/dist/index.html" > "$STAGING_DEST/dist/index.html.tmp"
    mv "$STAGING_DEST/dist/index.html.tmp" "$STAGING_DEST/dist/index.html"
  fi
  echo "Deploying to staging${BETA:+ (beta, unedited)}..."
  [ -z "$BETA$STAGE_ONLY" ] || STAGING_DEPLOYED=1
  fi
  if [ -n "$STUB" ]; then
    [ -n "$RESUME" ] || echo "STUB: (cd $STAGING_DEST && wrangler deploy --config wrangler.staging.toml --message \"$MILESTONE $COMMIT: $NOTE\")"
    if [ -n "$BETA$STAGE_ONLY" ] && [ "${MIRA_RELEASE_FORCE_FAIL:-}" = smoke ]; then fail "net-smoke failed on staging (forced)"; fi
  else
    if [ -n "$RESUME" ]; then
      STAGING_URL="https://syn3h-staging.af-4e7.workers.dev/" # rename-keep: the staging Worker's address
      _served="$(curl -sf --max-time 15 "${STAGING_URL}build.json" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{process.stdout.write(JSON.parse(s).id||"")}catch{}})')"
      [ "$_served" = "$ID" ] || fail "staging serves ${_served:-nothing readable}, not $ID: nothing to resume (deploy a new beta)"
    else
    _deploy_ok=0
    for _try in 1 2 3; do
      if (cd "$STAGING_DEST" && with_cf_token node "$WRANGLER" deploy --config wrangler.staging.toml --message "$MILESTONE $COMMIT: $NOTE" </dev/null) >"$LOG-staging-deploy.log" 2>&1; then
        _deploy_ok=1
        break
      fi
      [ "$_try" = 3 ] && break
      echo "staging deploy failed (attempt $_try/3); retrying in 5 s..." >&2
      sleep 5
    done
    [ "$_deploy_ok" = 1 ] || { cat "$LOG-staging-deploy.log"; fail "staging deploy failed (production untouched)"; }
    STAGING_URL="$(grep -oE 'https://[a-z0-9.-]+\.workers\.dev' "$LOG-staging-deploy.log" | head -1)/"
    [ "$STAGING_URL" != "/" ] || fail "no staging address in the deploy output (production untouched)"
    fi
    echo "Staging address: $STAGING_URL"
    settle "$STAGING_URL" "$STAGING_CHECK" "$LOG-staging-assets.log" --feed --frozen || { tail -20 "$LOG-staging-assets.log"; fail "staging did not settle on the frozen build (production untouched)"; }
    tail -1 "$LOG-staging-assets.log"
    node tools/frozen-versions.mjs check "$STAGING_URL" "$STAGING_CHECK" >"$LOG-staging-frozen.log" 2>&1 \
      || { cat "$LOG-staging-frozen.log"; fail "frozen version links are broken on staging (production untouched)"; }
    tail -2 "$LOG-staging-frozen.log"
    SHOT_PARENT="$(mktemp -d /tmp/syn3h-shot-release-staging.XXXXXX)" || fail "could not reserve staging evidence directory"
    echo "Smoke testing staging, with shot evidence in $SHOT_PARENT/evidence ..."
    # Staging has its own crash budget, larger than production's: a crash is the machine, not
    # the game, so it is a rerun, up to four; a game failure stops the release at once.
    _prod_crashes="${MIRA_CRASH_COUNT:-}"; MIRA_CRASH_COUNT="$(mktemp /tmp/syn3h-crash-count-staging.XXXXXX)"; MIRA_CRASH_CAP=4
    _staging_ok=1; MIRA_BUSY_WAIT_S=0; export MIRA_BUSY_WAIT_S
    run_smoke "$STAGING_URL" "$LOG-staging-smoke.log" "$SHOT_PARENT/evidence" || _staging_ok=""
    unset MIRA_BUSY_WAIT_S
    MIRA_CRASH_CAP=2; if [ -n "$_prod_crashes" ]; then MIRA_CRASH_COUNT="$_prod_crashes"; else unset MIRA_CRASH_COUNT; fi
    [ -n "$_staging_ok" ] || fail "net-smoke failed on staging (production untouched; see $LOG-staging-smoke.log)"
  fi
  if [ -n "$BETA" ]; then
    # The owner tests at https://beta.mira.cc/ (the staging Worker's Custom Domain): it must serve
    # this exact build too, with its certificate, its socket and the short public check.
    BETA_URL="https://beta.mira.cc/"
    if [ -z "$STUB" ]; then
      settle "$BETA_URL" "$STAGING_CHECK" "$LOG-beta-assets.log" --feed || { tail -20 "$LOG-beta-assets.log"; fail "beta.mira.cc did not settle on the frozen build (production untouched)"; }
      tail -1 "$LOG-beta-assets.log"
      MIRA_SHORT_CHECK=1 MIRA_DOMAIN_WORKER=syn3h-staging tools/domain.sh check beta.mira.cc --zone mira.cc >"$LOG-beta.log" 2>&1 \
        || { cat "$LOG-beta.log"; fail "beta.mira.cc acceptance failed (production untouched)"; }
      cat "$LOG-beta.log"
    fi
    BWHEN="$(TZ=America/Los_Angeles date '+%Y-%m-%d %H:%M %Z')"
    # Recorded in the repository (commit it with the beta's record): the Updates feed lists betas
    # from it, and release-notes.mjs counts its versions as used.
    if [ -z "$STUB" ]; then
      [ -f release-notes/betas.tsv ] || printf '# Every beta shipped to beta.mira.cc (ops/RELEASE.md), oldest first. Written by tools/release.sh --beta.\n# version\tmilestone tag\tcommit\tPacific time\tfrozen id\tfingerprint (tools/frozen-fingerprint.mjs)\n' > release-notes/betas.tsv
      node tools/release-tiers.mjs summarize-beta-live "$LOG-staging-smoke.log" "$LOG-beta.log" \
        || fail "beta live check result counts were incomplete (production untouched)"
      printf '%s\t%s\t%s\t%s\t%s\t%s\n' "$CALVER" "$MILESTONE" "$COMMIT" "$BWHEN" "$ID" "$FINGERPRINT" >> release-notes/betas.tsv
    fi
    STAGING_DEPLOYED=""
    # Room voice through the real relay (#841): two pages with fake microphones in a fresh room.
    # Reported, never fatal: the beta is accepted and recorded by now, and a fault in the relay
    # service or in this check is no reason to take it down.
    if [ -z "$STUB" ]; then
      echo "Checking room voice on $BETA_URL (about a minute)..."
      if node tools/voice-smoke.mjs "$BETA_URL" >"$LOG-beta-voice.log" 2>&1; then
        echo "VOICE CHECK: passed, $(grep -c '^VOICE PASS' "$LOG-beta-voice.log") checks on $BETA_URL"
      else
        grep '^VOICE FAIL' "$LOG-beta-voice.log" >&2 || tail -5 "$LOG-beta-voice.log" >&2 || true
        printf 'VOICE CHECK FAILED on %s. The beta stands; tell the coordinator (log: %s).\n' "$BETA_URL" "$LOG-beta-voice.log" >&2
      fi
    fi
    # The ten core browser checks (ops/browser-core.json) belong to the beta cut (#1103): the
    # promotion reads their saved result for this exact commit and refuses without a pass. They are
    # about ten minutes of Chrome and WebKit, so they do not run on this machine (#1050) unless
    # MIRA_BROWSER_CORE_ON_MAC names a reason, and then only after BETA OK is printed: the line to run
    # on the M5 is printed under it. Never fatal: the beta is live and recorded by now.
    CORE_RESULT="../Syn3h-stable/tiers/browser-core-$COMMIT_FULL.json"
    CORE_LINE="node tools/release-tiers.mjs browser-core --commit $COMMIT_FULL --result"
    echo
    echo "BETA OK: $CALVER ($MILESTONE $COMMIT), frozen as $ID, is live at $BETA_URL. Production was not touched."
    CORE_DONE=""
    if [ -z "$STUB" ] && [ -n "${MIRA_BROWSER_CORE_ON_MAC:-}" ]; then
      echo "Running the core browser checks on this machine (MIRA_BROWSER_CORE_ON_MAC=$MIRA_BROWSER_CORE_ON_MAC), about ten minutes..."
      if $CORE_LINE "$CORE_RESULT" >"$LOG-beta-browser-core.log" 2>&1; then
        CORE_DONE=1
        grep -E '^TIER SUMMARY|SUBSTITUTED BROWSER|^Result written' "$LOG-beta-browser-core.log" || true
      else
        tail -20 "$LOG-beta-browser-core.log" >&2 || true
        printf 'CORE BROWSER CHECKS FAILED for %s. The beta stands; a promotion refuses until they pass (log: %s).\n' "$COMMIT" "$LOG-beta-browser-core.log" >&2
      fi
    fi
    if [ -z "$CORE_DONE" ]; then
      echo "Before a promotion, the core browser checks must pass for this commit. Run them on the M5 (Chrome and WebKit installed, heavy work allowed):"
      echo "  $CORE_LINE <file>"
      echo "then put the result here as $CORE_RESULT (the promotion refuses without it)."
    fi
    echo "The production checks run on the M5 too, ahead of the promotion, on a copy of $ID:"
    echo "  node tools/release-tiers.mjs production --frozen <copy of $ID> --fingerprint ${FINGERPRINT:-<fingerprint>} --receipt <file>"
    echo "Read its LOOK lines, then put the receipt here as ../Syn3h-stable/tiers/$ID.json (the promotion reads it and runs none of them)."
    # The long sweeps (npm run test:sweeps, #1103) are never run here and never stop a beta. Queuing
    # them on Nexus is the operator's step after BETA OK (ops/RELEASE.md), and the promotion says in
    # one line whether they passed on this build.
    if git show "$COMMIT_FULL:package.json" 2>/dev/null | grep -q '"test:sweeps"'; then
      echo "YOUR STEP NOW: queue the long sweeps for this commit on Nexus, in turn (never 'first', never on this Mac), under your own thread id:"
      echo "  python3 ~/mira-runner/nexus-queue.py add --base --by <your thread id> run $COMMIT_FULL long-sweeps --limit 1200 -- 'node tools/release-tiers.mjs sweeps --commit $COMMIT_FULL --result \"\$HOME/mira-queue/suites/sweeps-$COMMIT_FULL.json\"'"
      echo "Send the result line to the coordinator, and put the result file here as ../Syn3h-stable/tiers/sweeps-$COMMIT_FULL.json: the promotion states whether they passed on this build."
    else
      echo "The long sweeps (npm run test:sweeps) are not present at $COMMIT: nothing to queue."
    fi
    echo "Promote only on the owner's approval of $CALVER in their own words:"
    echo "  tools/release.sh <n> \"$NOTE\" --promote $ID --approved $CALVER --approval \"<their words>\""
    FINISHED=1; exit 0
  fi
  fi
  if [ -n "$STAGE_ONLY" ]; then
    STAGING_DEPLOYED=""
    echo
    echo "STAGING OK: $MILESTONE ($COMMIT) frozen as $ID passed on the staging Worker. Production was not touched; nothing was recorded or tagged."
    echo "Note: this repointed ../Syn3h-stable/current at $ID."
    FINISHED=1; exit 0
  fi
  if [ -n "$PROMOTE" ] || [ -n "${MIRA_DIRECT_RELEASE:-}" ]; then
    machine running
    _tier_receipt="../Syn3h-stable/tiers/$ID.json"
    if [ -z "$PROMOTE" ] && [ -z "$STUB" ]; then
      # A direct release was never a beta, so nothing saved its core browser checks: run them now.
      node tools/release-tiers.mjs browser-core --commit "$COMMIT_FULL" --result "../Syn3h-stable/tiers/browser-core-$COMMIT_FULL.json" \
        || fail "the core browser checks failed (production untouched)"
    fi
    # A promotion has read the M5's receipt, or run the checks here for a named reason, already,
    # before anything was changed (the Freeze step above).
    if [ -n "$PROMOTE" ]; then
      :
    elif [ -n "${MIRA_TIER_FORCE:-}" ]; then
      run_tier production --frozen "$DEST" --fingerprint "${FINGERPRINT:-}" --receipt "$_tier_receipt" --force
    else
      run_tier production --frozen "$DEST" --fingerprint "${FINGERPRINT:-}" --receipt "$_tier_receipt"
    fi
  fi
  # --- Deploy ---------------------------------------------------------------------------------
  machine quiet
  echo "Deploying from the frozen copy..."
  # From here until the release is accepted, leaving the script rolls back (on_exit).
  DEPLOYED=1
  if [ -n "$STUB" ]; then
    # Prove the failure path without Cloudflare: print the deploy, serve the frozen copy here.
    echo "STUB: (cd $DEST && wrangler deploy $UPDATE_MODE --tag release-$N --message \"$MILESTONE $COMMIT: $NOTE\")"
    PORT="${RELEASE_DRY_PORT:-8795}"
    (cd "$DEST" && exec node "$REPO/tools/dry-run-server.mjs" --dir "$DEST" --port "$PORT" --ip 127.0.0.1) >"$LOG-dev.log" 2>&1 &
    PIDS="$PIDS $!"
    printf 'https://stub.invalid.workers.dev\nCurrent Version ID: stub\n' >"$LOG-deploy.log"
  fi
  # Not interactive: if the account has no workers.dev subdomain yet, wrangler stops here with
  # a link to register one in the dashboard rather than choosing a public name for us.
  if [ -z "$STUB" ] && ! (cd "$DEST" && with_cf_token node "$WRANGLER" deploy $UPDATE_MODE --tag "release-$N" --message "$MILESTONE $COMMIT: $NOTE" </dev/null) >"$LOG-deploy.log" 2>&1; then
    cat "$LOG-deploy.log"; fail "wrangler deploy (see $LOG-deploy.log)"
  fi
  cat "$LOG-deploy.log"
  grep -q "Current Version ID" "$LOG-deploy.log" || fail "wrangler deploy did not report a version (see $LOG-deploy.log)"
  URL="$(grep -oE 'https://[a-z0-9.-]+\.workers\.dev' "$LOG-deploy.log" | head -1)/"
  VERSION="$(grep -oE 'Current Version ID: [0-9a-f-]+' "$LOG-deploy.log" | awk '{print $4}')"
  [ "$URL" != "/" ] || fail "no workers.dev address in the deploy output (see $LOG-deploy.log)"
  [ -z "$STUB" ] || URL="http://127.0.0.1:$PORT/"
  echo "Public address: $URL (version $VERSION)"
  # A new workers.dev name can take a moment to resolve.
  wait_http "$URL" 120 || fail "$URL did not answer within two minutes"
  # An HTTP 200 can still be an older edge deployment. Wait until this exact entry bundle is
  # served five times in a row before gameplay acceptance, retaining every mismatch.
  settle "$URL" "$DEST" "$LOG-assets.log" --feed --frozen $FROZEN_SCOPE || { tail -20 "$LOG-assets.log"; fail "public entry bundle and frozen versions did not settle on the frozen build within five minutes"; }
  tail -1 "$LOG-assets.log"
fi

# --- Frozen versions ------------------------------------------------------------------------
# This release's page and every one of its files, as its page asks for them, and the page of
# every earlier version (served from R2), fetched and hashed 16 at a time. Served locally (a dry
# run or a stub) there is no R2, so only this release is checked (FROZEN_SCOPE); staging checks them
# all. The settle above already waited for this check to pass once; this run has no tolerance.
node tools/frozen-versions.mjs check "$URL" "$DEST" $FROZEN_SCOPE >"$LOG-frozen.log" 2>&1 \
  || { cat "$LOG-frozen.log"; fail "frozen version links are broken at $URL (see $LOG-frozen.log)"; }
tail -2 "$LOG-frozen.log"

# --- Smoke test -----------------------------------------------------------------------------
echo "Smoke testing $URL ..."
SHOT_PARENT="$(mktemp -d /tmp/syn3h-shot-release-normal.XXXXXX)" || fail "could not reserve smoke evidence directory"
echo "Shot evidence: $SHOT_PARENT/evidence ($URL)"
[ "${MIRA_RELEASE_FORCE_FAIL:-}" != smoke ] || fail "net-smoke failed against $URL (forced by MIRA_RELEASE_FORCE_FAIL=smoke)"
if [ -n "$DRY" ]; then
  run_smoke "$URL" "$LOG-smoke.log" "$SHOT_PARENT/evidence" || fail "net-smoke failed against $URL (see $LOG-smoke.log)"
  # Steps passed, connection drops ridden through and step retries, for the release ledger.
  SMOKE_SUMMARY="$(grep '^NET SMOKE SUMMARY ' "$LOG-smoke.log" | tail -1 | sed 's/^NET SMOKE SUMMARY //')"
else
  # Production: only what a deploy can break. The gameplay rules were proven on the same frozen
  # build by the full smoke on staging and in the dry run (tools/public-check.mjs).
  run_public_check "$URL" "$LOG-smoke.log" || fail "public check failed against $URL (see $LOG-smoke.log)"
  SMOKE_SUMMARY="$(grep '^PUBLIC CHECK ' "$LOG-smoke.log" | tail -1)"
fi

if [ -n "$DRY" ]; then
  npx tsx server/latency-proxy.ts --listen "$PROXY_PORT" --target "http://127.0.0.1:$PORT" --rtt 150 --jitter 30 >"$LOG-proxy.log" 2>&1 &
  PIDS="$PIDS $!"
  wait_http "http://127.0.0.1:$PROXY_PORT/" 30 || fail "latency proxy did not start"
  echo "Smoke testing through 150 ms round trip with 0 to 30 ms jitter each way..."
  SHOT_PARENT="$(mktemp -d /tmp/syn3h-shot-release-latency.XXXXXX)" || fail "could not reserve latency evidence directory"
  echo "Shot evidence: $SHOT_PARENT/evidence (latency)"
  run_smoke "http://127.0.0.1:$PROXY_PORT/" "$LOG-smoke-latency.log" "$SHOT_PARENT/evidence" || fail "net-smoke failed with latency (see $LOG-smoke-latency.log)"
  echo
  echo "DRY RUN OK: $MILESTONE ($COMMIT) frozen as $ID is deployable. Nothing was deployed or tagged."
  echo "Note: this repointed ../Syn3h-stable/current at $ID."
  FINISHED=1; exit 0
fi

# --- Primary public acceptance ---------------------------------------------------------------
# A workers.dev pass does not establish that the owner-facing domain serves the same assets.
PRIMARY_URL="https://mira.cc/"
settle "$PRIMARY_URL" "$DEST" "$LOG-primary-assets.log" --feed --frozen || { tail -20 "$LOG-primary-assets.log"; fail "primary entry bundle and frozen versions did not settle on the frozen build within five minutes"; }
tail -1 "$LOG-primary-assets.log"
if ! MIRA_SHORT_CHECK=1 tools/domain.sh check mira.cc >"$LOG-primary.log" 2>&1; then
  cat "$LOG-primary.log"
  fail "primary domain acceptance failed; roll back the deployment"
fi
cat "$LOG-primary.log"
node tools/frozen-versions.mjs check "$PRIMARY_URL" "$DEST" >"$LOG-primary-frozen.log" 2>&1 \
  || { cat "$LOG-primary-frozen.log"; fail "frozen version links are broken on the primary domain; roll back the deployment"; }
tail -2 "$LOG-primary-frozen.log"

[ -z "$STUB" ] || fail "stub run reached the record step; a stub records nothing"
# Accepted: from here on a failure does not roll back.
DEPLOYED=""

# The other addresses send players to mira.cc by Single Redirect rules outside the release
# (docs/MIRA-CUTOVER.md). A failure is reported loudly but does not undo the release, which cannot
# have caused it. On the old hosts only navigations are redirected. A page left open on the old
# www host still loads its lazy chunks and /v/versions.json from its own origin, and keeps its room
# socket. The old bare domain has been a redirect-only placeholder with no origin since 22 November
# 2026: no page was ever open there, so only its navigation redirect is checked.
OLD_HOSTS="www.syn3h.com syn3h.com" # rename-keep: the old addresses themselves
OPEN_PAGE_HOST="www.syn3h.com" # rename-keep: the old address pages may still be open on
address_check() { # <what went wrong>: a loud failure that does not fail the release
  printf '\nADDRESS CHECK FAILED: %s The release stands; fix the redirect rule.\n' "$1" >&2
}
probe="/?room=redirect-check&v=26.11.1503"
for host in www.mira.cc $OLD_HOSTS; do
  got="$(curl -s -o /dev/null --max-time 20 -w '%{http_code} %{redirect_url}' -H 'Sec-Fetch-Mode: navigate' -H 'Sec-Fetch-Dest: document' \
    -H 'Accept: text/html,application/xhtml+xml' "https://$host$probe" || true)"
  case "$got" in 30[1278]" https://mira.cc$probe") echo "Redirect ok: a page opened at https://$host/ goes to mira.cc with its path and query" ;;
    *) address_check "a page opened at https://$host$probe answered \"$got\", not a redirect to https://mira.cc$probe." ;; esac
done
for host in $OPEN_PAGE_HOST; do
  got="$(curl -s -o /dev/null --max-time 20 -w '%{http_code}' -H 'Sec-Fetch-Mode: cors' -H 'Sec-Fetch-Dest: empty' -H 'Accept: application/json' "https://$host/v/versions.json" || true)"
  [ "$got" = 200 ] && echo "No redirect for a page's own fetches: https://$host/v/versions.json answers 200" \
    || address_check "https://$host/v/versions.json, fetched as an open page would, answered $got, not 200: pages left open there cannot load."
done
ws_code="$(curl -s -o /dev/null --http1.1 --max-time 5 -w '%{http_code}' -H 'Connection: Upgrade' -H 'Upgrade: websocket' -H 'Sec-WebSocket-Version: 13' \
  -H 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==' "https://www.syn3h.com/ws?room=redirect-check" || true)" # rename-keep
[ "$ws_code" = 101 ] && echo "Old socket ok: the old host's /ws still upgrades" \
  || address_check "wss://www.syn3h.com/ws answered $ws_code, not 101: pages left open there lose their room." # rename-keep

# --- Record ---------------------------------------------------------------------------------
WHEN="$(TZ=America/Los_Angeles date '+%Y-%m-%d %H:%M %Z')"
printf '%s\t%s\t%s\t%s\t%s\t%s\t%s\n' "release-$N" "$WHEN" "$URL" "$MILESTONE" "$COMMIT" "$VERSION" "$ID" >> ../Syn3h-stable/releases.tsv
# Accepted: keep this release (a second copy in ../Syn3h-stable/versions) and store it in R2,
# verified, so later releases can serve it. A failure does not undo a verified release, but it is
# loud: the release ends with exit 1, and the next release's r2-preflight uploads it or stops.
ARCHIVE_FAILED=""
with_cf_token node tools/frozen-versions.mjs archive "$DEST" "$CALVER" >"$LOG-archive.log" 2>&1 || ARCHIVE_FAILED=1
tail -3 "$LOG-archive.log"
[ -z "$ARCHIVE_FAILED" ] || printf '\nARCHIVE FAILED: release-%s is live, but %s is not verified in R2 (see %s).\nRun: bash -c %s\n\n' "$N" "$CALVER" "$LOG-archive.log" "'. tools/cloudflare-token.sh; with_cf_token node tools/frozen-versions.mjs archive $DEST $CALVER'" >&2
git tag -a "release-$N" -m "release-$N: $NOTE ($URL, version $VERSION)" "$COMMIT_FULL"
if [ -n "$PROMOTE" ]; then
  # The owner's approval, in their own words, beside the version it approved.
  printf '%s\t%s\t%s\t%s\t%s\n' "$CALVER" "$WHEN" "$ID" "release-$N" "$APPROVAL" >> ../Syn3h-stable/approvals.tsv
  echo "Approval recorded for $CALVER: \"$APPROVAL\""
elif [ -n "${MIRA_DIRECT_RELEASE:-}" ]; then
  # A direct release is always explained: the Foreman's reason beside the version.
  printf '%s\t%s\t%s\t%s\t%s\n' "$CALVER" "$WHEN" "$ID" "release-$N" "DIRECT: $MIRA_DIRECT_RELEASE" >> ../Syn3h-stable/approvals.tsv
  echo "Direct release recorded for $CALVER: \"$MIRA_DIRECT_RELEASE\""
fi
echo
echo "RELEASE OK: release-$N is live at $URL"
echo "For ops/RELEASES.md:"
echo "- release-$N, $WHEN: $URL from $MILESTONE ($COMMIT), Worker version $VERSION, frozen copy $ID. $NOTE. Public smoke: ${SMOKE_SUMMARY:-no summary}."

# These artifacts describe an already verified release. A capture or draft failure must
# never turn a successful deploy into a failed release or trigger rollback.
if ! (
  printf '%s\t%s\t%s\t%s\tproduction\n' "$CALVER" "$MILESTONE" "$COMMIT" "$WHEN" >> release-notes/history.tsv || exit 1
  git tag -a "$CALVER" -m "Mira $CALVER ($MILESTONE, release-$N)" "$COMMIT_FULL" || exit 1
  # Notes are written and committed before the tag now; draft only when there are none.
  [ -f "release-notes/releases/$CALVER.md" ] || node tools/release-notes.mjs draft "$CALVER" "${PREV:-m00-proposal}" "release-$N"
); then
  echo "Warning: release is live; calendar tag or notes need repair. Inspect history before retrying."
fi
# The showcase is a separate step: a full-quality capture holds a heavy slot for about half an
# hour, so it never runs inside a release. See docs/RELEASE-SHOWCASE.md.
# It is a browser capture, so tools/heavy.sh refuses it on this machine (#1050): the coordinator says where it runs.
echo "Next, when no release is running: the showcase, node tools/showcase.mjs --version $CALVER --publish (not on this machine: ask the coordinator where, #1050)"
echo "After pushing main and the tags: tools/vantage.sh $CALVER (the hosted check, with this release's own checker)"

# The second vantage point (the same short public check from a GitHub-hosted machine) is no
# longer started here: run tools/vantage.sh <version> after main and the tags are pushed, so the
# hosted machine checks out this release's own checker (docs/NAMES.md).

# Refresh aggregate dashboard tiles after the release record exists. The host supplies
# MIRA_SESSION_STATE; never store its value in the repository or published dashboard.
if [ -f tools/dashboard-stats.mjs ]; then
  if ! node tools/dashboard-stats.mjs >"$LOG-dashboard-stats.log" 2>&1; then
    echo "Warning: release is live; dashboard statistics need refresh. See $LOG-dashboard-stats.log."
  fi
fi

# Last, so every other step has run: a release whose archive failed ends in failure.
[ -z "${ARCHIVE_FAILED:-}" ] || { echo "release-$N is live but $CALVER is NOT stored in R2: run the archive command above before the next release." >&2; exit 1; }
FINISHED=1
