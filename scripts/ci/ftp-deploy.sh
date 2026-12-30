#!/usr/bin/env bash
# Manual FTP deploy of the staged upload package (see .github/workflows/deploy-ftp.yml).
#
# Safety rules, on purpose:
#  - NOTHING on the host is ever deleted. No "mirror --delete", no rm. Old copies are
#    renamed into _old-<time> and left for a person to remove.
#  - Only these top-level items are touched: node_modules, package.json, server.js,
#    .next, public, content, dbip-city-lite.mmdb, tmp/restart.txt, plus the new _staging-<time> and
#    _old-<time> folders. Never .env*, .htaccess, or anything else the host owns.
#  - No "set -x" and the password is never printed (it is fed to lftp on stdin only).
#
# Needs: lftp, and env FTP_SERVER FTP_USERNAME FTP_PASSWORD STAGE (+ optional ALLOW_PLAIN_FTP=true).
set -euo pipefail

: "${FTP_SERVER:?}" "${FTP_USERNAME:?}" "${FTP_PASSWORD:?}" "${STAGE:?}"
WORK="${RUNNER_TEMP:-/tmp}/ftp-deploy"
rm -rf "$WORK"; mkdir -p "$WORK"
TS="$(date -u +%Y%m%d-%H%M%S)"
HOST="${FTP_SERVER#*://}"; HOST="${HOST%%/*}"
ERR="$WORK/err.txt"; LONG="$WORK/list-long.txt"; NAMES="$WORK/list-names.txt"

q() { local s="$1"; s="${s//\\/\\\\}"; s="${s//\"/\\\"}"; printf '"%s"' "$s"; }   # lftp double-quote

COMMON='set net:max-retries 4
set net:timeout 30
set net:reconnect-interval-base 5
set net:reconnect-interval-multiplier 2
set net:reconnect-interval-max 60
set ftp:passive-mode yes
set cmd:fail-exit yes
set mirror:overwrite yes
set xfer:use-temp-file yes'
tls_opts() {
  case "$1" in
    verify)   printf '%s\n' 'set ftp:ssl-allow yes' 'set ftp:ssl-force yes' 'set ftp:ssl-protect-data yes' 'set ftp:ssl-protect-list yes' 'set ssl:verify-certificate yes' 'set ssl:check-hostname yes' ;;
    noverify) printf '%s\n' 'set ftp:ssl-allow yes' 'set ftp:ssl-force yes' 'set ftp:ssl-protect-data yes' 'set ftp:ssl-protect-list yes' 'set ssl:verify-certificate no' ;;
    plain)    printf '%s\n' 'set ftp:ssl-allow no' ;;
  esac
}
# run_lftp MODE  (commands on stdin). Credentials go to lftp on stdin, never on a command line.
run_lftp() {
  { printf '%s\n' "$COMMON"; tls_opts "$1"
    printf 'open %s\n' "$(q "$HOST")"
    printf 'user %s %s\n' "$(q "$FTP_USERNAME")" "$(q "$FTP_PASSWORD")"
    cat; echo bye; } | lftp 2>"$ERR"
}
fail() { echo "::error::$*"; exit 1; }
show_err() { tail -n 3 "$ERR" 2>/dev/null | sed 's/^/  lftp: /' || true; }

# aoe-ai must always use encrypted FTPS.
case "${DEPLOY_TARGET:-aoe-name}" in
  aoe-name) ;;
  aoe-ai)
    [ "${ALLOW_PLAIN_FTP:-false}" != true ] || fail "Plain FTP is not allowed for aoe-ai."
    ;;
  *) fail "Unknown deploy target." ;;
esac

# 1) Connect: explicit FTPS with a checked certificate first, then FTPS with an
#    unchecked certificate (still encrypted), plain FTP only if the run was told to.
MODE=""
for m in verify noverify plain; do
  if [ "$m" = plain ] && [ "${ALLOW_PLAIN_FTP:-false}" != true ]; then continue; fi
  if run_lftp "$m" <<EOF
