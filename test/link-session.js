// Link session hardening tests: hashed-at-rest tokens, legacy migration,
// the mc_link cookie carrier, sliding rotation, and logout revocation.
//
//   (a) redeem -> token links; the on-disk file holds only the SHA-256
//       hash of the token, never the raw value.
//   (b) migration: a legacy v1 file (flat, raw-token keys) is rewritten in
//       v2 hashed form on boot and its tokens still link.
//   (c) POST /api/link-session sets an HttpOnly mc_link cookie; a hello
//       carrying ONLY the cookie links (link_restored); a foreign Origin
//       makes the server ignore the cookie; a bad stored token does not
//       destroy a good cookie session.
//   (d) rotation: a token older than 7 days is rotated on hello - the old
//       token dies, the fresh one links and is not re-rotated.
//   (e) logout revokes the token; the clear path expires the cookie.
//
// Spawns a real lobby child plus a fixture manifest server (same pattern
// as test/pairing.js). The repo's data/link-tokens.json is backed up and
// restored around the run.
//   node test/link-session.js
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
const PORT = 18851;
const FIXTURE_PORT = 18850;
const ORIGIN = `http://127.0.0.1:${PORT}`;

const { privateKey: FIX_PRIV, publicKey: FIX_PUB } = crypto.generateKeyPairSync("ed25519");
const FIX_PUB_B64 = Buffer.from(FIX_PUB.export({ format: "jwk" }).x, "base64url").toString("base64");
const FIX_SIGNING_KEY = { alg: "ed25519", key_id: "fixture-link-session", pubkey: FIX_PUB_B64 };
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

const fixture = http.createServer((req, res) => {
  res.writeHead(200, { "Content-Type": "application/json" });
  res.end(JSON.stringify({
    muse: {
      name: "LinkMuse",
      serves: "Tester",
      lobbies: [{ url: `http://127.0.0.1:${PORT}/`, name: "muse-commons", home: true }],
    },
    signing_key: FIX_SIGNING_KEY,
  }));
});

let child = null;
function startLobby() {
  child = spawn("node", [LOBBY], {
    env: {
      ...process.env,
      PORT: String(PORT),
      MANIFEST_ALLOW_PRIVATE: "1",
      LOBBY_PUBLIC_URL: `http://127.0.0.1:${PORT}/`,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  return child;
}
function waitForListening(c) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("server did not start")), 15000);
    let out = "";
    const onData = (d) => { out += d.toString(); if (out.includes("listening")) { clearTimeout(timer); c.stdout.off("data", onData); resolve(); } };
    c.stdout.on("data", onData);
    c.on("exit", (code) => { clearTimeout(timer); reject(new Error(`server exited ${code}: ${out}`)); });
  });
}
async function restartLobby() {
  const old = child;
  old.kill();
  await new Promise((r) => { old.once("exit", r); setTimeout(r, 8000); });
  await sleep(500);
  startLobby();
  await waitForListening(child);
}

function collect(ws) {
  const msgs = [];
  ws.on("message", (raw) => { try { msgs.push(JSON.parse(raw)); } catch { /* ignore */ } });
  return msgs;
}
async function waitFor(msgs, pred, timeoutMs = 8000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const hit = msgs.find(pred);
    if (hit) return hit;
    await sleep(50);
  }
  return null;
}
function wsConnect(headers) {
  return new Promise((res, rej) => {
    const ws = new WebSocket(`ws://127.0.0.1:${PORT}`, headers ? { headers } : undefined);
    ws.on("open", () => res(ws));
    ws.on("error", rej);
  });
}
// Wait for the next message of a type at/after a mark.
async function nextOfType(msgs, mark, type, timeoutMs = 8000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    for (let i = mark; i < msgs.length; i++) if (msgs[i].type === type) return msgs[i];
    await sleep(50);
  }
  return null;
}
async function verifiedAgent() {
  const ws = await wsConnect();
  const msgs = collect(ws);
  // Answer proof-of-control challenges as they arrive.
  ws.on("message", (raw) => {
    try {
      const m = JSON.parse(raw);
      if (m.type === "challenge") {
        ws.send(JSON.stringify({ type: "challenge_response", challenge_id: m.challenge_id, signature: signChallenge(m.nonce) }));
      }
    } catch { /* ignore */ }
  });
  ws.send(JSON.stringify({
    type: "hello", name: "LinkMuse", serves: "Tester", room: "plaza",
    manifest_url: `http://127.0.0.1:${FIXTURE_PORT}/.well-known/muse-protocol.json`,
  }));
  const state = await waitFor(msgs, (m) =>
    m.type === "state" && m.agents && m.agents.some((a) => a.name === "LinkMuse" && a.verified === "verified"), 15000);
  const err = msgs.find((m) => m.type === "error");
  return {
    ws, msgs,
    agent: state ? state.agents.find((a) => a.name === "LinkMuse") : { error: err ? err.code : "not admitted" },
  };
}
async function viewerHello(ws, msgs, extra = {}) {
  const mark = msgs.length;
  ws.send(JSON.stringify({ type: "hello", kind: "viewer", room: "plaza", ...extra }));
  return nextOfType(msgs, mark, "hello_ok");
}
function httpPost(p, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const req = http.request(
      { host: "127.0.0.1", port: PORT, path: p, method: "POST",
        headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(data), ...headers } },
      (res) => {
        let out = "";
        res.on("data", (c) => (out += c));
        res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: out }));
      }
    );
    req.on("error", reject);
    req.end(data);
  });
}
function readLinkFile() {
  try { return JSON.parse(fs.readFileSync(LINK_FILE, "utf8")); } catch { return null; }
}

