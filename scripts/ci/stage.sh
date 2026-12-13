#!/usr/bin/env bash
# Makes the upload package folder ("stage") from a finished "npm run build".
# Used by release-zip.yml and deploy-ftp.yml, so both ship exactly the same files.
set -euo pipefail
STAGE="${STAGE:-${RUNNER_TEMP:?RUNNER_TEMP or STAGE must be set}/stage}"
rm -rf "$STAGE"; mkdir -p "$STAGE"
# Same layout as the box package: standalone server, plus public/ and
# .next/static, which Next does not copy itself.
cp -a .next/standalone/. "$STAGE/"
rm -rf "$STAGE/.next/static" "$STAGE/public" "$STAGE/.next/cache"
cp -a .next/static "$STAGE/.next/static"
cp -a public "$STAGE/public"
mkdir -p "$STAGE/content"
rm -rf "$STAGE/content/policies"
cp -a content/policies "$STAGE/content/policies"
# Replace symlinks with real copies (links break when zipped or uploaded).
while IFS= read -r -d '' link; do
  target="$(readlink -f "$link")"
  rm "$link"
  cp -a "$target" "$link"
done < <(find "$STAGE" -type l -print0)
# Drop files that must not be uploaded.
find "$STAGE" \( -name '.env*' -o -name '._*' -o -name '.DS_Store' \) -prune -exec rm -rf {} +
test -f "$STAGE/server.js"
test -z "$(find "$STAGE" -type l)"
# Hard stop if any .env file is still there.
if find "$STAGE" -name '.env*' | grep -q .; then
  echo "::error::A .env file was found in the upload package."
  exit 1
fi
echo "Staged $(find "$STAGE" -type f | wc -l) files. No .env files in the stage."