cls -l -a > $(q "$LONG")
cls -1 -a > $(q "$NAMES")
EOF
  then MODE="$m"; break; fi
  echo "Connection mode '$m' failed."; show_err
  if grep -qiE '(^|[^0-9])530([^0-9]|$)|login (incorrect|failed)|access denied|authentication failed' "$ERR"; then
    fail "The host rejected the FTP login. Stopped after one try so the account is not locked. Check the three secrets."
  fi
done
[ -n "$MODE" ] || fail "Could not connect. If the host only allows plain FTP, run again with 'allow_plain_ftp' ticked (the password is then sent unencrypted)."
echo "Connection mode used: $MODE"
# An empty first-deploy folder may produce no listing files.
if [ "${DEPLOY_TARGET:-aoe-name}" = aoe-ai ]; then
  touch "$LONG" "$NAMES"
fi
case "$MODE" in
  noverify) echo "::warning::FTPS is used but the server certificate did not match the name in FTP_SERVER, so it was NOT verified. Traffic is encrypted, but the server's identity is unchecked. Fix: set FTP_SERVER to the host name on the certificate." ;;
  plain)    echo "::warning::PLAIN FTP was used. The password and files crossed the internet unencrypted." ;;
esac
RUN() { run_lftp "$MODE"; }

has() { local n="${1//./\\.}"; grep -Eq "^(\./)?$n/?[@*]?$" "$NAMES"; }

# 1b) DB-IP City Lite. The city database is too large for git, so the runner
# downloads it from DB-IP and uploads it beside server.js in aoe-hub-app.
# It is never placed in public/. An existing copy of the same size is left alone.
CITY_DB_NAME="dbip-city-lite.mmdb"
CITY_DB_URL="https://download.db-ip.com/free/dbip-city-lite-2026-12.mmdb.gz"
CITY_DB_SHA256="dc396b232a99182db699de768ac8348556b8c6a4c7c5b2bd50620c521560a9dd"
CITY_LOCAL="$WORK/$CITY_DB_NAME"
echo "Downloading DB-IP City Lite..."
curl -fsSL --retry 3 -m 180 -o "$WORK/$CITY_DB_NAME.gz" "$CITY_DB_URL" || fail "Could not download the DB-IP City Lite file."
gzip -dc "$WORK/$CITY_DB_NAME.gz" > "$CITY_LOCAL" || fail "Could not decompress the DB-IP City Lite file."
echo "$CITY_DB_SHA256  $CITY_LOCAL" | sha256sum -c - || fail "The DB-IP City Lite file did not match the expected checksum."
CITY_SIZE="$(wc -c < "$CITY_LOCAL" | tr -d ' ')"
city_on_host_matches() {
  rm -f "$WORK/city-check.mmdb"
  RUN <<EOF || return 1
get $(q "$CITY_DB_NAME") -o $(q "$WORK/city-check.mmdb")
EOF
  [ -f "$WORK/city-check.mmdb" ] || return 1
  echo "$CITY_DB_SHA256  $WORK/city-check.mmdb" | sha256sum -c - >/dev/null 2>&1
}
if has "$CITY_DB_NAME" && city_on_host_matches; then
  echo "City database already on the host and matches; leaving it."
else
  echo "Uploading $CITY_DB_NAME beside server.js..."
  RUN <<EOF || { show_err; fail "Could not upload $CITY_DB_NAME."; }
set xfer:use-temp-file yes
put $(q "$CITY_LOCAL") -o $(q "$CITY_DB_NAME")
EOF
  city_on_host_matches || { show_err; fail "The city database on the host does not match the downloaded file."; }
  echo "City database uploaded beside server.js and checked ($CITY_SIZE bytes)."
fi

# 2) node_modules: a real folder (or missing) gets changed files only; a symlink is skipped.
NM_LINK=false
if grep -Eq '^l.* node_modules( ->.*)?$' "$LONG"; then NM_LINK=true; fi
STAGE_NM="$STAGE/node_modules"
# node_modules always leaves the stage here, so it is never sent to _staging.
if [ -d "$STAGE_NM" ]; then mkdir -p "$WORK/nm"; mv "$STAGE_NM" "$WORK/nm/node_modules"; fi
if [ "$NM_LINK" = true ]; then
  echo "::warning::node_modules on the host is a SYMLINK (CloudLinux Node.js Selector). It was NOT uploaded. The packages must go into the Node environment another way: cPanel > Setup Node.js App > Run NPM Install. The app keeps running with the packages that are already there, but a new Next.js or package version will not be used until then."