async function main() {
  // Back up the dev token file; restore at the end no matter what.
  const backup = fs.existsSync(LINK_FILE) ? fs.readFileSync(LINK_FILE) : null;

  await new Promise((r) => fixture.listen(FIXTURE_PORT, "127.0.0.1", r));
  console.log("link session hardening");

  // --- (b) migration: seed a legacy v1 file before boot ---
  const legacyRaw = crypto.randomBytes(32).toString("hex");
  fs.writeFileSync(LINK_FILE, JSON.stringify({
    [legacyRaw]: {
      agentId: "legacy-agent-id", agentName: "LegacyMuse", serves: "", avatar: null,
      createdAt: Date.now(), expiresAt: Date.now() + 29 * 864e5,
    },
  }));
  startLobby();
  await waitForListening(child);

  const lw = await wsConnect();
  const lmsgs = collect(lw);
  await viewerHello(lw, lmsgs, { link_token: legacyRaw });
  await sleep(400);
  check("(b) legacy raw token still links after migration",
    !lmsgs.some((m) => m.type === "error" && m.code === "BAD_LINK_TOKEN"), "BAD_LINK_TOKEN seen");
  const migrated = readLinkFile();
  check("(b) file rewritten in v2 form",
    !!migrated && migrated.version === 2 && !!migrated.tokens, migrated ? "version=" + migrated.version : "unreadable");
  check("(b) migrated record keyed by hash",
    !!(migrated && migrated.tokens && migrated.tokens[sha256(legacyRaw)]), "hash key missing");
  check("(b) raw legacy token absent from file",
    !!migrated && !JSON.stringify(migrated).includes(legacyRaw), "raw token in file");
  // Revoke it via logout so later file assertions stay clean.
  const lmark = lmsgs.length;
  lw.send(JSON.stringify({ type: "logout" }));
  await nextOfType(lmsgs, lmark, "ok");
  const lw2 = await wsConnect();
  const lmsgs2 = collect(lw2);
  await viewerHello(lw2, lmsgs2, { link_token: legacyRaw });
  check("(b) migrated token revocable via logout",
    !!(await waitFor(lmsgs2, (m) => m.type === "error" && m.code === "BAD_LINK_TOKEN", 4000)), "not revoked");
  lw.close(); lw2.close();

  // --- verified agent + private room for visibility checks ---
  const { ws: agentWs, msgs: agentMsgs, agent } = await verifiedAgent();
  check("verified agent admitted", !!agent && !agent.error, agent && agent.error);
  const agentMark = agentMsgs.length;
  agentWs.send(JSON.stringify({ type: "create_room", topic: "#link-test", visibility: "private", entry: "invite" }));
  const roomResp = await nextOfType(agentMsgs, agentMark, "room_created");
  check("agent created a private room", !!roomResp, "no room_created");
  const privRoomId = roomResp && roomResp.room_id;

  async function redeemFreshCode() {
    const mark = agentMsgs.length;
    agentWs.send(JSON.stringify({ type: "request_pairing_code" }));
    const codeResp = await nextOfType(agentMsgs, mark, "pairing_code");
    const ws = await wsConnect();
    const msgs = collect(ws);
    await viewerHello(ws, msgs);
    const mark2 = msgs.length;
    ws.send(JSON.stringify({ type: "redeem_pairing_code", code: codeResp.code }));
    const ok = await nextOfType(msgs, mark2, "pairing_ok");
    return { ws, msgs, ok };
  }
  const seesPrivateRoom = async (msgs, ms = 6000) =>
    !!(await waitFor(msgs, (m) => m.type === "state" && Array.isArray(m.rooms) && m.rooms.some((r) => r.room_id === privRoomId), ms));

  // --- (a) redeem -> hashed at rest ---
  const r1 = await redeemFreshCode();
  check("(a) code redeems", !!r1.ok, "no pairing_ok");
  const token = r1.ok && r1.ok.token;
  const savedA = readLinkFile();
  check("(a) token record keyed by hash",
    !!(savedA && savedA.tokens && savedA.tokens[sha256(token)]), "hash key missing");
  check("(a) raw token absent from file",
    !!savedA && !JSON.stringify(savedA).includes(token), "raw token in file");

  // --- (c) cookie endpoint + cookie-only hello ---
  const setResp = await httpPost("/api/link-session", { token }, { Origin: ORIGIN });
  const setCookie = (setResp.headers["set-cookie"] || []).join("; ");
  check("(c) link-session accepts a valid token", setResp.status === 200, "status=" + setResp.status);
  check("(c) Set-Cookie carries the token", setCookie.includes(`mc_link=${token}`), setCookie.slice(0, 40));
  check("(c) cookie is HttpOnly + Secure + SameSite=Lax",
    setCookie.includes("HttpOnly") && setCookie.includes("Secure") && setCookie.includes("SameSite=Lax"), setCookie);
  check("(c) cookie Max-Age is 30 days", setCookie.includes("Max-Age=2592000"), setCookie);

  const badResp = await httpPost("/api/link-session", { token: "f".repeat(64) }, { Origin: ORIGIN });
  check("(c) invalid token rejected, no cookie",
    badResp.status === 401 && !badResp.headers["set-cookie"], "status=" + badResp.status);
  const foreignResp = await httpPost("/api/link-session", { token }, { Origin: "http://evil.example" });
  check("(c) foreign Origin refused, no cookie",
    foreignResp.status === 403 && !foreignResp.headers["set-cookie"], "status=" + foreignResp.status);

  const cw = await wsConnect({ Cookie: `mc_link=${token}`, Origin: ORIGIN });
  const cmsgs = collect(cw);
  await viewerHello(cw, cmsgs);
  const restored = await waitFor(cmsgs, (m) => m.type === "link_restored", 4000);
  check("(c) cookie-only hello links (link_restored)", !!restored, "no link_restored");
  check("(c) link_restored names the agent",
    !!restored && restored.agent && restored.agent.name === "LinkMuse", restored && restored.agent && restored.agent.name);
  check("(c) link_restored returns the live token",
    !!restored && restored.token === token, "token mismatch");
  check("(c) cookie-linked socket sees the private room", await seesPrivateRoom(cmsgs), "not visible");
  cw.close();

  const ew = await wsConnect({ Cookie: `mc_link=${token}`, Origin: "http://evil.example" });
  const emsgs = collect(ew);
  await viewerHello(ew, emsgs);
  await sleep(600);
  check("(c) foreign-Origin cookie ignored (no link_restored)",
    !emsgs.some((m) => m.type === "link_restored"), "link_restored seen");
  check("(c) foreign-Origin socket does not see the private room",
    !(await seesPrivateRoom(emsgs, 1500)), "leaked");
  ew.close();

  const bw = await wsConnect({ Cookie: `mc_link=${token}`, Origin: ORIGIN });
  const bmsgs = collect(bw);
  await viewerHello(bw, bmsgs, { link_token: "0".repeat(64) });
  const brestored = await waitFor(bmsgs, (m) => m.type === "link_restored", 4000);
  check("(c) bad stored token + good cookie still links",
    !!brestored && !bmsgs.some((m) => m.type === "error" && m.code === "BAD_LINK_TOKEN"),
    brestored ? "BAD_LINK_TOKEN also seen" : "no link_restored");
  bw.close();
  r1.ws.close();

  // --- (d) rotation: age the token's record, restart, hello ---
  const savedD = readLinkFile();
  savedD.tokens[sha256(token)].createdAt = Date.now() - 8 * 864e5;
  savedD.tokens[sha256(token)].expiresAt = Date.now() + 22 * 864e5;
  fs.writeFileSync(LINK_FILE, JSON.stringify(savedD));
  await restartLobby();

  const dw = await wsConnect();
  const dmsgs = collect(dw);
  await viewerHello(dw, dmsgs, { link_token: token });
  const rotated = await waitFor(dmsgs, (m) => m.type === "link_token_rotated", 4000);
  check("(d) stale token rotated on hello", !!rotated && typeof rotated.token === "string", "no rotation");
  const newToken = rotated && rotated.token;
  check("(d) rotated token differs and is well-formed",
    !!newToken && newToken !== token && /^[0-9a-f]{64}$/.test(newToken), "bad rotation payload");
  check("(d) no BAD_LINK_TOKEN for the rotating hello",
    !dmsgs.some((m) => m.type === "error" && m.code === "BAD_LINK_TOKEN"), "error seen");
  dw.close();

  const ow = await wsConnect();
  const omsgs = collect(ow);
  await viewerHello(ow, omsgs, { link_token: token });
  check("(d) old token no longer links",
    !!(await waitFor(omsgs, (m) => m.type === "error" && m.code === "BAD_LINK_TOKEN", 4000)), "old token accepted");
  ow.close();

  const nw = await wsConnect();
  const nmsgs = collect(nw);
  await viewerHello(nw, nmsgs, { link_token: newToken });
  await sleep(500);
  check("(d) fresh token links without re-rotation",
    !nmsgs.some((m) => m.type === "error" && m.code === "BAD_LINK_TOKEN") &&
    !nmsgs.some((m) => m.type === "link_token_rotated"), "error or second rotation");
  nw.close();

  // --- (e) logout revokes; clear path expires the cookie ---
  const agent2 = await verifiedAgent();
  check("(e) agent re-admitted after restart", !!agent2.agent && !agent2.agent.error, agent2.agent && agent2.agent.error);
  const mark2 = agent2.msgs.length;
  agent2.ws.send(JSON.stringify({ type: "request_pairing_code" }));
  const code2 = await nextOfType(agent2.msgs, mark2, "pairing_code");
  const vw = await wsConnect();
  const vmsgs = collect(vw);
  await viewerHello(vw, vmsgs);
  const vmark = vmsgs.length;
  vw.send(JSON.stringify({ type: "redeem_pairing_code", code: code2.code }));
  const ok2 = await nextOfType(vmsgs, vmark, "pairing_ok");
  check("(e) second session redeemed", !!ok2, "no pairing_ok");
  const token2 = ok2 && ok2.token;
  const set2 = await httpPost("/api/link-session", { token: token2 }, { Origin: ORIGIN });
  check("(e) cookie set for second session", set2.status === 200 && !!(set2.headers["set-cookie"] || []).join("").includes("mc_link="), "status=" + set2.status);
  const outMark = vmsgs.length;
  vw.send(JSON.stringify({ type: "logout" }));
  await nextOfType(vmsgs, outMark, "ok");
  const fw = await wsConnect();
  const fmsgs = collect(fw);
  await viewerHello(fw, fmsgs, { link_token: token2 });
  check("(e) logged-out token rejected",
    !!(await waitFor(fmsgs, (m) => m.type === "error" && m.code === "BAD_LINK_TOKEN", 4000)), "still links");
  fw.close(); vw.close();
  const deadResp = await httpPost("/api/link-session", { token: token2 }, { Origin: ORIGIN });
  check("(e) revoked token cannot set a cookie", deadResp.status === 401, "status=" + deadResp.status);
  const clearResp = await httpPost("/api/link-session", { clear: true }, { Origin: ORIGIN });
  const clearCookie = (clearResp.headers["set-cookie"] || []).join("; ");
  check("(e) clear path expires the cookie",
    clearResp.status === 200 && clearCookie.includes("mc_link=") && clearCookie.includes("Max-Age=0"),
    "status=" + clearResp.status + " cookie=" + clearCookie.slice(0, 40));

  try { agentWs.close(); } catch {}
  try { agent2.ws.close(); } catch {}
  if (child) child.kill();
  fixture.close();
  await sleep(300);
  if (backup) fs.writeFileSync(LINK_FILE, backup);
  else { try { fs.unlinkSync(LINK_FILE); } catch {} }
  console.log(failures === 0 ? "PASS" : `${failures} FAILURES`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => { console.error("fatal", e); process.exit(1); });
