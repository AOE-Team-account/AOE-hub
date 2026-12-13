#!/usr/bin/env bash
# gitleaks 8.30.1, checksum checked (same as the secret-scan workflow).
set -euo pipefail
V=8.30.1
cd "${RUNNER_TEMP:?}"
curl -fsSLO "https://github.com/gitleaks/gitleaks/releases/download/v${V}/gitleaks_${V}_linux_x64.tar.gz"
curl -fsSLO "https://github.com/gitleaks/gitleaks/releases/download/v${V}/gitleaks_${V}_checksums.txt"
grep " gitleaks_${V}_linux_x64.tar.gz$" "gitleaks_${V}_checksums.txt" | sha256sum -c -
tar xzf "gitleaks_${V}_linux_x64.tar.gz" gitleaks
