#!/usr/bin/env bash
# Secret scan of the upload package with the repo's .gitleaks.toml.
# A built site always has two kinds of harmless findings (see check-gitleaks-report.py);
# anything else fails the run. Findings are never printed, only where they are.
set -euo pipefail
STAGE="${STAGE:-${RUNNER_TEMP:?}/stage}"
GITLEAKS="${GITLEAKS:-${RUNNER_TEMP:?}/gitleaks}"
REPORT="${RUNNER_TEMP:-/tmp}/gitleaks-stage.json"
"$GITLEAKS" dir --redact --no-banner --config .gitleaks.toml \
  --report-format json --report-path "$REPORT" "$STAGE" || true
python3 "$(dirname "$0")/check-gitleaks-report.py" "$REPORT" "$STAGE"
rm -f "$REPORT"
