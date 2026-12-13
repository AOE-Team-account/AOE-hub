#!/usr/bin/env python3
"""Fails (exit 1) on any gitleaks finding in the built package that is not one of
two harmless kinds:
  - the public Supabase anon key (a JWT whose role is "anon"), baked into the code;
  - keys Next.js makes itself for each build (preview mode and server actions).
A Supabase key with any other role (for example service_role) always fails."""
import base64, json, os, re, sys

report, stage = sys.argv[1], sys.argv[2]
findings = json.load(open(report)) if os.path.exists(report) and os.path.getsize(report) else []
NEXT_KEYS = ("previewModeSigningKey", "previewModeEncryptionKey", "encryptionKey")


def jwt_role(tok):
    try:
        p = tok.split(".")[1]
        p += "=" * (-len(p) % 4)
        return json.loads(base64.urlsafe_b64decode(p)).get("role")
    except Exception:
        return None


bad = []
for f in findings:
    path = f["File"]
    full = path if os.path.isabs(path) else os.path.join(stage, path)
    try:
        line = open(full, errors="ignore").read().split("\n")[f["StartLine"] - 1]
    except Exception:
        bad.append(f)
        continue
    rule = f["RuleID"]
    if rule in ("jwt", "supabase-jwt"):
        toks = re.findall(r"eyJ[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+", line)
        if toks and all(jwt_role(t) == "anon" for t in toks):
            continue
    elif rule == "generic-api-key" and any(k in line for k in NEXT_KEYS) \
            and "/.next/" in full.replace(os.sep, "/"):
        continue
    bad.append(f)
print(f"gitleaks findings: {len(findings)}, unexpected: {len(bad)}")
for f in bad:
    print(f"::error::Unexpected finding: rule {f['RuleID']} in {os.path.relpath(f['File'], stage)} line {f['StartLine']}")
sys.exit(1 if bad else 0)
