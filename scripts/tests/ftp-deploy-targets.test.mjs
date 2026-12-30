import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const require = createRequire(import.meta.url);
const yaml = require(path.join(root, "node_modules/js-yaml"));
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");
const source = read(".github/workflows/deploy-ftp.yml");
const workflow = yaml.load(source);
const inputs = workflow.on.workflow_dispatch.inputs;
const main = workflow.jobs.deploy;
const ai = workflow.jobs["deploy-aoe-ai"];
const gh = (s) => "$" + "{{ " + s + " }}";
const step = (job, name) => {
  const found = job.steps.find((s) => s.name === name);
  assert.ok(found, "missing step: " + name);
  return found;
};

function evaluate(value, input = {}) {
  const match = String(value).match(/^\$\{\{\s*([\s\S]*?)\s*\}\}$/);
  assert.ok(match, "not an expression: " + value);
  return vm.runInNewContext(match[1], { inputs: input }, { timeout: 1000 });
}

test("FTP deploy target defaults to aoe-name and offers only the two sites", () => {
  assert.equal(inputs.target.type, "choice");
  assert.equal(inputs.target.default, "aoe-name");
  assert.deepEqual(inputs.target.options, ["aoe-name", "aoe-ai"]);
  assert.deepEqual(Object.keys(workflow.jobs), ["deploy", "deploy-aoe-ai"]);
  for (const target of [undefined, "", "aoe-name"]) {
    assert.equal(Boolean(evaluate(main.if, { target })), true);
    assert.equal(Boolean(evaluate(ai.if, { target })), false);
  }
  assert.equal(evaluate(main.if, { target: "aoe-ai" }), false);
  assert.equal(evaluate(ai.if, { target: "aoe-ai" }), true);
  assert.equal(evaluate(main.if, { target: "unknown" }), false);
  assert.equal(evaluate(ai.if, { target: "unknown" }), false);
});

test("aoe-name keeps its secrets, build settings, and check URL", () => {
  assert.equal(main.environment, undefined);
  assert.deepEqual(step(main, "Upload by FTP (nothing is deleted)").env, {
    FTP_SERVER: gh("secrets.FTP_SERVER"),
    FTP_USERNAME: gh("secrets.FTP_USERNAME"),
    FTP_PASSWORD: gh("secrets.FTP_PASSWORD"),
    ALLOW_PLAIN_FTP: gh("inputs.allow_plain_ftp"),
  });
  assert.doesNotMatch(JSON.stringify(main), /AOE_AI_FTP/);
  assert.equal(inputs.check_url.default, "https://aoe.name");
  assert.equal(step(main, "Check the site answers 200").env.CHECK_URL, gh("inputs.check_url"));
  for (const job of [main, ai]) {
    assert.equal(job.env, undefined);
    assert.deepEqual(step(job, "Build").env, {
      NEXT_PUBLIC_SUPABASE_URL: gh("vars.NEXT_PUBLIC_SUPABASE_URL"),
      NEXT_PUBLIC_SUPABASE_ANON_KEY: gh("vars.NEXT_PUBLIC_SUPABASE_ANON_KEY"),
    });
    assert.equal(step(job, "Build").run, "bash scripts/ci/build.sh");
  }
  assert.equal(workflow.env, undefined);
});

test("aoe-ai uses its protected environment and separate secrets", () => {
  assert.equal(ai.environment, "aoe-ai");
  assert.match(source, /required reviewer Carita/);
  assert.deepEqual(step(ai, "Upload by FTP (nothing is deleted)").env, {
    FTP_SERVER: gh("secrets.AOE_AI_FTP_URL"),
    FTP_USERNAME: gh("secrets.AOE_AI_FTP_USER"),
    FTP_PASSWORD: gh("secrets.AOE_AI_FTP_PASSWORD"),
    ALLOW_PLAIN_FTP: "false",
    DEPLOY_TARGET: "aoe-ai",
  });
  assert.doesNotMatch(JSON.stringify(ai), /secrets\.FTP_/);
  const check = step(ai, "Check the site answers 200");
  assert.equal(check.if, "success()");
  for (const check_url of [undefined, "", "https://aoe.name"]) {
    assert.equal(evaluate(check.env.CHECK_URL, { check_url }), "https://aoe.ai");
  }
  assert.equal(evaluate(check.env.CHECK_URL, { check_url: "https://aoe.ai/experience" }), "https://aoe.ai/experience");
});

