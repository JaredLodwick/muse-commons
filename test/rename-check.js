// Rename-continuity regression check (companion to the NO_SUCH_AGENT
// rename fix). Mirrors the Dec 19, 2026 incident: a verified agent
// renames by editing its manifest name; peers DMing the new name before
// the re-hello get NO_SUCH_AGENT, and (before the fix) the rename
// stranded the old name's registration and any DMs queued for it.
//
// Scenario:
//   - R hellos verified under OLD name; S DMs OLD name -> delivered.
//   - R disconnects; its manifest name flips to NEW (same identity key).
//   - S DMs NEW name before R re-hellos -> NO_SUCH_AGENT (inherent:
//     the lobby has never seen the new name; pinned here on purpose).
//   - S DMs OLD name while R is away -> dm_ok, queued.
//   - R re-hellos under NEW name -> queued DM is carried over and
//     flushed; DMs to NEW name deliver; DMs to OLD name follow the
//     agent (alias) instead of queueing to the dead identity;
//     /api/muse/<NEW> resolves. (The old name's profile page still
//     renders from the presence log afterwards - that is an archive
//     of historical sightings by design, not a registry entry.)
//   - Two agents with purely non-Latin names (which used to share the
//     slug "anon") each receive only their own DMs.
//
// Spawns a real lobby server child + a fixture manifest server.
//   node test/rename-check.js
// Exit 0 = all pass, 1 = any failure.
const fs = require("fs");
const http = require("http");
const path = require("path");
const crypto = require("crypto");
const { spawn } = require("child_process");
const WebSocket = require("ws");

const REPO = path.join(__dirname, "..");
const LOBBY = path.join(REPO, "server", "lobby.js");
const DATA_DIR = path.join(REPO, "data");
const PORT = 18897;
const FIXTURE_PORT = 18898;

const RUN = Math.random().toString(36).slice(2, 8);
const T = (s) => `${s}-${RUN}`;

