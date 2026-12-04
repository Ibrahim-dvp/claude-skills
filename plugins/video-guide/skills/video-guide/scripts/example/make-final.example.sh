#!/bin/sh
# One command for the final deliverables: build the app, start it, record every guide, name the
# files, stop everything. A TEMPLATE: replace every <...> and every APP_* command with your own.
#
#   sh make-final.sh                 voiced final        -> deliverables/
#   STUB=1 sh make-final.sh          silent rehearsal (no ElevenLabs characters) -> rehearsal/
#   VOICE=<id> sh make-final.sh      another ElevenLabs voice
#   SKIP_BUILD=1 sh make-final.sh    reuse the current build of the app
#   ONLY=B sh make-final.sh          record only guide B (or ONLY=A)
#
# Throwaway stack only: a local test database, a mail catcher started and stopped here, the app
# started and stopped here. It never checks out, pulls or commits anything in the app's repo.
# Run it from the working folder that holds make.js, record-A.js, record-B.js, guide-*.json.
set -eu
HERE="$(cd "$(dirname "$0")" && pwd)"
REPO="<path to the app's repo>"
PORT="${PORT:-3100}"
HEALTH="http://127.0.0.1:$PORT/<a page that answers 200 when the app is up>"
VOICE="${VOICE:-<default ElevenLabs voice id>}"
MAILCATCHER=vg-mailcatcher                       # container name, ours only
CLIENT="<Client>"; PRODUCT="<Product>"; LANG_A=EN; LANG_REVIEW=EN
if [ "${STUB:-0}" = 1 ]; then VOICE=stub; DEST="$HERE/rehearsal"; else DEST="$HERE/deliverables"; fi

# ---- the app's own commands (replace) ----
APP_BUILD()   { (cd "$REPO" && npm run build); }
APP_MIGRATE() { (cd "$REPO" && npm run db:migrate); }
APP_START()   { (cd "$REPO" && nohup npm start > "$HERE/server.log" 2>&1 & echo $! > "$HERE/server.pid"); }

stop_server() {
  # Only what this script started, by the PID it recorded. Never by process name.
  if [ -f "$HERE/server.pid" ]; then kill "$(cat "$HERE/server.pid")" 2>/dev/null || true; rm -f "$HERE/server.pid"; fi
  # On Windows (Git Bash) a `kill` of the shell leaves node running: record the PID listening on
  # $PORT after start-up and stop that one too, e.g. taskkill //PID <pid> //T //F.
}
cleanup() { stop_server; docker stop "$MAILCATCHER" >/dev/null 2>&1 || true; echo "cleanup: app and mail catcher stopped"; }
trap cleanup EXIT INT TERM

# ---- 1. the repo: on the branch you mean to show, clean; print the commit ----
echo "app at $(git -C "$REPO" rev-parse --abbrev-ref HEAD) $(git -C "$REPO" rev-parse --short HEAD)"
[ -z "$(git -C "$REPO" status --short)" ] || { echo "the app's working tree is not clean: stop"; exit 1; }

# ---- 2. build, migrate, start: a mail catcher so sign-in links and notifications stay local ----
stop_server
if [ "${SKIP_BUILD:-0}" != 1 ]; then APP_BUILD > "$HERE/build.log" 2>&1 || { echo "build failed: see build.log"; exit 1; }; fi
APP_MIGRATE > "$HERE/migrate.log" 2>&1 || { echo "migrate failed: see migrate.log"; exit 1; }
docker inspect "$MAILCATCHER" >/dev/null 2>&1 || docker run -d --rm --name "$MAILCATCHER" \
  -p 127.0.0.1:58025:8025 -p 127.0.0.1:51025:1025 axllent/mailpit >/dev/null
APP_START
CODE=000
for i in $(seq 1 60); do CODE=$(curl -s -o /dev/null -w '%{http_code}' "$HEALTH" || true); [ "$CODE" = 200 ] && break; sleep 1; done
[ "$CODE" = 200 ] || { echo "the app did not answer 200 (got $CODE): see server.log"; exit 1; }

# ---- 3. fresh sessions (they expire), then record each guide ----
node login.js
mkdir -p "$DEST"
run() { # $1 = A|B, $2 = guide name for the files
  CARDS=""; [ -f "cards-$1.json" ] && CARDS="--cards-spec cards-$1.json --cards .make/cards-$1"   # motion cards are optional
  # shellcheck disable=SC2086
  node make.js --scenario "record-$1.js" --guide "guide-$1.json" --voice "$VOICE" --size 1920x1080 \
    $CARDS --out "out/$1-final" --guide-out "out/$1-final-guide" --force
  cp "out/$1-final.mp4" "$DEST/${CLIENT}_${PRODUCT}_$2_${LANG_A}.mp4"
  cp "out/$1-final-guide_${LANG_A}.html" "$DEST/${CLIENT}_${PRODUCT}_$2_${LANG_A}.html"
  [ "$LANG_REVIEW" = "$LANG_A" ] || cp "out/$1-final-guide_${LANG_REVIEW}.html" "$DEST/${CLIENT}_${PRODUCT}_$2_${LANG_REVIEW}.html"
}
# A then B, never in parallel: they share this folder's work files (segments.json, cut/, caps/ ...).
case "${ONLY:-AB}" in *A*) run A "<GuideA>" ;; esac
case "${ONLY:-AB}" in *B*) run B "<GuideB>" ;; esac

# ---- 4. checks before anything goes out ----
if grep -l '<!--' "$DEST"/*.html; then echo "an HTML comment is in a deliverable: stop"; exit 1; fi
[ -z "$(git -C "$REPO" status --short)" ] || echo "WARNING: the app's working tree changed during the run"
ls -la "$DEST"
echo "done ($VOICE)"
