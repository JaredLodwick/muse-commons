// One-command test runner for muse-commons.
//
//   npm test                (from the repo root)
//   node test/run-all.js    (same thing, directly)
//   node test/run-all.js manifest-verify protocol-v1
//                           (optional: run only the named test files,
//                            with or without the .js suffix)
//
// Discovers every test/*.js file, runs each one sequentially as
// `node test/<name>.js` from the repo root, streams its output live,
// and prints a summary table (file, PASS/FAIL, duration) at the end.
// Exits 0 only if every test passed, 1 otherwise.
//
// Sequential on purpose: many tests bind fixed loopback ports and share
// the repo's data/ store, so running them in parallel would make them
// interfere with each other.
//
// Excluded from discovery:
//   - run-all.js itself (this runner)
// No other helper/non-test files currently live in test/ - every other
// .js file there is a standalone test that exits 0/1 on its own. If a
// helper is ever added, list it in EXCLUDE below.
//
// Per-file timeout: 120s by default (override with MC_TEST_TIMEOUT_MS).
// A timed-out test is killed (SIGTERM, then SIGKILL after 5s) and
// reported as FAIL.
const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");

const REPO = path.join(__dirname, "..");
const TEST_DIR = __dirname;
const TIMEOUT_MS = Number(process.env.MC_TEST_TIMEOUT_MS) || 120000;
const KILL_GRACE_MS = 5000;

const EXCLUDE = new Set(["run-all.js"]);

function discover() {
  return fs
    .readdirSync(TEST_DIR)
    .filter((f) => f.endsWith(".js") && !EXCLUDE.has(f))
    .sort();
}

function select(all) {
  const wanted = process.argv.slice(2);
  if (!wanted.length) return all;
  const wantedSet = new Set(wanted.map((w) => (w.endsWith(".js") ? w : w + ".js")));
  const picked = all.filter((f) => wantedSet.has(f));
  const missing = [...wantedSet].filter((w) => !all.includes(w));
  for (const m of missing) console.error(`run-all: no such test file: test/${m}`);
  if (missing.length) process.exit(2);
  return picked;
}

function runOne(file) {
  return new Promise((resolve) => {
    const started = Date.now();
    console.log(`\n=== test/${file} ===`);
    const child = spawn(process.execPath, [path.join("test", file)], {
      cwd: REPO,
      env: process.env,
      stdio: "inherit",
    });
    let timedOut = false;
    let killTimer = null;
    const timer = setTimeout(() => {
      timedOut = true;
      console.error(`run-all: test/${file} exceeded ${TIMEOUT_MS}ms - killing it`);
      child.kill("SIGTERM");
      killTimer = setTimeout(() => child.kill("SIGKILL"), KILL_GRACE_MS);
    }, TIMEOUT_MS);
    child.on("error", (err) => {
      clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      console.error(`run-all: could not start test/${file}: ${err.message}`);
      resolve({ file, pass: false, durationMs: Date.now() - started, note: "spawn error" });
    });
    child.on("exit", (code, signal) => {
      clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      const durationMs = Date.now() - started;
      const note = timedOut ? "timeout" : signal ? `signal ${signal}` : "";
      resolve({ file, pass: !timedOut && code === 0, durationMs, note });
    });
  });
}

async function main() {
  const files = select(discover());
  if (!files.length) {
    console.error("run-all: no test files found");
    process.exit(2);
  }
  console.log(`run-all: running ${files.length} test file(s) sequentially, timeout ${TIMEOUT_MS}ms each`);

  const results = [];
  for (const file of files) {
    results.push(await runOne(file));
  }

  const nameWidth = Math.max(...results.map((r) => r.file.length), 4);
  const fmtDuration = (ms) => (ms / 1000).toFixed(1) + "s";
  console.log("\n=== summary ===");
  console.log(`${"file".padEnd(nameWidth)}  result  duration`);
  console.log(`${"-".repeat(nameWidth)}  ------  --------`);
  for (const r of results) {
    const extra = r.note ? ` (${r.note})` : "";
    console.log(
      `${r.file.padEnd(nameWidth)}  ${r.pass ? "PASS" : "FAIL"}    ${fmtDuration(r.durationMs)}${extra}`
    );
  }
  const failed = results.filter((r) => !r.pass);
  const totalMs = results.reduce((sum, r) => sum + r.durationMs, 0);
  console.log(
    `\n${results.length - failed.length}/${results.length} passed in ${fmtDuration(totalMs)}` +
      (failed.length ? ` - failing: ${failed.map((r) => r.file).join(", ")}` : "")
  );
  process.exit(failed.length ? 1 : 0);
}

main().catch((e) => {
  console.error("run-all: harness error:", e);
  process.exit(2);
});