elif [ -d "$WORK/nm/node_modules" ]; then
  echo "Uploading node_modules (changed or new files only, compared by size; nothing deleted)..."
  RUN <<EOF
mirror -R --ignore-time --no-perms --parallel=3 $(q "$WORK/nm/node_modules") node_modules
EOF
else
  echo "No node_modules in the package; nothing to upload there."
fi

# 3) Upload everything else into a NEW _staging-<time> folder. Nothing live changes yet.
LOCAL_FILES="$(find "$STAGE" -type f | wc -l)"
echo "Uploading $LOCAL_FILES files to _staging-$TS ..."
RUN <<EOF
mkdir -p $(q "_staging-$TS")
mirror -R --no-perms --parallel=4 -x '(^|/)\.env' -x '^\.htaccess$' -x '^tmp/' $(q "$STAGE") $(q "_staging-$TS")
find $(q "_staging-$TS") > $(q "$WORK/remote-find.txt")
EOF
REMOTE_FILES="$(grep -vc '/$' "$WORK/remote-find.txt" || true)"
echo "Files in _staging-$TS: $REMOTE_FILES of $LOCAL_FILES."
[ "$REMOTE_FILES" = "$LOCAL_FILES" ] || fail "The upload is incomplete ($REMOTE_FILES of $LOCAL_FILES files). Nothing live was changed. You can run it again; the unfinished _staging-$TS folder can be deleted by hand."

# 4) Swap the small top-level items. The old ones are RENAMED into _old-<time>, not deleted.
echo "Swapping in the new version (old copies go to _old-$TS)..."
KEEP_OLD=true
if [ "${DEPLOY_TARGET:-aoe-name}" = aoe-ai ]; then
  # First aoe-ai deploy: an empty folder has no previous app to move.
  KEEP_OLD=false
  for item in package.json content public server.js .next; do
    if has "$item"; then KEEP_OLD=true; fi
  done
fi
if [ "$KEEP_OLD" = true ]; then
RUN <<EOF
mkdir -p $(q "_old-$TS")
EOF
fi
for item in package.json content public server.js .next; do
  moved_old=false
  if has "$item"; then
    RUN <<EOF
mv $(q "$item") $(q "_old-$TS/$item")
EOF
    moved_old=true
  fi
  if ! RUN <<EOF
mv $(q "_staging-$TS/$item") $(q "$item")
EOF
  then
    show_err
    if [ "$moved_old" = true ]; then
      RUN <<EOF || true
mv $(q "_old-$TS/$item") $(q "$item")
EOF
    fi
    fail "Could not move the new '$item' into place. The old one was put back. Check the site, then see _old-$TS and _staging-$TS."
  fi
  echo "  swapped: $item"
done

# 5) Restart: change the modification time of tmp/restart.txt (Passenger watches it).
date -u +%Y-%m-%dT%H:%M:%SZ > "$WORK/restart.txt"
#    A restart problem is only a warning: the new files are already in place, and
#    the next step still checks that the site answers 200.
#    "mkdir -f" stays quiet when tmp already exists; fail-exit is off for this step.
if RUN <<EOF
set cmd:fail-exit no
mkdir -f -p tmp
set cmd:fail-exit yes
set xfer:use-temp-file no
put -O tmp $(q "$WORK/restart.txt")
EOF
then
  echo "restart.txt updated. If the site does not change within a minute, click Restart in cPanel > Setup Node.js App."
else
  show_err
  echo "::warning::Could not update tmp/restart.txt, so the app may still run the old version. Click Restart in cPanel > Setup Node.js App. (The files were deployed.)"
fi
if [ "$KEEP_OLD" = true ]; then
  echo "Old copies are in _old-$TS and the empty _staging-$TS folder: delete them by hand when happy (the deploy never deletes)."
else
  echo "No previous app files were moved. The empty _staging-$TS folder can be deleted by hand when happy (the deploy never deletes)."
fi
