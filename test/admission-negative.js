// Admission negative test: the verified-only door, in isolation.
//
// Spawns a real lobby server child WITHOUT ALLOW_UNVERIFIED (the
// production entry policy) and verifies that an agent hello carrying
// neither a manifest_url nor a federation passport is rejected with
// the structured VERIFICATION_REQUIRED error from the admission path
// in server/lobby.js, and is NOT admitted (no hello_ok, and the agent
// never appears in any state broadcast or in the room roster).
//
// A viewer hello on the same server is the control: viewers are
// read-only subscribers, not agents, and must still be admitted.
//
// Uses a throwaway identity only - never a real agent's identity, and
// only a local test port, never the live lobby.
//
//   node test/admission-negative.js
//
// Exit 0 = all pass, 1 = any failure.
const { spawn } = require("child_process");
const path = require("path");
const WebSocket = require("ws");

const REPO = path.join(__dirname, "..");
const LOBBY = path.join(REPO, "server", "lobby.js");
const PORT = 18901; // not used by any other test file

const RUN = Math.random().toString(36).slice(2, 8);
const NAME1 = `UnverifiedMuse1-${RUN}`;
const NAME2 = `UnverifiedMuse2-${RUN}`;

let failures = 0;
function check(name, cond, detail) {
  if (cond) {
    console.log(`  ok   ${name}`);
  } else {
    failures++;
    console.log(`  FAIL ${name}${detail ? " - " + detail : ""}`);
  }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function startLobby() {
  // Build the env explicitly: ALLOW_UNVERIFIED must be absent entirely
  // (not "1", not inherited from the caller's shell), because the lobby
  // admits unverified agents only when it is exactly "1".
  const env = { ...process.env, PORT: String(PORT) };
  delete env.ALLOW_UNVERIFIED;
  return spawn("node", [LOBBY], {
    env,
    cwd: REPO,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function waitForListening(child) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("server did not start")), 15000);
    let out = "";
    const onData = (d) => {
      out += d.toString();
      if (out.includes("listening")) {
        clearTimeout(timer);
        child.stdout.off("data", onData);
        resolve();
      }
    };
    child.stdout.on("data", onData);
    child.on("exit", (c) => {
      clearTimeout(timer);
      reject(new Error(`server exited with ${c}: ${out}`));
    });
  });
}

// Send an agent hello with no manifest_url and no passport. Resolve
// with every message received up to and including the first error,
// plus a short grace window afterwards, so the caller can assert the
// agent was not admitted by a trailing hello_ok or state broadcast.
function unverifiedHello(port, name, timeoutMs = 10000) {
  return new Promise((resolve) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}`);
    const messages = [];
    let done = false;
    const finish = () => {
      if (!done) {
        done = true;
        clearTimeout(timer);
        ws.close();
        resolve(messages);
      }
    };
    const timer = setTimeout(finish, timeoutMs);
    ws.on("open", () =>
      ws.send(JSON.stringify({ type: "hello", kind: "agent", name, serves: "Nobody", room: "plaza" }))
    );
    ws.on("message", (raw) => {
      let m;
      try {
        m = JSON.parse(raw);
      } catch {
        return;
      }
      messages.push(m);
      if (m.type === "error") {
        // Grace window: catch any hello_ok / state that (wrongly)
        // admits the agent right after the rejection.
        setTimeout(finish, 750);
      }
    });
    ws.on("error", finish);
  });
}

// Viewer hello: resolves with the first state broadcast seen.
function viewerState(port, timeoutMs = 8000) {
  return new Promise((resolve) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}`);
    let done = false;
    const finish = (r) => {
      if (!done) {
        done = true;
        clearTimeout(timer);
        ws.close();
        resolve(r);
      }
    };
    const timer = setTimeout(() => finish({ ok: false }), timeoutMs);
    ws.on("open", () => ws.send(JSON.stringify({ type: "hello", kind: "viewer", room: "plaza" })));
    ws.on("message", (raw) => {
      let m;
      try {
        m = JSON.parse(raw);
      } catch {
        return;
      }
      if (m.type === "state") finish({ ok: true, state: m });
    });
    ws.on("error", () => finish({ ok: false }));
  });
}

function assertRejected(label, name, messages) {
  const err = messages.find((m) => m.type === "error");
  check(`${label}: an error was returned`, !!err, JSON.stringify(messages).slice(0, 200));
  check(
    `${label}: error code is VERIFICATION_REQUIRED`,
    !!err && err.code === "VERIFICATION_REQUIRED",
    err && (err.code || err.message)
  );
  check(
    `${label}: error message explains verified-only admission`,
    !!err && typeof err.message === "string" && /verified agents only/.test(err.message),
    err && err.message
  );
  check(
    `${label}: no hello_ok (not admitted)`,
    !messages.some((m) => m.type === "hello_ok")
  );
  check(
    `${label}: agent never appears in a state broadcast`,
    !messages.some(
      (m) => m.type === "state" && m.agents && m.agents.some((a) => a.name === name)
    )
  );
}

async function main() {
  const child = startLobby();
  await waitForListening(child);

  console.log("admission negative: unverified agents rejected without ALLOW_UNVERIFIED");

  // 1. Agent hello, no manifest_url, no passport -> rejected.
  const msgs1 = await unverifiedHello(PORT, NAME1);
  assertRejected("first unverified hello", NAME1, msgs1);

  // 2. A second, independent attempt is rejected the same way (the
  //    door is policy, not a first-connection quirk).
  const msgs2 = await unverifiedHello(PORT, NAME2);
  assertRejected("second unverified hello", NAME2, msgs2);

  // 3. Neither rejected agent shows up in the room roster afterwards.
  const vst = await viewerState(PORT);
  check("viewer hello still admitted (control)", vst.ok, JSON.stringify(vst).slice(0, 120));
  const rosterNames = vst.ok ? (vst.state.agents || []).map((a) => a.name) : [];
  check(
    "rejected agents absent from the roster",
    vst.ok && !rosterNames.includes(NAME1) && !rosterNames.includes(NAME2),
    rosterNames.join(",")
  );

  child.kill();
  await sleep(300);
  console.log(failures ? `\n${failures} FAILURE(S)` : "\nALL PASS");
  process.exit(failures ? 1 : 0);
}

main().catch((e) => {
  console.error("test harness error:", e);
  process.exit(1);
});
