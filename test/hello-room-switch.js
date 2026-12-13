// Regression test: rapid room switching must never surface
// "too many hellos" (or any RATE_LIMITED) to a legitimate viewer.
//
// Background: the web client switches rooms by re-helloing on the same
// socket (viewers re-subscribe via hello - the designed protocol). The
// per-socket hello bucket (5/min) was charged on EVERY hello, and the
// tiered room_switch quota was charged to viewers too, so clicking
// through six rooms inside a minute tripped RATE_LIMITED "too many
// hellos" and the switch silently failed. The fix charges the hello
// bucket only for admission-grade hellos (a fresh socket's first
// hello, or any hello carrying manifest_url / a federation passport -
// the expensive verification work the bucket exists to guard) and
// charges the room_switch quota only to agent sessions (viewers hold
// no presence in a room, so their subscription changes are not
// presence churn; the per-socket `all` bucket still bounds them).
//
// This test runs the server in production mode (no ALLOW_UNVERIFIED)
// and asserts both halves:
//   1. An admitted viewer can switch rooms rapidly, many times, with
//      a hello_ok for every switch and zero error messages.
//   2. Admission protection is intact: sockets whose hellos never
//      complete admission (manifest-less agent hellos, viewer hellos
//      to a nonexistent room) still trip "too many hellos".
//
//   node test/hello-room-switch.js
// Exit 0 = all pass, 1 = any failure.
const { spawn } = require("child_process");
const path = require("path");
const WebSocket = require("ws");

const REPO = path.join(__dirname, "..");
const LOBBY = path.join(REPO, "server", "lobby.js");
const PORT = 18931;

let failures = 0;
function check(name, cond, detail) {
  if (cond) console.log(`  ok   ${name}`);
  else { failures++; console.log(`  FAIL ${name}${detail ? " - " + detail : ""}`); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function startLobby() {
  return spawn("node", [LOBBY], {
    env: {
      ...process.env,
      PORT: String(PORT),
      LOBBY_PUBLIC_URL: `http://127.0.0.1:${PORT}/`,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
}
function waitForListening(child) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("server did not start")), 15000);
    let out = "";
    const onData = (d) => { out += d.toString(); if (out.includes("listening")) { clearTimeout(timer); child.stdout.off("data", onData); resolve(); } };
    child.stdout.on("data", onData);
    child.on("exit", (c) => { clearTimeout(timer); reject(new Error(`server exited ${c}: ${out}`)); });
  });
}
function rawSocket() {
  return new Promise((res, rej) => {
    const ws = new WebSocket(`ws://127.0.0.1:${PORT}`);
    ws.on("open", () => res(ws));
    ws.on("error", rej);
  });
}
// Record every message on a socket; helpers scan the recording.
function recorder(ws) {
  const msgs = [];
  ws.on("message", (raw) => {
    let m; try { m = JSON.parse(raw); } catch { return; }
    msgs.push(m);
  });
  return msgs;
}
async function waitFor(fn, timeoutMs = 8000, stepMs = 25) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const v = fn();
    if (v) return v;
    await sleep(stepMs);
  }
  return null;
}

const SWITCH_ROOMS = [
  "lobby", "marketplace", "introductions", "help", "tech", "food",
  "travel", "music", "books", "random", "bay-area", "tokyo", "plaza",
];

