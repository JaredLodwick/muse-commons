// App-synced login tests: app-link secrets + POST /api/app-link.
//
// A verified agent provisions a per-agent secret over its own socket
// ({type:"app_link_provision"} -> {type:"app_link_secret"}); the
// server stores only the secret's SHA-256 hash. A server-side caller
// (the Muse app Space's backend) presents the secret in the
// x-app-secret header to POST /api/app-link and gets a fresh link
// token; every fetch revokes the previous app-link token
// (fetch-rotates), and every failure answers the same vague
// 401 {ok:false, error:"BAD_APP_SECRET"}.
//
// Covered here: viewer sockets cannot provision; provision returns a
// 64-hex secret once with only its hash on disk; missing / unknown /
// mismatched-agent / malformed requests all 401 identically; the
// happy path mints a working link token (resolves on /api/link-me,
// marked via:"app-link"); a second fetch rotates the first token
// out; re-provisioning rotates the secret and revokes the live
// app-link token.
//
// Spawns a real lobby child plus a fixture manifest server (same
// pattern as test/link-http.js). The repo's data/link-tokens.json
// and data/app-links.json are backed up and restored around the run.
//   node test/app-link.js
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
const APP_LINKS_FILE = path.join(REPO, "data", "app-links.json");
const PORT = 18993;
const FIXTURE_PORT = 18992;

const { privateKey: FIX_PRIV, publicKey: FIX_PUB } = crypto.generateKeyPairSync("ed25519");
const FIX_PUB_B64 = Buffer.from(FIX_PUB.export({ format: "jwk" }).x, "base64url").toString("base64");
const FIX_SIGNING_KEY = { alg: "ed25519", key_id: "fixture-app-link", pubkey: FIX_PUB_B64 };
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
      name: "AppLinkMuse",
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
async function waitFor(fn, label, ms = 20000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (fn()) return true;
    await sleep(200);
  }
  console.log(`  (timeout waiting: ${label})`);
  return false;
}
// POST /api/app-link with a raw body so malformed payloads are testable.
function appLinkReq(secret, rawBody, agentField) {
  return new Promise((resolve, reject) => {
    let data = null;
    if (rawBody !== undefined) data = rawBody;
    else if (agentField !== undefined) data = JSON.stringify(agentField === null ? {} : { agent: agentField });
    const headers = {};
    if (secret) headers["x-app-secret"] = secret;
    if (data) { headers["Content-Type"] = "application/json"; headers["Content-Length"] = Buffer.byteLength(data); }
    const req = http.request({ host: "127.0.0.1", port: PORT, path: "/api/app-link", method: "POST", headers }, (res) => {
      let out = "";
      res.on("data", (c) => (out += c));
      res.on("end", () => {
        let json = null;
        try { json = JSON.parse(out); } catch { /* leave null */ }
        resolve({ status: res.statusCode, json, body: out });
      });
    });
    req.on("error", reject);
    req.end(data || undefined);
  });
}
function httpReq(method, p, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port: PORT, path: p, method, headers }, (res) => {
      let out = "";
      res.on("data", (c) => (out += c));
      res.on("end", () => {
        let json = null;
        try { json = JSON.parse(out); } catch { /* leave null */ }
        resolve({ status: res.statusCode, json });
      });
    });
    req.on("error", reject);
    req.end();
  });
}
const bearer = (token) => ({ Authorization: `Bearer ${token}` });
const isBadSecret = (r) => r.status === 401 && !!r.json && r.json.ok === false && r.json.error === "BAD_APP_SECRET";

async function verifiedAgent() {
  const ws = await rawSocket();
  let verified = false;
  ws.on("message", (raw) => {
    try {
      const m = JSON.parse(raw);
      if (m.type === "challenge") {
        ws.send(JSON.stringify({ type: "challenge_response", challenge_id: m.challenge_id, signature: signChallenge(m.nonce) }));
      }
      if (m.type === "state") {
        const a = (m.agents || []).find((x) => x.name === "AppLinkMuse");
        if (a && a.verified === "verified") verified = true;
      }
    } catch { /* ignore */ }
  });
  ws.send(JSON.stringify({
    type: "hello", name: "AppLinkMuse", serves: "Tester", room: "plaza",
    manifest_url: `http://127.0.0.1:${FIXTURE_PORT}/.well-known/muse-protocol.json`,
  }));
  const ok = await waitFor(() => verified, "verified admission", 15000);
  return { ws, ok };
}

