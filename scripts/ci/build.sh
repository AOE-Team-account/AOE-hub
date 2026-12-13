#!/usr/bin/env bash
# Builds the site for the upload package. The only inputs are the three PUBLIC
# repository variables (passed in as environment variables by the workflow).
# Nothing is printed except the names of empty variables.
set -euo pipefail
for v in NEXT_PUBLIC_SUPABASE_URL NEXT_PUBLIC_SUPABASE_ANON_KEY NEXT_PUBLIC_TURNSTILE_SITE_KEY; do
  if [ -z "${!v:-}" ]; then echo "::warning::Repository variable $v is empty."; fi
done
if [ -z "${NEXT_PUBLIC_SUPABASE_URL:-}" ] || [ -z "${NEXT_PUBLIC_SUPABASE_ANON_KEY:-}" ]; then
  echo "::error::NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY must be set as repository variables."
  exit 1
fi
npm run build
