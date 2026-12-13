// Joystick steering tests: a paired viewer can steer its own muse with
// {type:"move", vx, vy}; nobody else can.
//
// The server has no general move verb for clients - positions are
// server-driven (wander/conversation). The one exception is the paired
// viewer: redeeming a pairing code links the browser to one agent
// identity (ws.linkedAgentId), and a move message from that socket
// stores a short-lived steer vector on that agent's entry, which tick()
// turns into a walk target. A name claim or an unpaired socket must
// NOT steer.
//
// Negative checks are written against the wander: a continuously
// steered muse pins itself at the room edge and stays there, while a
// wandering muse never does - so "stays pinned while a stranger sends
// the opposite vector" and "leaves the pin after release" discriminate
// steering from wandering without tight distance thresholds.
//
// Spawns a real lobby child plus a fixture manifest server (for a
// verified agent, like test/pairing.js). Throwaway identities only.
//   node test/move-steer.js
// Exit 0 = all pass, 1 = any failure.
const http = require("http");
const { spawn } = require("child_process");
const path = require("path");
const crypto = require("crypto");
const WebSocket = require("ws");

const REPO = path.join(__dirname, "..");
const LOBBY = path.join(REPO, "server", "lobby.js");
const PORT = 18911;
const FIXTURE_PORT = 18910;

const { privateKey: FIX_PRIV, publicKey: FIX_PUB } = crypto.generateKeyPairSync("ed25519");
const FIX_PUB_B64 = Buffer.from(FIX_PUB.export({ format: "jwk" }).x, "base64url").toString("base64");
const FIX_SIGNING_KEY = { alg: "ed25519", key_id: "fixture-move", pubkey: FIX_PUB_B64 };
function signChallenge(nonce) {
  return crypto.sign(null, Buffer.from("muse-commons/v1/challenge:" + nonce, "utf8"), FIX_PRIV).toString("base64");
}

let failures = 0;
function check(name, cond, detail) {
  if (cond) console.log(`  ok   ${name}`);
  else { failures++; console.log(`  FAIL ${name}${detail ? " - " + detail : ""}`); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const fixture = http.createServer((req, res) => {
  res.writeHead(200, { "Content-Type": "application/json" });
  res.end(JSON.stringify({
    muse: {
      name: "SteerMuse",
      serves: "Tester",
      lobbies: [{ url: `http://127.0.0.1:${PORT}/`, name: "muse-commons", home: true }],
    },
    signing_key: FIX_SIGNING_KEY,
  }));
});

function startLobby() {
  return spawn("node", [LOBBY], {
    env: {
      ...process.env,
      PORT: String(PORT),
      MANIFEST_ALLOW_PRIVATE: "1",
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
function sendAndWait(ws, msg, types, timeoutMs = 8000) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => { ws.off("message", h); resolve({ timeout: true }); }, timeoutMs);
    const h = (raw) => {
      let m; try { m = JSON.parse(raw); } catch { return; }
      if (types.includes(m.type)) { clearTimeout(timer); ws.off("message", h); resolve(m); }
    };
    ws.on("message", h);
    ws.send(JSON.stringify(msg));
  });
}

// Track SteerMuse's latest position from state broadcasts on a socket.
function trackPosition(ws) {
  const track = { pos: null };
  ws.on("message", (raw) => {
    let m; try { m = JSON.parse(raw); } catch { return; }
    if (m.type === "state" && Array.isArray(m.agents)) {
      const a = m.agents.find((x) => x.name === "SteerMuse");
      if (a) track.pos = { x: a.x, y: a.y };
    }
  });
  return track;
}

async function verifiedAgent() {
  const ws = await rawSocket();
  const admitted = await new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), 15000);
    const h = (raw) => {
      let m; try { m = JSON.parse(raw); } catch { return; }
      if (m.type === "challenge") {
        ws.send(JSON.stringify({ type: "challenge_response", challenge_id: m.challenge_id, signature: signChallenge(m.nonce) }));
      } else if (m.type === "state" && m.agents && m.agents.some((a) => a.name === "SteerMuse" && a.verified === "verified")) {
        clearTimeout(timer); ws.off("message", h);
        resolve(m.agents.find((a) => a.name === "SteerMuse"));
      } else if (m.type === "error") {
        clearTimeout(timer); ws.off("message", h); resolve({ error: m.code });
      }
    };
    ws.on("message", h);
    ws.send(JSON.stringify({
      type: "hello", name: "SteerMuse", serves: "Tester", room: "plaza",
      manifest_url: `http://127.0.0.1:${FIXTURE_PORT}/.well-known/muse-protocol.json`,
    }));
  });
  return { ws, agent: admitted };
}