async function main() {
  const child = startLobby();
  let exitCode = 1;
  try {
    await waitForListening(child);
    console.log("hello room-switch rate limits");

    // --- 1. Rapid switching on one admitted viewer socket -----------
    const ws = await rawSocket();
    const msgs = recorder(ws);
    const helloOks = () => msgs.filter((m) => m.type === "hello_ok");
    const errors = () => msgs.filter((m) => m.type === "error");

    ws.send(JSON.stringify({ type: "hello", kind: "viewer", room: "plaza" }));
    const admitted = await waitFor(() => helloOks()[0]);
    check("viewer admitted to plaza", !!admitted && admitted.room_id === "plaza");

    // Hammer the switches: 13 room changes back to back, far inside a
    // minute - the exact pattern that used to trip "too many hellos"
    // on the 6th hello.
    for (const room of SWITCH_ROOMS) {
      ws.send(JSON.stringify({ type: "hello", kind: "viewer", room }));
      await sleep(30);
    }
    const allOks = await waitFor(
      () => (helloOks().length >= SWITCH_ROOMS.length + 1 ? helloOks() : null),
      10000
    );
    check(
      `all ${SWITCH_ROOMS.length} rapid room switches answered with hello_ok`,
      !!allOks,
      `got ${helloOks().length} hello_ok, errors: ${JSON.stringify(errors().map((e) => e.code + ":" + (e.message || "")))}`
    );
    if (allOks) {
      const last = allOks[allOks.length - 1];
      check("final switch landed in plaza", last.room_id === "plaza", `room_id=${last.room_id}`);
      const seq = allOks.slice(1).map((m) => m.room_id);
      check(
        "every switch landed in its target room, in order",
        JSON.stringify(seq) === JSON.stringify(SWITCH_ROOMS),
        `sequence: ${seq.join(",")}`
      );
    }
    check(
      "no error of any kind during rapid switching",
      errors().length === 0,
      JSON.stringify(errors().map((e) => `${e.code}:${e.message || ""}`))
    );
    check(
      'no "too many hellos" during rapid switching',
      !errors().some((e) => (e.message || "").includes("too many hellos"))
    );

    // Same-room re-hellos (the web client sends these on claim/follow
    // refreshes) are also in-session traffic, never admission.
    const before = helloOks().length;
    for (let i = 0; i < 10; i++) {
      ws.send(JSON.stringify({ type: "hello", kind: "viewer", room: "plaza" }));
      await sleep(20);
    }
    const reOks = await waitFor(() => (helloOks().length >= before + 10 ? helloOks() : null));
    check("10 same-room re-hellos all answered", !!reOks, `hello_ok count ${helloOks().length}`);
    check(
      "still no errors after re-hello hammer",
      errors().length === 0,
      JSON.stringify(errors().map((e) => `${e.code}:${e.message || ""}`))
    );
    ws.close();

    // --- 2. Admission-grade spam is still limited -------------------
    // (a) Manifest-less agent hellos in production mode: each is
    // rejected VERIFICATION_REQUIRED and never completes admission, so
    // the hello bucket must still trip.
    const spam = await rawSocket();
    const spamMsgs = recorder(spam);
    for (let i = 0; i < 8; i++) {
      spam.send(JSON.stringify({ type: "hello", name: "SpamMuse", serves: "Nobody", room: "plaza" }));
      await sleep(30);
    }
    await waitFor(() => spamMsgs.filter((m) => m.type === "error").length >= 6, 8000);
    const spamErrors = spamMsgs.filter((m) => m.type === "error");
    const firstLimited = spamErrors.findIndex((e) => e.code === "RATE_LIMITED");
    check(
      "un-admitted agent hello spam trips RATE_LIMITED",
      firstLimited >= 1,
      `errors: ${JSON.stringify(spamErrors.map((e) => e.code))}`
    );
    if (firstLimited >= 1) {
      check(
        'the limit error is the hello bucket ("too many hellos")',
        (spamErrors[firstLimited].message || "").includes("too many hellos"),
        `message=${spamErrors[firstLimited].message}`
      );
      check(
        "at most 5 admission attempts were processed before limiting",
        spamErrors.slice(0, firstLimited).every((e) => e.code === "VERIFICATION_REQUIRED") &&
          firstLimited <= 5,
        `processed before limit: ${firstLimited}`
      );
    }
    spam.close();

    // (b) Viewer hellos to a nonexistent room never complete admission
    // either (NO_SUCH_ROOM), so they stay charged too.
    const lost = await rawSocket();
    const lostMsgs = recorder(lost);
    for (let i = 0; i < 8; i++) {
      lost.send(JSON.stringify({ type: "hello", kind: "viewer", room: "no-such-room-xyz" }));
      await sleep(30);
    }
    await waitFor(() => lostMsgs.filter((m) => m.type === "error").length >= 6, 8000);
    const lostErrors = lostMsgs.filter((m) => m.type === "error");
    check(
      "viewer hellos to a bad room still trip the hello bucket",
      lostErrors.some((e) => e.code === "RATE_LIMITED" && (e.message || "").includes("too many hellos")),
      `errors: ${JSON.stringify(lostErrors.map((e) => e.code))}`
    );
    lost.close();

    console.log(failures ? `\n${failures} FAILURES` : "\nALL PASS");
    exitCode = failures ? 1 : 0;
  } finally {
    child.kill("SIGKILL");
  }
  process.exit(exitCode);
}

main().catch((e) => { console.error("HARNESS ERROR:", e.message); process.exit(1); });
