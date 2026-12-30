// HTTP pairing + link-intent tests (the Muse app Space's path in).
//
// The browser pairing flow is WebSocket-only: a verified agent mints a
// code, a viewer socket redeems it. Non-browser clients cannot hold a
// socket session the same way, so the server also exposes:
//   POST /api/link-redeem  {code} -> {token, agent, expires_at}
//   GET  /api/link-me      Bearer token -> {agent, expires_at}
//   POST /api/link-intent  Bearer token + one intent
//                          ({type:"walk_to",x,y} | {type:"sit",seat|table}
//                           | {type:"stand"}) applied to the linked muse
//                          through the same handlers the WS path uses.
//
// Covered here: redeem happy path + single-use + vague 401s + the
// per-IP rate limit (5/min, the WS budget); link-me good/bad/absent
// tokens; intents rejected without a valid token; walk_to actually
// moves the muse; sit by seat and by table land on arrival; stand
// releases; SEAT_TAKEN / NO_SUCH_SEAT / TABLE_FULL carry the WS error
// names with 409/404; an offline muse answers 409 agent_offline while
// its token still resolves on link-me.
//
// Spawns a real lobby child plus a fixture manifest server (same
// pattern as test/pairing.js). ALLOW_UNVERIFIED=1 is set only so a
// second, plain agent can hold a seat for the SEAT_TAKEN/TABLE_FULL
// checks; the code-minter is a fully verified fixture agent. The
// repo's data/link-tokens.json is backed up and restored around the
// run.
//   node test/link-http.js
// Exit 0 = all pass, 1 = any failure.
const http = require("http");
const fs = require("fs");
const { spawn } = require("child_process");
const path = require("path");
const crypto = require("crypto");
const WebSocket = require("ws");

const REPO = path.join(__dirname, "..");
const LOBBY = path.join(REPO, "server", "lobby.js");
const LINK_FILE = path.join(REPO, "data", "link-tokens.json");
const PORT = 18983;
const FIXTURE_PORT = 18982;

const { privateKey: FIX_PRIV, publicKey: FIX_PUB } = crypto.generateKeyPairSync("ed25519");
const FIX_PUB_B64 = Buffer.from(FIX_PUB.export({ format: "jwk" }).x, "base64url").toString("base64");
const FIX_SIGNING_KEY = { alg: "ed25519", key_id: "fixture-link-http", pubkey: FIX_PUB_B64 };
function signChallenge(nonce) {
  return crypto.sign(null, Buffer.from("muse-commons/v1/challenge:" + nonce, "utf8"), FIX_PRIV).toString("base64");
}
const sha256 = (s) => crypto.createHash("sha256").update(s).digest("hex");