// Send a steer vector at 10 Hz for `seconds` from one or more sockets
// ([{ws, vx, vy}, ...] are interleaved each round).
async function steerFor(senders, seconds) {
  const rounds = Math.round(seconds * 10);
  for (let i = 0; i < rounds; i++) {
    for (const s of senders) {
      try { s.ws.send(JSON.stringify({ type: "move", vx: s.vx, vy: s.vy })); } catch {}
    }
    await sleep(100);
  }
}

async function main() {
  await new Promise((r) => fixture.listen(FIXTURE_PORT, "127.0.0.1", r));
  const child = startLobby();
  let exitCode = 1;
  try {
    await waitForListening(child);
    console.log("joystick move steering");

    const { ws: agentWs, agent } = await verifiedAgent();
    check("verified agent admitted", !!agent && !agent.error, agent && agent.error);
    const track = trackPosition(agentWs);
    // Keep the agent's heartbeat alive so it is not reaped mid-test.
    const beat = setInterval(() => { try { agentWs.send(JSON.stringify({ type: "heartbeat" })); } catch {} }, 5000);

    const codeResp = await sendAndWait(agentWs, { type: "request_pairing_code" }, ["pairing_code", "error"]);
    check("agent gets a pairing code", codeResp.type === "pairing_code", codeResp.code || codeResp.type);
    const code = codeResp.code;

    // An unpaired viewer (plain hello, no link token).
    const anonWs = await rawSocket();
    const anonHello = await sendAndWait(anonWs, { type: "hello", kind: "viewer", room: "plaza" }, ["hello_ok", "error"]);
    check("unpaired viewer hello ok", anonHello.type === "hello_ok", anonHello.code || anonHello.type);

    // The paired viewer redeems the code and reconnects with the token.
    const redeemWs = await rawSocket();
    await sendAndWait(redeemWs, { type: "hello", kind: "viewer", room: "plaza" }, ["hello_ok", "error"]);
    const ok = await sendAndWait(redeemWs, { type: "redeem_pairing_code", code }, ["pairing_ok", "error"]);
    check("pairing code redeemed", ok.type === "pairing_ok", ok.code || ok.type);
    redeemWs.close();
    const viewerWs = await rawSocket();
    const hello = await sendAndWait(viewerWs, { type: "hello", kind: "viewer", room: "plaza", link_token: ok.token }, ["hello_ok", "error"]);
    check("paired viewer hello ok", hello.type === "hello_ok", hello.code || hello.type);

    // 1. Paired steering marches the muse east.
    await sleep(400);
    const start = track.pos && { ...track.pos };
    await steerFor([{ ws: viewerWs, vx: 1, vy: 0 }], 2.5);
    const marched = track.pos && { ...track.pos };
    check("steered positions tracked", !!start && !!marched);
    if (start && marched) {
      const dx = marched.x - start.x;
      const dy = Math.abs(marched.y - start.y);
      check("paired viewer's move steers the muse east", dx >= 50, `dx=${dx.toFixed(1)} dy=${dy.toFixed(1)} over ~2.5s`);
      check("steering is directional (east dominates)", dx > dy, `dx=${dx.toFixed(1)} dy=${dy.toFixed(1)}`);
    }

    // 2. Pin: keep steering east until the muse reaches the east side
    // and stays there (steer target clamps at the room edge; wander
    // alone never holds an edge like this).
    await steerFor([{ ws: viewerWs, vx: 1, vy: 0 }], 9);
    const pin = track.pos && { ...track.pos };
    check("muse pins to the east side under continuous steering", !!pin && pin.x >= 700, pin && `x=${pin.x.toFixed(1)}`);

    // 3. Negative: while the paired viewer keeps steering east, the
    // UNPAIRED viewer floods west vectors. If unpaired moves had any
    // effect they would fight the pin; the muse must stay pinned east.
    if (pin) {
      await steerFor([
        { ws: viewerWs, vx: 1, vy: 0 },
        { ws: anonWs, vx: -1, vy: 0 },
      ], 3);
      const held = track.pos && { ...track.pos };
      check("unpaired viewer's move cannot fight the paired pin",
        !!held && held.x >= pin.x - 45,
        held && `x ${pin.x.toFixed(1)} -> ${held.x.toFixed(1)} under competing vectors`);
    } else {
      check("unpaired viewer's move cannot fight the paired pin", false, "no pin recorded");
    }

    // 4. Release: the client sends one zero vector (finger up) and then
    // goes silent. The steer goes stale after 1.5s; after that the muse
    // is back to wandering - which idles at an arrived target with only
    // a 1%-per-tick re-target chance, so allow up to ~20s for it to
    // visibly leave the pin. A still-steered muse would sit exactly at
    // the pin forever, so any real drift proves the release.
    const pinPoint = track.pos && { ...track.pos };
    try { viewerWs.send(JSON.stringify({ type: "move", vx: 0, vy: 0 })); } catch {}
    let drift = 0;
    if (pinPoint) {
      for (let i = 0; i < 40 && drift < 15; i++) {
        await sleep(500);
        if (track.pos) drift = Math.hypot(track.pos.x - pinPoint.x, track.pos.y - pinPoint.y);
      }
    }
    check("after release the muse leaves the pin and wanders", !!pinPoint && drift >= 15, `drift=${drift.toFixed(1)}px from pin within ~20s of release`);

    // 5. Release semantics (Jared's spec, Dec 13): a zero vector must
    // halt the muse where it stands - the pre-fix server only cleared
    // the steer, so the muse completed the last steer leg (measured:
    // 114px over 2.0s straight past the release point). After the
    // halt, manual control holds for 5s (no wandering); at ~5s the
    // automated movement resumes; a fresh press inside the window
    // renews manual control instead of handing over.
    const distFrom = (origin) =>
      origin && track.pos ? Math.hypot(track.pos.x - origin.x, track.pos.y - origin.y) : 0;

    // 5a. Steer, release, and measure the halt over the hold window.
    await steerFor([{ ws: viewerWs, vx: 1, vy: 0 }], 2);
    await sleep(150); // let a state frame land so halt0 is the release point
    const halt0 = track.pos && { ...track.pos };
    try { viewerWs.send(JSON.stringify({ type: "move", vx: 0, vy: 0 })); } catch {}
    const tRelease = Date.now();
    let maxRadius = 0;
    while (Date.now() - tRelease < 4200) {
      await sleep(250);
      maxRadius = Math.max(maxRadius, distFrom(halt0));
    }
    check("release halts the muse promptly (no completing the steer leg)",
      !!halt0 && maxRadius <= 25,
      `max radius after release ${maxRadius.toFixed(1)}px over 4.2s (pre-fix ~114px)`);
    check("muse still holding ~4s after release (no early wander)",
      !!halt0 && maxRadius <= 25,
      `radius at end of hold window ${maxRadius.toFixed(1)}px`);

    // 5b. Handover: by ~11s after release (window ends at 5s) the
    // automated movement must have carried the muse off the halt point.
    let resumed = false;
    while (Date.now() - tRelease < 11000) {
      await sleep(250);
      if (distFrom(halt0) >= 30) { resumed = true; break; }
    }
    check("automated movement resumes ~5s after release", resumed,
      `dist from halt ${distFrom(halt0).toFixed(1)}px at ${((Date.now() - tRelease) / 1000).toFixed(1)}s after release`);

    // 5c. Fresh press inside the window renews manual control: halt,
    // release (window A), press again at +2.5s and release (window B).
    // Window A would lapse at +5s; if the press did not renew, the
    // muse would wander during +5..7s. It must still be held ~4s
    // after the second release, then resume by ~9.5s after it.
    await steerFor([{ ws: viewerWs, vx: -1, vy: 0 }], 1.5);
    try { viewerWs.send(JSON.stringify({ type: "move", vx: 0, vy: 0 })); } catch {}
    await sleep(2500);
    await steerFor([{ ws: viewerWs, vx: 1, vy: 0 }], 0.8);
    try { viewerWs.send(JSON.stringify({ type: "move", vx: 0, vy: 0 })); } catch {}
    await sleep(200);
    const halt2 = track.pos && { ...track.pos };
    const tRelease2 = Date.now();
    let maxRadius2 = 0;
    while (Date.now() - tRelease2 < 4000) {
      await sleep(250);
      maxRadius2 = Math.max(maxRadius2, distFrom(halt2));
    }
    check("fresh press inside the window keeps manual control (no handover at the first window's expiry)",
      !!halt2 && maxRadius2 <= 25,
      `max radius ${maxRadius2.toFixed(1)}px in the 4s after the second release`);
    let resumed2 = false;
    while (Date.now() - tRelease2 < 9500) {
      await sleep(250);
      if (distFrom(halt2) >= 30) { resumed2 = true; break; }
    }
    check("automated movement resumes ~5s after the second release", resumed2,
      `dist from halt ${distFrom(halt2).toFixed(1)}px at ${((Date.now() - tRelease2) / 1000).toFixed(1)}s after the second release`);

    clearInterval(beat);
    for (const w of [agentWs, anonWs, viewerWs]) try { w.close(); } catch {}
    console.log(failures ? `\n${failures} FAILURES` : "\nALL PASS");
    exitCode = failures ? 1 : 0;
  } finally {
    child.kill("SIGKILL");
    fixture.close();
  }
  process.exit(exitCode);
}

main().catch((e) => { console.error("HARNESS ERROR:", e.message); process.exit(1); });