test("both targets retain secret scanning and existing workflow safety", () => {
  assert.deepEqual(Object.keys(workflow.on), ["workflow_dispatch"]);
  assert.deepEqual(workflow.permissions, { contents: "write" });
  assert.deepEqual(workflow.concurrency, { group: "deploy-ftp", "cancel-in-progress": false });
  const shared = (job) => job.steps.filter((s) =>
    !["Upload by FTP (nothing is deleted)", "Check the site answers 200", "Keep aoe-ai on encrypted FTPS"].includes(s.name));
  assert.deepEqual(shared(ai), shared(main));
  for (const job of [main, ai]) {
    assert.equal(job.permissions, undefined);
    assert.equal(job.concurrency, undefined);
    const names = job.steps.map((s) => s.name);
    const order = [
      "Stage the upload package (and refuse any .env file)",
      "Install gitleaks 8.30.1 (checksum checked)",
      "Scan the stage for secrets",
      "Zip and checksum (backup)",
      "Upload by FTP (nothing is deleted)",
      "Check the site answers 200",
    ].map((name) => names.indexOf(name));
    assert.ok(order.every((n, i) => n >= 0 && (i === 0 || n > order[i - 1])));
    for (const n of order.slice(0, 3)) {
      assert.equal(job.steps[n].if, undefined);
      assert.equal(job.steps[n]["continue-on-error"], undefined);
    }
    assert.equal(step(job, "Scan the stage for secrets").run, "bash scripts/ci/scan-stage.sh");
    assert.equal(job.steps.find((s) => s.uses?.startsWith("actions/checkout@")).with["persist-credentials"], false);
  }
});

test("plain FTP stays off by default and aoe-ai refuses it", () => {
  assert.equal(inputs.allow_plain_ftp.type, "boolean");
  assert.equal(inputs.allow_plain_ftp.default, false);
  const guard = ai.steps[0];
  assert.equal(guard.name, "Keep aoe-ai on encrypted FTPS");
  for (const value of ["false", "true"]) {
    const result = spawnSync("bash", ["-c", guard.run], {
      encoding: "utf8",
      env: { PATH: process.env.PATH, ALLOW_PLAIN_FTP: value },
    });
    assert.equal(result.status, value === "true" ? 1 : 0, result.stderr);
  }
});

test("workflow actions are pinned to full commit SHAs", () => {
  for (const job of Object.values(workflow.jobs)) {
    assert.ok(Array.isArray(job.steps));
    for (const s of job.steps) {
      assert.equal(typeof s, "object");
      if (s.uses) assert.match(s.uses, /^[\w.-]+\/[\w./-]+@[0-9a-f]{40}$/);
    }
  }
  const uses = [...source.matchAll(/^\s*(?:-\s+)?uses:\s*(\S+)/gm)].map((m) => m[1]);
  assert.ok(uses.length > 0);
  for (const action of uses) assert.match(action, /@[0-9a-f]{40}$/);
});

test("missing aoe-ai credentials stop the upload and name the missing secret", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aoe-ftp-missing-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const upload = step(ai, "Upload by FTP (nothing is deleted)");
  const names = {
    FTP_SERVER: "AOE_AI_FTP_URL",
    FTP_USERNAME: "AOE_AI_FTP_USER",
    FTP_PASSWORD: "AOE_AI_FTP_PASSWORD",
  };
  for (const missing of Object.keys(names)) {
    const env = { PATH: process.env.PATH, FTP_SERVER: "mock.invalid", FTP_USERNAME: "mock-user", FTP_PASSWORD: "mock-password" };
    env[missing] = "";
    const result = spawnSync("bash", ["-c", upload.run], { cwd: dir, env, encoding: "utf8" });
    assert.equal(result.status, 1);
    assert.match(result.stdout, new RegExp(names[missing]));
    assert.doesNotMatch(result.stdout + result.stderr, /mock-password/);
  }
});

test("scanner caller key is documented without a value", () => {
  const lines = read(".env.example").split("\n").filter((l) => l.startsWith("SCANNER_CALLER_KEY"));
  assert.deepEqual(lines, ["SCANNER_CALLER_KEY="]);
});