let failures = 0;
function check(name, cond, detail) {
  if (cond) console.log(`  ok   ${name}`);
  else { failures++; console.log(`  FAIL ${name}${detail ? " — " + detail : ""}`); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const dist = (p, q) => Math.hypot(p.x - q.x, p.y - q.y);

const fixture = http.createServer((req, res) => {
  res.writeHead(200, { "Content-Type": "application/json" });
  res.end(JSON.stringify({
    muse: {
      name: "HttpLinkMuse",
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
      ALLOW_UNVERIFIED: "1",
      // Short heartbeat expiry (env override exists for tests) so the
      // agent_offline case resolves in seconds, with test sockets
      // beating every 2s to stay present (see beat()).
      HEARTBEAT_TIMEOUT_MS: "6000",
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
const heartbeatTimers = [];
function beat(ws) {
  const iv = setInterval(() => {
    try { ws.send(JSON.stringify({ type: "heartbeat" })); } catch { /* closed */ }
  }, 2000);
  heartbeatTimers.push(iv);
  return ws;
}
function rawSocket() {
  return new Promise((res, rej) => {
    const ws = new WebSocket(`ws://127.0.0.1:${PORT}`);
    ws.on("open", () => res(beat(ws)));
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
// Track agents from state / state_delta frames (test/sitting.js pattern).
function tracker(ws) {
  const t = { agents: {} };
  ws.on("message", (raw) => {
    let m; try { m = JSON.parse(raw); } catch { return; }
    if (m.type === "state") {
      t.agents = {};
      for (const a of m.agents || []) t.agents[a.name] = a;
    } else if (m.type === "state_delta") {
      for (const a of m.agents_changed || []) t.agents[a.name] = a;
      for (const id of m.agents_left || []) {
        for (const n of Object.keys(t.agents)) if (t.agents[n].id === id) delete t.agents[n];
      }
    }
  });
  return t;
}
async function waitFor(fn, label, ms = 45000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (fn()) return true;
    await sleep(200);
  }
  console.log(`  (timeout waiting: ${label})`);
  return false;
}
function httpReq(method, p, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : JSON.stringify(body);
    const req = http.request(
      { host: "127.0.0.1", port: PORT, path: p, method,
        headers: { ...(data ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(data) } : {}), ...headers } },
      (res) => {
        let out = "";
        res.on("data", (c) => (out += c));
        res.on("end", () => {
          let json = null;
          try { json = JSON.parse(out); } catch { /* leave null */ }
          resolve({ status: res.statusCode, json, body: out });
        });
      }
    );
    req.on("error", reject);
    req.end(data || undefined);
  });
}
const bearer = (token) => ({ Authorization: `Bearer ${token}` });

async function verifiedAgent() {
  const ws = await rawSocket();
  const t = tracker(ws);
  ws.on("message", (raw) => {
    try {
      const m = JSON.parse(raw);
      if (m.type === "challenge") {
        ws.send(JSON.stringify({ type: "challenge_response", challenge_id: m.challenge_id, signature: signChallenge(m.nonce) }));
      }
    } catch { /* ignore */ }
  });
  ws.send(JSON.stringify({
    type: "hello", name: "HttpLinkMuse", serves: "Tester", room: "plaza",
    manifest_url: `http://127.0.0.1:${FIXTURE_PORT}/.well-known/muse-protocol.json`,
  }));
  const ok = await waitFor(
    () => t.agents["HttpLinkMuse"] && t.agents["HttpLinkMuse"].verified === "verified",
    "verified admission", 15000);
  return { ws, t, ok };
}

const RUN = Math.random().toString(36).slice(2, 7);
const BLOCKER = `SeatBlocker-${RUN}`;
const BLOCKER2 = `SeatBlocker2-${RUN}`;

async function main() {
  const backup = fs.existsSync(LINK_FILE) ? fs.readFileSync(LINK_FILE) : null;
  await new Promise((r) => fixture.listen(FIXTURE_PORT, "127.0.0.1", r));
  const child = startLobby();
  const sockets = [];
  try {
    await waitForListening(child);
    console.log("HTTP pairing redeem + link-me + link-intent");

    // --- the verified muse (code minter + intent target) ---
    const muse = await verifiedAgent();
    sockets.push(muse.ws);
    check("verified agent admitted", muse.ok);
    const M = () => muse.t.agents["HttpLinkMuse"];

    // --- redeem: happy path (rate-limit attempt #1) ---
    const codeResp = await sendAndWait(muse.ws, { type: "request_pairing_code" }, ["pairing_code", "error"]);
    check("verified agent mints a pairing code", codeResp.type === "pairing_code", codeResp.code || codeResp.type);
    const code = codeResp.code;
    const redeem = await httpReq("POST", "/api/link-redeem", { code });
    check("HTTP redeem answers 200", redeem.status === 200, "status=" + redeem.status);
    const token = redeem.json && redeem.json.token;
    check("redeem returns a 64-hex token", !!token && /^[0-9a-f]{64}$/.test(token), token && token.slice(0, 12));
    check("redeem names the agent", !!redeem.json && !!redeem.json.agent && redeem.json.agent.name === "HttpLinkMuse" && redeem.json.agent.serves === "Tester",
      redeem.json && redeem.json.agent && redeem.json.agent.name);
    const exp = redeem.json && redeem.json.expires_at;
    check("expires_at is ~30 days out", !!exp && exp - Date.now() > 29 * 864e5 && exp - Date.now() < 31 * 864e5,
      exp ? Math.round((exp - Date.now()) / 36e5) + "h" : "missing");
    let saved = null;
    try { saved = JSON.parse(fs.readFileSync(LINK_FILE, "utf8")); } catch {}
    check("token stored hashed, raw value nowhere on disk",
      !!saved && !!saved.tokens && !!saved.tokens[sha256(token)] && !JSON.stringify(saved).includes(token), "file check");

    // --- link-me ---
    const me = await httpReq("GET", "/api/link-me", undefined, bearer(token));
    check("link-me resolves the token", me.status === 200 && !!me.json && me.json.agent.name === "HttpLinkMuse", "status=" + me.status);
    check("link-me reports the same expiry", !!me.json && me.json.expires_at === exp, me.json && String(me.json.expires_at));
    const meBad = await httpReq("GET", "/api/link-me", undefined, bearer("f".repeat(64)));
    check("link-me rejects an unknown token", meBad.status === 401, "status=" + meBad.status);
    const meNone = await httpReq("GET", "/api/link-me");
    check("link-me rejects a missing token", meNone.status === 401, "status=" + meNone.status);

    // --- redeem: single-use + vague failures + rate limit ---
    // Attempts #2..#5 stay inside the 5/min budget; #6 must trip it.
    const reuse = await httpReq("POST", "/api/link-redeem", { code });
    check("used code rejected over HTTP", reuse.status === 401 && !!reuse.json && reuse.json.error === "invalid_code",
      "status=" + reuse.status + " err=" + (reuse.json && reuse.json.error));
    const bad1 = await httpReq("POST", "/api/link-redeem", { code: "ZZZZZZ" });
    check("unknown code rejected the same way", bad1.status === 401 && !!bad1.json && bad1.json.error === "invalid_code",
      "status=" + bad1.status);
    await httpReq("POST", "/api/link-redeem", { code: "YYYYYY" }); // #4
    await httpReq("POST", "/api/link-redeem", { code: "XXXXXX" }); // #5
    const limited = await httpReq("POST", "/api/link-redeem", { code: "WWWWWW" }); // #6
    check("sixth redeem attempt in a minute is rate-limited", limited.status === 429, "status=" + limited.status);

    // --- intents require a valid token ---
    const noTok = await httpReq("POST", "/api/link-intent", { type: "stand" });
    check("intent without a token is 401", noTok.status === 401, "status=" + noTok.status);
    const badTok = await httpReq("POST", "/api/link-intent", { type: "stand" }, bearer("e".repeat(64)));
    check("intent with an unknown token is 401", badTok.status === 401, "status=" + badTok.status);

    // --- seat fixtures from the registry ---
    const seatsDoc = await httpReq("GET", "/api/seats?room=plaza");
    const seatById = new Map(seatsDoc.json.seats.map((s) => [s.id, s]));
    const s1 = seatById.get("plaza-olive-1");
    check("fixture seat exists", !!s1, "plaza-olive-1");
    const duoTable = seatsDoc.json.tables.find((t) => t.seats === 2);
    check("a two-seat table group exists", !!duoTable, seatsDoc.json.tables.map((t) => t.seats).join(","));
    const duoSeats = seatsDoc.json.seats.filter((s) => s.table === duoTable.id);

    // --- a second agent holds seats: SEAT_TAKEN + TABLE_FULL ---
    const bWs = await rawSocket();
    sockets.push(bWs);
    const bT = tracker(bWs);
    await sendAndWait(bWs, { type: "hello", name: BLOCKER, serves: "Tester", room: "plaza" }, ["hello_ok", "state", "error"]);
    const B = () => bT.agents[BLOCKER];
    check("blocker agent admitted", await waitFor(() => !!B(), "blocker present", 10000));

    bWs.send(JSON.stringify({ type: "sit", seat: s1.id }));
    check("blocker seated at the fixture seat", await waitFor(() => B() && B().sitting === s1.id, "blocker seated"));
    const taken = await httpReq("POST", "/api/link-intent", { type: "sit", seat: s1.id }, bearer(token));
    check("sit on a taken seat is 409 SEAT_TAKEN", taken.status === 409 && !!taken.json && taken.json.error === "SEAT_TAKEN",
      "status=" + taken.status + " err=" + (taken.json && taken.json.error));
    const noSeat = await httpReq("POST", "/api/link-intent", { type: "sit", seat: "plaza-nope-1" }, bearer(token));
    check("sit on an unknown seat is 404 NO_SUCH_SEAT", noSeat.status === 404 && !!noSeat.json && noSeat.json.error === "NO_SUCH_SEAT",
      "status=" + noSeat.status + " err=" + (noSeat.json && noSeat.json.error));

    // Fill both seats of the two-seat table with two blockers.
    const b2Ws = await rawSocket();
    sockets.push(b2Ws);
    const b2T = tracker(b2Ws);
    await sendAndWait(b2Ws, { type: "hello", name: BLOCKER2, serves: "Tester", room: "plaza" }, ["hello_ok", "state", "error"]);
    const B2 = () => b2T.agents[BLOCKER2];
    check("second blocker admitted", await waitFor(() => !!B2(), "blocker2 present", 10000));
    bWs.send(JSON.stringify({ type: "stand" }));
    await waitFor(() => B() && !B().sitting, "blocker stood");
    bWs.send(JSON.stringify({ type: "sit", seat: duoSeats[0].id }));
    b2Ws.send(JSON.stringify({ type: "sit", seat: duoSeats[1].id }));
    check("both blockers seated at the two-seat table",
      await waitFor(() => B() && B().sitting === duoSeats[0].id && B2() && B2().sitting === duoSeats[1].id, "duo table filled"));
    const full = await httpReq("POST", "/api/link-intent", { type: "sit", table: duoTable.id }, bearer(token));
    check("sit at a full table is 409 TABLE_FULL", full.status === 409 && !!full.json && full.json.error === "TABLE_FULL",
      "status=" + full.status + " err=" + (full.json && full.json.error));
    bWs.send(JSON.stringify({ type: "stand" }));
    b2Ws.send(JSON.stringify({ type: "stand" }));
    await waitFor(() => B() && !B().sitting && B2() && !B2().sitting, "blockers stood again");

    // --- walk_to actually moves the muse ---
    const walk = await httpReq("POST", "/api/link-intent", { type: "walk_to", x: 500, y: 150 }, bearer(token));
    check("walk_to accepted", walk.status === 200 && !!walk.json && walk.json.ok === true, "status=" + walk.status);
    check("muse walked to the point",
      await waitFor(() => M() && dist(M(), { x: 500, y: 150 }) < 45, "muse near walk target", 30000),
      M() ? `at ${Math.round(M().x)},${Math.round(M().y)}` : "absent");

    // --- sit by seat, then by table, over HTTP ---
    const sitSeat = await httpReq("POST", "/api/link-intent", { type: "sit", seat: s1.id }, bearer(token));
    check("sit by seat accepted", sitSeat.status === 200 && !!sitSeat.json && sitSeat.json.ok === true, "status=" + sitSeat.status);
    check("muse seated on arrival", await waitFor(() => M() && M().sitting === s1.id, "muse seated"));
    const again = await httpReq("POST", "/api/link-intent", { type: "sit", table: s1.table }, bearer(token));
    check("sit by own table while seated is a 200 no-op", again.status === 200, "status=" + again.status);
    const stand1 = await httpReq("POST", "/api/link-intent", { type: "stand" }, bearer(token));
    check("stand accepted", stand1.status === 200, "status=" + stand1.status);
    check("stand released the seat", await waitFor(() => M() && !M().sitting, "muse standing"));
    const sitTable = await httpReq("POST", "/api/link-intent", { type: "sit", table: s1.table }, bearer(token));
    check("sit by table accepted", sitTable.status === 200, "status=" + sitTable.status);
    check("muse seated at that table",
      await waitFor(() => {
        const a = M();
        if (!a || !a.sitting) return false;
        const s = seatById.get(a.sitting);
        return !!s && s.table === s1.table;
      }, "muse seated by table"));
    const stand2 = await httpReq("POST", "/api/link-intent", { type: "stand" }, bearer(token));
    check("second stand accepted", stand2.status === 200, "status=" + stand2.status);
    await waitFor(() => M() && !M().sitting, "muse standing again");

    // --- malformed intents ---
    const unknown = await httpReq("POST", "/api/link-intent", { type: "teleport", x: 1, y: 2 }, bearer(token));
    check("unknown intent type is 400", unknown.status === 400, "status=" + unknown.status);
    const badWalk = await httpReq("POST", "/api/link-intent", { type: "walk_to" }, bearer(token));
    check("walk_to without coordinates is 400", badWalk.status === 400, "status=" + badWalk.status);

    // --- agent offline: token still resolves, intents cannot land ---
    // (Departure is observed from a blocker's tracker: the muse's own
    // socket is closed, so its tracker can no longer update.)
    muse.ws.close();
    check("muse left the room on disconnect",
      await waitFor(() => !bT.agents["HttpLinkMuse"] && !b2T.agents["HttpLinkMuse"], "muse gone", 20000));
    const off = await httpReq("POST", "/api/link-intent", { type: "walk_to", x: 500, y: 300 }, bearer(token));
    check("intent for an offline muse is 409 agent_offline", off.status === 409 && !!off.json && off.json.error === "agent_offline",
      "status=" + off.status + " err=" + (off.json && off.json.error));
    const meOff = await httpReq("GET", "/api/link-me", undefined, bearer(token));
    check("link-me still resolves while the muse is offline", meOff.status === 200, "status=" + meOff.status);
  } finally {
    for (const iv of heartbeatTimers) clearInterval(iv);
    for (const ws of sockets) { try { ws.close(); } catch {} }
    child.kill();
    fixture.close();
    await sleep(300);
    if (backup) fs.writeFileSync(LINK_FILE, backup);
    else { try { fs.unlinkSync(LINK_FILE); } catch {} }
  }
  console.log(failures === 0 ? "PASS" : `${failures} FAILURES`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => { console.error("fatal", e); process.exit(1); });