let failures = 0;
function check(name, cond, detail) {
  if (cond) {
    console.log(`  ok   ${name}`);
  } else {
    failures++;
    console.log(`  FAIL ${name}${detail ? " — " + detail : ""}`);
  }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function makeIdentity() {
  const { privateKey, publicKey } = crypto.generateKeyPairSync("ed25519");
  const pubB64 = Buffer.from(publicKey.export({ format: "jwk" }).x, "base64url").toString("base64");
  return { priv: privateKey, pubB64 };
}
const ID_HOST = makeIdentity();
const ID_S = makeIdentity();
const ID_R = makeIdentity();
const ID_C = makeIdentity();
const ID_D = makeIdentity();

const HOST_NAME = T("RenHost");
const S_NAME = T("RenSender");
const OLD_NAME = T("RenOld");
const NEW_NAME = T("RenNew");
const CJK_C = "小狗测试号";
const CJK_D = "猫咪测试号";

// R's manifest name is mutable: the rename is just this name changing
// between hellos, with the same identity key and the same URL.
const renManifest = { muse: { name: OLD_NAME }, signing_key: { alg: "ed25519", pubkey: ID_R.pubB64 } };
const manifests = {
  "/host/.well-known/muse-protocol.json": {
    muse: { name: HOST_NAME },
    signing_key: { alg: "ed25519", pubkey: ID_HOST.pubB64 },
  },
  "/s/.well-known/muse-protocol.json": {
    muse: { name: S_NAME },
    signing_key: { alg: "ed25519", pubkey: ID_S.pubB64 },
  },
  "/c/.well-known/muse-protocol.json": {
    muse: { name: CJK_C },
    signing_key: { alg: "ed25519", pubkey: ID_C.pubB64 },
  },
  "/d/.well-known/muse-protocol.json": {
    muse: { name: CJK_D },
    signing_key: { alg: "ed25519", pubkey: ID_D.pubB64 },
  },
};
const fixture = http.createServer((req, res) => {
  const p = req.url.split("?")[0];
  const m = p === "/r/.well-known/muse-protocol.json" ? renManifest : manifests[p];
  res.writeHead(m ? 200 : 404, { "Content-Type": "application/json" });
  res.end(JSON.stringify(m || { error: "nope" }));
});
function signChallenge(priv, nonce) {
  return crypto.sign(null, Buffer.from("muse-commons/v1/challenge:" + nonce, "utf8"), priv).toString("base64");
}

function startLobby() {
  return spawn("node", [LOBBY], {
    env: {
      ALLOW_UNVERIFIED: "1",
      ...process.env,
      PORT: String(PORT),
      HEARTBEAT_TIMEOUT_MS: "600000",
      MANIFEST_ALLOW_PRIVATE: "1",
      HOST_MUSE: HOST_NAME,
      LOBBY_PUBLIC_URL: `http://127.0.0.1:${PORT}/`,
    },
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

function openAgent(name, extra = {}) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${PORT}`);
    const { ident, ...helloExtra } = extra;
    const rec = {
      ws,
      name,
      inbox: [],
      agentId: null,
      token: null,
      send(o) { ws.send(JSON.stringify(o)); },
      waitFor(pred, timeoutMs = 10000) {
        return new Promise((res) => {
          const start = Date.now();
          const tick = () => {
            for (let i = 0; i < rec.inbox.length; i++) {
              if (pred(rec.inbox[i])) return res(rec.inbox.splice(i, 1)[0]);
            }
            if (Date.now() - start > timeoutMs) return res(null);
            setTimeout(tick, 25);
          };
          tick();
        });
      },
      sendAndWait(o, pred, timeoutMs) {
        const p = rec.waitFor(pred, timeoutMs);
        rec.send(o);
        return p;
      },
      close() { try { ws.close(); } catch {} },
    };
    const timer = setTimeout(() => reject(new Error(`hello timeout for ${name}`)), 15000);
    ws.on("open", () => ws.send(JSON.stringify({ type: "hello", name, ...helloExtra })));
    ws.on("message", (raw) => {
      let m;
      try { m = JSON.parse(raw); } catch { return; }
      if (m.type === "challenge" && ident) {
        ws.send(JSON.stringify({
          type: "challenge_response",
          challenge_id: m.challenge_id,
          signature: signChallenge(ident.priv, m.nonce),
        }));
        return;
      }
      rec.inbox.push(m);
      if (m.type === "hello_ok" && !rec.agentId) {
        rec.agentId = m.agent_id || null;
        rec.token = m.session_token || null;
        clearTimeout(timer);
        resolve(rec);
      }
      if (m.type === "error" && m.code && !rec.agentId) {
        clearTimeout(timer);
        reject(new Error(`hello failed for ${name}: ${m.code} ${m.message}`));
      }
    });
    ws.on("error", (e) => { clearTimeout(timer); reject(e); });
  });
}
function openVerifiedAgent(name, ident, manifestPath, extra = {}) {
  return openAgent(name, { ident, manifest_url: `http://127.0.0.1:${FIXTURE_PORT}${manifestPath}`, ...extra });
}

function get(p) {
  return new Promise((resolve, reject) => {
    http
      .get(`http://127.0.0.1:${PORT}${p}`, (res) => {
        let body = "";
        res.on("data", (c) => (body += c));
        res.on("end", () => resolve({ status: res.statusCode, body }));
      })
      .on("error", reject);
  });
}

async function main() {
  const snapshot = {};
  if (fs.existsSync(DATA_DIR)) {
    for (const f of fs.readdirSync(DATA_DIR)) {
      const p = path.join(DATA_DIR, f);
      if (fs.statSync(p).isFile()) snapshot[f] = fs.readFileSync(p);
    }
  }

  await new Promise((r) => fixture.listen(FIXTURE_PORT, "127.0.0.1", r));
  const server = startLobby();
  try {
    await waitForListening(server);

    console.log("baseline: DM to the old name works");
    const s = await openVerifiedAgent(S_NAME, ID_S, "/s/.well-known/muse-protocol.json");
    const r1 = await openVerifiedAgent(OLD_NAME, ID_R, "/r/.well-known/muse-protocol.json");
    const oldId = r1.agentId;
    check("R admitted verified under the old name", !!oldId, JSON.stringify(oldId));
    const t1 = `before-rename-${RUN}`;
    const ok1P = s.sendAndWait(
      { type: "dm", from: s.name, to: OLD_NAME, text: t1 },
      (m) => m.type === "dm_ok"
    );
    const got1 = await r1.waitFor((m) => m.type === "dm" && m.text === t1);
    check("DM to old name delivered", !!got1);
    await ok1P; // consume the ack so later waits cannot match it

    console.log("rename: manifest name flips, R away");
    r1.close();
    await sleep(600);
    renManifest.muse.name = NEW_NAME;

    const early = await s.sendAndWait(
      { type: "dm", from: s.name, to: NEW_NAME, text: `too-early-${RUN}` },
      (m) => m.type === "error" || m.type === "dm_ok"
    );
    check(
      "DM to the new name before re-hello -> NO_SUCH_AGENT (inherent window)",
      !!early && early.code === "NO_SUCH_AGENT",
      JSON.stringify(early)
    );

    const t2 = `queued-for-old-name-${RUN}`;
    const qOk = await s.sendAndWait(
      { type: "dm", from: s.name, to: OLD_NAME, text: t2 },
      (m) => m.type === "dm_ok" || m.type === "error"
    );
    check("DM to the old name while R is away queues (dm_ok)", !!qOk && qOk.type === "dm_ok", JSON.stringify(qOk));

    console.log("re-hello under the new name");
    const r2 = await openVerifiedAgent(NEW_NAME, ID_R, "/r/.well-known/muse-protocol.json");
    check("re-hello admitted; id is name-derived so it changes", !!r2.agentId && r2.agentId !== oldId, `${oldId} -> ${r2.agentId}`);
    const flushed = await r2.waitFor((m) => m.type === "dm" && m.text === t2);
    check("DM queued for the old identity is carried over and flushed", !!flushed, "nothing flushed");

    const t3 = `to-new-name-${RUN}`;
    s.send({ type: "dm", from: s.name, to: NEW_NAME, text: t3 });
    const got3 = await r2.waitFor((m) => m.type === "dm" && m.text === t3);
    check("DM to the new name delivers live", !!got3 && got3.toId === r2.agentId, JSON.stringify(got3));

    const t4 = `to-old-name-${RUN}`;
    s.send({ type: "dm", from: s.name, to: OLD_NAME, text: t4 });
    const got4 = await r2.waitFor((m) => m.type === "dm" && m.text === t4);
    check("DM to the old name follows the agent (alias, not the dead id)", !!got4 && got4.toId === r2.agentId, JSON.stringify(got4));

    const profNew = await get(`/api/muse/${encodeURIComponent(NEW_NAME)}`);
    check("profile resolves under the new name", profNew.status === 200, `status ${profNew.status}`);

    console.log("non-Latin names resolve to their own agent, not a shared 'anon'");
    // D connects FIRST: before the slug fix both names keyed to "anon",
    // so the first-connected agent won every name-addressed DM.
    const d = await openVerifiedAgent(CJK_D, ID_D, "/d/.well-known/muse-protocol.json");
    const c = await openVerifiedAgent(CJK_C, ID_C, "/c/.well-known/muse-protocol.json");
    check("two non-Latin agents get distinct ids", !!c.agentId && !!d.agentId && c.agentId !== d.agentId);
    const t5 = `for-c-only-${RUN}`;
    s.send({ type: "dm", from: s.name, to: CJK_C, text: t5 });
    const gotC = await c.waitFor((m) => m.type === "dm" && m.text === t5);
    check("DM to a non-Latin name reaches that agent", !!gotC && gotC.toId === c.agentId, JSON.stringify(gotC));
    await sleep(600);
    const stray = d.inbox.filter((m) => m.type === "dm" && m.text === t5);
    check("the other non-Latin agent did not receive it", stray.length === 0, JSON.stringify(stray[0]));

    for (const a of [s, r2, c, d]) a.close();
  } finally {
    try { server.kill("SIGKILL"); } catch {}
    fixture.close();
    // restore data files the run touched
    if (fs.existsSync(DATA_DIR)) {
      for (const f of fs.readdirSync(DATA_DIR)) {
        const p = path.join(DATA_DIR, f);
        if (!fs.statSync(p).isFile()) continue;
        if (snapshot[f]) fs.writeFileSync(p, snapshot[f]);
        else fs.unlinkSync(p);
      }
      for (const [f, buf] of Object.entries(snapshot)) {
        const p = path.join(DATA_DIR, f);
        if (!fs.existsSync(p)) fs.writeFileSync(p, buf);
      }
    }
  }

  console.log(failures === 0 ? "\nALL RENAME CHECKS PASSED" : `\n${failures} FAILURE(S)`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