const MOCK_LFTP = [
  "#!/usr/bin/env python3",
  "import os, sys, shlex, shutil, json",
  "os.chdir(os.environ['MOCK_HOST'])",
  "empty = not os.listdir('.')",
  "for raw in sys.stdin:",
  "    line = raw.strip()",
  "    if not line or line == 'bye' or line.startswith(('user ', 'open ')):",
  "        continue",
  "    with open(os.environ['MOCK_LOG'], 'a') as log:",
  "        log.write(json.dumps(line) + '\\n')",
  "    p = shlex.split(line)",
  "    cmd = p[0]",
  "    if cmd == 'set':",
  "        continue",
  "    if os.environ.get('MOCK_FAIL_TLS') == '1' and cmd == 'cls':",
  "        sys.stderr.write('mock TLS connection failure\\n')",
  "        sys.exit(1)",
  "    if cmd == 'cls':",
  "        if empty and os.environ.get('MOCK_NO_LISTING') == '1':",
  "            continue",
  "        with open(p[-1], 'w') as f:",
  "            for name in sorted(os.listdir('.')):",
  "                link = os.path.islink(name)",
  "                if p[1] == '-1':",
  "                    f.write(name + ('/' if os.path.isdir(name) and not link else '') + '\\n')",
  "                else:",
  "                    f.write(('l' if link else '-') + 'rw-r--r-- 1 u g 1 Dec 30 00:00 ' + name + (' -> ' + os.readlink(name) if link else '') + '\\n')",
  "    elif cmd == 'mkdir':",
  "        if '-p' in p or '-f' in p:",
  "            os.makedirs(p[-1], exist_ok=True)",
  "        else:",
  "            os.mkdir(p[-1])",
  "    elif cmd == 'put':",
  "        if p[1] == '-O':",
  "            shutil.copyfile(p[3], os.path.join(p[2], os.path.basename(p[3])))",
  "        else:",
  "            assert p[2] == '-o', p",
  "            shutil.copyfile(p[1], p[3])",
  "    elif cmd == 'get':",
  "        assert p[2] == '-o', p",
  "        shutil.copyfile(p[1], p[3])",
  "    elif cmd == 'mv':",
  "        if not os.path.lexists(p[1]):",
  "            sys.stderr.write('missing source: ' + p[1] + '\\n')",
  "            sys.exit(1)",
  "        os.rename(p[1], p[2])",
  "    elif cmd == 'mirror':",
  "        src, dst = p[-2:]",
  "        shutil.copytree(src, dst, dirs_exist_ok=True)",
  "    elif cmd == 'find':",
  "        with open(p[-1], 'w') as f:",
  "            for base, dirs, files in os.walk(p[1]):",
  "                f.write(base + '/\\n')",
  "                for name in files:",
  "                    f.write(os.path.join(base, name) + '\\n')",
  "    else:",
  "        sys.stderr.write('unexpected mock command: ' + cmd + '\\n')",
  "        sys.exit(1)",
  "",
].join("\n");

function fixture(t, { host = {}, target = "aoe-ai", noListing = false, failTls = false, plain = false, packageModules = true } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aoe-ftp-deploy-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const hostDir = path.join(dir, "host");
  const stage = path.join(dir, "stage");
  const bin = path.join(dir, "bin");
  for (const d of [hostDir, stage, bin]) fs.mkdirSync(d);
  const put = (base, name, content) => {
    fs.mkdirSync(path.dirname(path.join(base, name)), { recursive: true });
    fs.writeFileSync(path.join(base, name), content);
  };
  const app = {
    "package.json": "new package",
    "content/policies/a.txt": "new content",
    "public/index.html": "new public",
    "server.js": "new server",
    ".next/BUILD_ID": "new build",
  };
  for (const [name, content] of Object.entries(app)) put(stage, name, content);
  if (packageModules) put(stage, "node_modules/example/index.js", "new module");
  for (const [name, content] of Object.entries(host)) {
    if (content === null) fs.symlinkSync(path.join(dir, "linked-modules"), path.join(hostDir, name));
    else put(hostDir, name, content);
  }
  put(dir, "linked-modules/keep", "linked");

  const city = Buffer.from("mock city database");
  fs.writeFileSync(path.join(dir, "city.gz"), gzipSync(city));
  const deploy = read("scripts/ci/ftp-deploy.sh");
  assert.match(deploy, /^CITY_DB_SHA256="[0-9a-f]{64}"$/m);
  const scriptPath = path.join(dir, "ftp-deploy.sh");
  fs.writeFileSync(scriptPath, deploy.replace(/^CITY_DB_SHA256=.*$/m,
    'CITY_DB_SHA256="' + createHash("sha256").update(city).digest("hex") + '"'));
  // Local filesystem mock only; neither mock connects to a host.
  fs.writeFileSync(path.join(bin, "lftp"), MOCK_LFTP, { mode: 0o755 });
  fs.writeFileSync(path.join(bin, "curl"), [
    "#!/usr/bin/env bash",
    "set -eu",
    'while [ "$#" -gt 0 ]; do',
    '  if [ "$1" = "-o" ]; then cp "$MOCK_DIR/city.gz" "$2"; exit 0; fi',
    "  shift",
    "done",
    "exit 1",
    "",
  ].join("\n"), { mode: 0o755 });
  const log = path.join(dir, "commands.log");
  fs.writeFileSync(log, "");
  const env = {
    PATH: bin + path.delimiter + process.env.PATH,
    HOME: dir,
    RUNNER_TEMP: dir,
    STAGE: stage,
    FTP_SERVER: "mock.invalid",
    FTP_USERNAME: "mock-user",
    FTP_PASSWORD: "mock-password",
    ALLOW_PLAIN_FTP: String(plain),
    MOCK_HOST: hostDir,
    MOCK_DIR: dir,
    MOCK_LOG: log,
    MOCK_NO_LISTING: noListing ? "1" : "0",
    MOCK_FAIL_TLS: failTls ? "1" : "0",
  };
  if (target) env.DEPLOY_TARGET = target;
  const result = spawnSync("bash", [scriptPath], { cwd: dir, env, encoding: "utf8", timeout: 20000 });
  const commands = fs.readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map(JSON.parse);
  return {
    dir, hostDir, result, commands, app,
    content: (name) => fs.readFileSync(path.join(hostDir, name), "utf8"),
    entries: () => fs.readdirSync(hostDir),
  };
}

