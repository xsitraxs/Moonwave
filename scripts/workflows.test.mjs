// Guards the supply-chain rules of .github/workflows/ and .github/ — a pinned action is only pinned until someone
// adds a step with `@v4`, and the rules about who may write what are easy to widen by accident. These are the parts a
// machine can check; branch protection and the environment's reviewers live in GitHub's settings and cannot be.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

const WORKFLOWS = join(import.meta.dirname, "..", ".github", "workflows");
const read = (name) => readFileSync(join(WORKFLOWS, name), "utf8").replace(/\r\n/g, "\n");
const workflowNames = readdirSync(WORKFLOWS).filter((n) => /\.ya?ml$/.test(n));

/** every `uses:` line, with the step's own `name:` (or its action) for a readable failure */
function usesLines(text) {
  return text
    .split("\n")
    .filter((l) => /^\s*(-\s+)?uses:/.test(l))
    .map((l) => l.trim().replace(/^-\s+/, ""));
}

test("every action is pinned to a full commit SHA with the version in a comment", () => {
  for (const file of workflowNames) {
    for (const line of usesLines(read(file))) {
      // local actions (./path) have nothing to pin
      if (/^uses:\s*\.\//.test(line)) continue;
      assert.match(
        line,
        /^uses:\s+[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(\/[A-Za-z0-9_.-]+)?@[0-9a-f]{40}\s+#\s+v?[0-9][0-9A-Za-z.]*\s*$/,
        `${file}: not a pinned SHA with a version comment: ${line}`,
      );
    }
  }
});

test("no tag, branch or @main anywhere in a uses line", () => {
  for (const file of workflowNames) {
    for (const line of usesLines(read(file))) {
      assert.doesNotMatch(line, /@(v\d+\b|main|master|latest)(\s|$)/, `${file}: floating ref: ${line}`);
    }
  }
});

test("the release job is the only one with write access, and it runs in the release environment", () => {
  const release = read("release.yml");
  assert.match(release, /^permissions:\n {2}contents: read$/m, "the workflow default must be read-only");
  assert.match(release, /environment: release/);
  const jobPerm = /permissions:\n((?: {6}\S+: \S+\n)+)/.exec(release)?.[1] ?? "";
  for (const want of ["contents: write", "id-token: write", "attestations: write"]) {
    assert.ok(jobPerm.includes(want), `the release job needs ${want}`);
  }
  assert.ok(!/pull_request_target/.test(release), "pull_request_target would hand the write token to a fork");
  // CI and build never get a write token
  for (const file of ["ci.yml", "build.yml"]) {
    const text = read(file);
    assert.doesNotMatch(text, /contents: write|id-token: write|attestations: write/, `${file}: write access`);
    assert.match(text, /^permissions:\n {2}contents: read$/m, `${file}: no explicit read-only default`);
  }
});

test("the release attaches what it was built from: checksums, attestation, and the metadata", () => {
  const release = read("release.yml");
  assert.match(release, /merge-multiple:\s*true/, "platform artifacts must merge before writing one combined SHA256SUMS.txt");
  assert.match(release, /dist\/latest\.yml dist\/latest-mac\.yml dist\/latest-linux\.yml/, "all three update manifests must be verified before summing");
  assert.match(release, /node scripts\/checksums\.mjs dist/, "the checksum list is never made");
  assert.match(release, /subject-path:[\s\S]*dist\/SHA256SUMS\.txt/, "the checksum list is not attested");
  assert.match(release, /files=\([^)]*dist\/SHA256SUMS\.txt[^)]*\)/, "the checksum list is not attached to the release");
  assert.match(release, /dist\/latest\*\.yml/, "the updater metadata is not attached");
});

test("CI launches the packaged app on Windows, macOS, and Linux and verifies start: page loaded", () => {
  const ci = read("ci.yml");
  for (const label of ["The app starts (Windows)", "The app starts (macOS)", "The app starts (Linux)"]) {
    assert.ok(ci.includes(label), `ci.yml is missing "${label}"`);
  }
  assert.match(ci, /Select-String -Path \$logFile -Pattern "start: page loaded"/, "Windows launch step must check main.log");
  assert.equal((ci.match(/grep -q "start: page loaded" "\$LOG_FILE"/g) ?? []).length, 2, "macOS and Linux launch steps must check main.log");
});

test("dependabot keeps both the actions and the app's packages current", () => {
  const file = readFileSync(join(WORKFLOWS, "..", "dependabot.yml"), "utf8");
  assert.match(file, /package-ecosystem: github-actions/);
  assert.match(file, /package-ecosystem: npm/);
  assert.match(file, /interval: weekly/);
});

test("code scanning is a workflow of its own, on the languages this repository is written in", () => {
  const codeql = read("codeql.yml");
  assert.match(codeql, /github\/codeql-action\/init@[0-9a-f]{40} # v/);
  assert.match(codeql, /github\/codeql-action\/analyze@[0-9a-f]{40} # v/);
  assert.match(codeql, /languages: javascript-typescript/);
  assert.match(codeql, /security-events: write/);
});

// The optional Rust addon is part of what the installers ship, so its build belongs to the jobs that test and package
// the app — with the crate itself tested, the produced .node smoke-loaded through the worker's own loader, and no
// third-party Rust action involved. In ci.yml it must come BEFORE `npm test`: native.test.ts and worker-native.test.ts
// skip themselves when no binary was built, so a build step placed after the tests would leave the shipped code path
// untested.
test("the jobs test, build and smoke-check the native lyrics-sync addon", () => {
  for (const file of ["ci.yml", "build.yml", "release.yml"]) {
    const text = read(file);
    assert.ok(text.includes("cargo test --locked --manifest-path native/moonwave-sync/Cargo.toml"), `${file}: the cargo test step is missing (or not --locked)`);
    assert.ok(text.includes("npm run build:native"), `${file}: the build:native step is missing`);
    assert.ok(text.includes("loadNativeSync"), `${file}: the loadNativeSync() smoke check is missing`);
    assert.ok(text.includes("extractWindowTiming") && text.includes("whisperMelSpectrogram"), `${file}: the smoke check must verify the addon's exports`);
  }
  // the job that runs the unit tests must build the addon first, or the native tests skip on every pull request
  const ci = read("ci.yml");
  const check = ci.slice(ci.indexOf("  check:"), ci.indexOf("  package:"));
  const build = check.indexOf("npm run build:native");
  const tests = check.indexOf("run: npm test");
  assert.ok(build !== -1, "ci.yml: the check job never builds the addon, so the native tests skip");
  assert.ok(tests !== -1 && build < tests, "ci.yml: the check job must build the addon before `npm test`");
});

test("the packaging jobs cache Cargo per OS/arch keyed by Cargo.lock, and verify the packed app carries the addon", () => {
  for (const file of ["ci.yml", "build.yml", "release.yml"]) {
    const text = read(file);
    assert.ok(text.includes("native/moonwave-sync/target"), `${file}: the cargo cache does not cover native/moonwave-sync/target`);
    assert.ok(text.includes("key: cargo-${{ runner.os }}-${{ runner.arch }}-${{ hashFiles('native/moonwave-sync/Cargo.lock') }}"), `${file}: the cargo cache key`);
    assert.ok(text.includes("cargo-${{ runner.os }}-${{ runner.arch }}-"), `${file}: the cargo restore-keys`);
    assert.ok(text.includes("app.asar.unpacked/native/moonwave-sync"), `${file}: the packaged-app addon check is missing`);
  }
});