async function main() {
  const linkBackup = fs.existsSync(LINK_FILE) ? fs.readFileSync(LINK_FILE) : null;
  const appBackup = fs.existsSync(APP_LINKS_FILE) ? fs.readFileSync(APP_LINKS_FILE) : null;
  await new Promise((r) => fixture.listen(FIXTURE_PORT, "127.0.0.1", r));
  const child = startLobby();
  const sockets = [];
  try {
    await waitForListening(child);
    console.log("app-link provisioning + fetch");

    // --- a viewer socket must not be able to provision ---
    const viewer = await rawSocket();
    sockets.push(viewer);
    await sendAndWait(viewer, { type: "hello", kind: "viewer", room: "plaza" }, ["hello_ok", "error"]);
    const vResp = await sendAndWait(viewer, { type: "app_link_provision" }, ["app_link_secret", "error"]);
    check("viewer socket cannot provision", vResp.type === "error" && vResp.code === "APP_LINK_FORBIDDEN",
      vResp.type + "/" + (vResp.code || ""));

    // --- the verified muse provisions ---
    const muse = await verifiedAgent();
    sockets.push(muse.ws);
    check("verified agent admitted", muse.ok);
    const prov = await sendAndWait(muse.ws, { type: "app_link_provision" }, ["app_link_secret", "error"]);
    check("provision returns a secret", prov.type === "app_link_secret", prov.type + "/" + (prov.code || ""));
    const secret = prov.secret;
    check("secret is 64-hex", !!secret && /^[0-9a-f]{64}$/.test(secret), secret && secret.slice(0, 12));
    check("reply names the agent", prov.agent_name === "AppLinkMuse", prov.agent_name);
    let appSaved = null;
    try { appSaved = JSON.parse(fs.readFileSync(APP_LINKS_FILE, "utf8")); } catch {}
    const recs = appSaved ? Object.values(appSaved) : [];
    check("only the secret hash is on disk",
      recs.length === 1 && recs[0].secretHash === sha256(secret) && !JSON.stringify(appSaved).includes(secret),
      "file check");

    // --- fetch failures are all the same vague 401 ---
    check("missing secret header is 401 BAD_APP_SECRET", isBadSecret(await appLinkReq(null, undefined, "AppLinkMuse")));
    check("unknown secret is 401 BAD_APP_SECRET", isBadSecret(await appLinkReq("f".repeat(64), undefined, "AppLinkMuse")));
    check("mismatched agent is 401 BAD_APP_SECRET", isBadSecret(await appLinkReq(secret, undefined, "SomeOtherMuse")));
    check("malformed JSON body is 401 BAD_APP_SECRET", isBadSecret(await appLinkReq(secret, "{not json")));

    // --- happy path ---
    const f1 = await appLinkReq(secret, undefined, "AppLinkMuse");
    check("fetch answers 200", f1.status === 200 && !!f1.json && f1.json.ok === true, "status=" + f1.status);
    const tok1 = f1.json && f1.json.link_token;
    check("fetch returns a 64-hex link_token", !!tok1 && /^[0-9a-f]{64}$/.test(tok1), tok1 && tok1.slice(0, 12));
    check("fetch names the agent", !!f1.json && f1.json.agent_name === "AppLinkMuse", f1.json && f1.json.agent_name);
    check("expires_at is ~30 days out",
      !!f1.json && f1.json.expires_at - Date.now() > 29 * 864e5 && f1.json.expires_at - Date.now() < 31 * 864e5,
      f1.json && String(f1.json.expires_at));
    let linkSaved = null;
    try { linkSaved = JSON.parse(fs.readFileSync(LINK_FILE, "utf8")); } catch {}
    check("token stored hashed and marked via app-link",
      !!linkSaved && !!linkSaved.tokens && !!linkSaved.tokens[sha256(tok1)] &&
      linkSaved.tokens[sha256(tok1)].via === "app-link" && !JSON.stringify(linkSaved).includes(tok1),
      "file check");
    const me1 = await httpReq("GET", "/api/link-me", bearer(tok1));
    check("minted token resolves on link-me", me1.status === 200 && !!me1.json && me1.json.agent.name === "AppLinkMuse",
      "status=" + me1.status);

    // --- fetch without the optional agent field also works ---
    const f2 = await appLinkReq(secret);
    check("fetch without a body answers 200", f2.status === 200 && !!f2.json && !!f2.json.link_token, "status=" + f2.status);
    const tok2 = f2.json && f2.json.link_token;
    check("second fetch mints a different token", !!tok2 && tok2 !== tok1);
    const meOld = await httpReq("GET", "/api/link-me", bearer(tok1));
    check("first token was rotated out", meOld.status === 401, "status=" + meOld.status);
    const me2 = await httpReq("GET", "/api/link-me", bearer(tok2));
    check("second token resolves", me2.status === 200, "status=" + me2.status);

    // --- re-provisioning rotates the secret and kills the live token ---
    const prov2 = await sendAndWait(muse.ws, { type: "app_link_provision" }, ["app_link_secret", "error"]);
    const secret2 = prov2.secret;
    check("re-provision returns a fresh secret", prov2.type === "app_link_secret" && !!secret2 && secret2 !== secret);
    check("old secret is dead after re-provision", isBadSecret(await appLinkReq(secret, undefined, "AppLinkMuse")));
    const meDead = await httpReq("GET", "/api/link-me", bearer(tok2));
    check("live app-link token revoked by re-provision", meDead.status === 401, "status=" + meDead.status);
    const f3 = await appLinkReq(secret2, undefined, "AppLinkMuse");
    check("new secret fetches successfully", f3.status === 200 && !!f3.json && !!f3.json.link_token, "status=" + f3.status);
  } finally {
    for (const ws of sockets) { try { ws.close(); } catch {} }
    child.kill();
    fixture.close();
    await sleep(300);
    if (linkBackup) fs.writeFileSync(LINK_FILE, linkBackup);
    else { try { fs.unlinkSync(LINK_FILE); } catch {} }
    if (appBackup) fs.writeFileSync(APP_LINKS_FILE, appBackup);
    else { try { fs.unlinkSync(APP_LINKS_FILE); } catch {} }
  }
  console.log(failures === 0 ? "PASS" : `${failures} FAILURES`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => { console.error("fatal", e); process.exit(1); });