function succeeded(f) {
  assert.equal(f.result.status, 0, f.result.stdout + "\n" + f.result.stderr);
  for (const [name, content] of Object.entries(f.app)) assert.equal(f.content(name), content);
  assert.ok(fs.existsSync(path.join(f.hostDir, "tmp", "restart.txt")));
  assert.equal(f.content("dbip-city-lite.mmdb"), "mock city database");
  assert.doesNotMatch(f.result.stdout + f.result.stderr, /mock-password/);
}

for (const noListing of [false, true]) {
  test("aoe-ai first deploy succeeds in an empty folder" + (noListing ? " without listing files" : ""), (t) => {
    const f = fixture(t, { noListing });
    succeeded(f);
    assert.equal(f.content("node_modules/example/index.js"), "new module");
    assert.equal(f.entries().some((n) => n.startsWith("_old")), false);
    assert.equal(f.commands.some((c) => /_old-/.test(c)), false);
    assert.ok(f.commands.includes("set ftp:ssl-force yes"));
    assert.equal(f.commands.includes("set ftp:ssl-allow no"), false);
  });
}

test("aoe-ai first deploy preserves host-owned configuration and other files", (t) => {
  const host = { ".env": "host env", ".env.local": "local env", ".htaccess": "host rules", "country.mmdb": "host data" };
  const f = fixture(t, { host });
  succeeded(f);
  for (const [name, content] of Object.entries(host)) assert.equal(f.content(name), content);
  assert.equal(f.entries().some((n) => n.startsWith("_old")), false);
  assert.equal(f.commands.some((c) => /^(mv|put).*(\.env|\.htaccess|country\.mmdb)/.test(c)), false);
});

test("aoe-ai handles a cPanel node_modules symlink on the first deploy", (t) => {
  const f = fixture(t, { host: { node_modules: null } });
  succeeded(f);
  assert.equal(fs.lstatSync(path.join(f.hostDir, "node_modules")).isSymbolicLink(), true);
  assert.equal(fs.readFileSync(path.join(f.dir, "linked-modules", "keep"), "utf8"), "linked");
  assert.match(f.result.stdout, /SYMLINK/);
});

for (const target of ["aoe-name", "aoe-ai"]) {
  test(target + " later deploy saves previous files and preserves protected files", (t) => {
    const f = fixture(t, {
      target,
      host: {
        "server.js": "old server",
        "package.json": "old package",
        ".env": "host env",
        ".htaccess": "host rules",
        "_old-20200101-000000/server.js": "older server",
      },
    });
    succeeded(f);
    const old = f.entries().find((n) => n.startsWith("_old-") && n !== "_old-20200101-000000");
    assert.ok(old);
    assert.equal(f.content(old + "/server.js"), "old server");
    assert.equal(f.content(old + "/package.json"), "old package");
    assert.equal(f.content("_old-20200101-000000/server.js"), "older server");
    assert.equal(f.content(".env"), "host env");
    assert.equal(f.content(".htaccess"), "host rules");
  });
}

test("default aoe-name caller retains its previous backup-folder behavior", (t) => {
  const f = fixture(t, { target: "", packageModules: false });
  succeeded(f);
  assert.equal(f.entries().filter((n) => n.startsWith("_old-")).length, 1);
});

test("aoe-ai never falls back to plain FTP", (t) => {
  const refused = fixture(t, { plain: true });
  assert.notEqual(refused.result.status, 0);
  assert.match(refused.result.stdout, /Plain FTP is not allowed for aoe-ai/);
  assert.deepEqual(refused.commands, []);

  const failed = fixture(t, { failTls: true });
  assert.notEqual(failed.result.status, 0);
  assert.match(failed.result.stdout, /Could not connect/);
  assert.ok(failed.commands.includes("set ftp:ssl-force yes"));
  assert.equal(failed.commands.includes("set ftp:ssl-allow no"), false);
  assert.deepEqual(failed.entries(), []);
});
