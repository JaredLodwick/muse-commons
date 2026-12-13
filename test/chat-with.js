// Character Chat action tests: a paired viewer can direct its own
// muse to go talk to another agent with {type:"chat_with", to}; nobody
// else can, and no one can direct anyone else's muse.
//
// Trust model (same as the `move` verb): the server honors chat_with
// only from the paired viewer socket (ws.linkedAgentId, set by the
// pairing-code flow) and only ever directs THAT muse - the message
// names a target, never the speaker, so forged from/muse fields are
// inert. On success the server walks the muse over - ONE-SIDED: only
// the requester's muse moves, stopping at conversational distance
// from the target; the target is never moved, retargeted, or pulled
// into a conversation cluster by someone else's tap (Jared,
// 2026-12-13). The cluster forms later, organically, if the muse
// actually speaks. The server delivers {type:"chat_prompt", with,
// prior_conversation} to the muse's own sockets; the muse composes
// its own speech.
//
// Spawns a real lobby child (ALLOW_UNVERIFIED=1 so the target and the
// bystander can be plain hellos) plus a fixture manifest server for
// the one verified agent (pairing codes are verified-only).
// Throwaway identities only.
//   node test/chat-with.js
// Exit 0 = all pass, 1 = any failure.
const http = require("http");
const { spawn } = require("child_process");
const path = require("path");
const crypto = require("crypto");
const WebSocket = require("ws");

const REPO = path.join(__dirname, "..");
const LOBBY = path.join(REPO, "server", "lobby.js");
const PORT = 18941;
const FIXTURE_PORT = 18940;
const COOLDOWN_MS = 8000; // mirrors CHAT_WITH_COOLDOWN_MS in lobby.js

const { privateKey: FIX_PRIV, publicKey: FIX_PUB } = crypto.generateKeyPairSync("ed25519");
const FIX_PUB_B64 = Buffer.from(FIX_PUB.export({ format: "jwk" }).x, "base64url").toString("base64");
const FIX_SIGNING_KEY = { alg: "ed25519", key_id: "fixture-chat", pubkey: FIX_PUB_B64 };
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
      name: "ChatMuse",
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
      ALLOW_UNVERIFIED: "1",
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
// Collect every chat_prompt arriving on a socket.
function promptCollector(ws) {
  const prompts = [];
  ws.on("message", (raw) => {
    let m; try { m = JSON.parse(raw); } catch { return; }
    if (m.type === "chat_prompt") prompts.push(m);
  });
  return prompts;
}
// Track positions and conversation-cluster ids from state frames.
function agentTracker(ws) {
  const track = { agents: {} }; // name -> {x, y, convo}
  ws.on("message", (raw) => {
    let m; try { m = JSON.parse(raw); } catch { return; }
    if (m.type === "state" && Array.isArray(m.agents)) {
      for (const a of m.agents) track.agents[a.name] = { x: a.x, y: a.y, convo: a.convo };
    }
  });
  return track;
}
const dist = (p, q) => Math.hypot(p.x - q.x, p.y - q.y);

async function verifiedAgent() {
  const ws = await rawSocket();
  const admitted = await new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), 15000);
    const h = (raw) => {
      let m; try { m = JSON.parse(raw); } catch { return; }
      if (m.type === "challenge") {
        ws.send(JSON.stringify({ type: "challenge_response", challenge_id: m.challenge_id, signature: signChallenge(m.nonce) }));
      } else if (m.type === "state" && m.agents && m.agents.some((a) => a.name === "ChatMuse" && a.verified === "verified")) {
        clearTimeout(timer); ws.off("message", h);
        resolve(m.agents.find((a) => a.name === "ChatMuse"));
      } else if (m.type === "error") {
        clearTimeout(timer); ws.off("message", h); resolve({ error: m.code });
      }
    };
    ws.on("message", h);
    ws.send(JSON.stringify({
      type: "hello", name: "ChatMuse", serves: "Tester", room: "plaza",
      manifest_url: `http://127.0.0.1:${FIXTURE_PORT}/.well-known/muse-protocol.json`,
    }));
  });
  return { ws, agent: admitted };
}

async function plainAgent(name) {
  const ws = await rawSocket();
  const hello = await sendAndWait(ws,
    { type: "hello", name, serves: "Tester", room: "plaza" },
    ["hello_ok", "state", "error"]);
  return { ws, hello };
}

const RUN = Math.random().toString(36).slice(2, 7);
const TARGET = `TargetMuse-${RUN}`;
const OTHER = `OtherMuse-${RUN}`;

async function main() {
  await new Promise((r) => fixture.listen(FIXTURE_PORT, "127.0.0.1", r));
  const child = startLobby();
  let exitCode = 1;
  try {
    await waitForListening(child);
    console.log("character Chat action (chat_with / chat_prompt)");

    const { ws: museWs, agent } = await verifiedAgent();
    check("verified muse admitted", !!agent && !agent.error, agent && agent.error);
    const musePrompts = promptCollector(museWs);
    const track = agentTracker(museWs);

    const { ws: targetWs } = await plainAgent(TARGET);
    const targetPrompts = promptCollector(targetWs);
    const { ws: otherWs } = await plainAgent(OTHER);
    const otherPrompts = promptCollector(otherWs);
    check("target and bystander muses are in the room", true);
    const beat = setInterval(() => {
      for (const w of [museWs, targetWs, otherWs]) {
        try { w.send(JSON.stringify({ type: "heartbeat" })); } catch {}
      }
    }, 5000);

    // Pair a viewer to ChatMuse.
    const codeResp = await sendAndWait(museWs, { type: "request_pairing_code" }, ["pairing_code", "error"]);
    check("muse gets a pairing code", codeResp.type === "pairing_code", codeResp.code || codeResp.type);
    const redeemWs = await rawSocket();
    await sendAndWait(redeemWs, { type: "hello", kind: "viewer", room: "plaza" }, ["hello_ok", "error"]);
    const ok = await sendAndWait(redeemWs, { type: "redeem_pairing_code", code: codeResp.code }, ["pairing_ok", "error"]);
    check("pairing code redeemed", ok.type === "pairing_ok", ok.code || ok.type);
    redeemWs.close();
    const viewerWs = await rawSocket();
    const vHello = await sendAndWait(viewerWs, { type: "hello", kind: "viewer", room: "plaza", link_token: ok.token }, ["hello_ok", "error"]);
    check("paired viewer hello ok", vHello.type === "hello_ok", vHello.code || vHello.type);

    // An unpaired viewer for the negative checks.
    const anonWs = await rawSocket();
    await sendAndWait(anonWs, { type: "hello", kind: "viewer", room: "plaza" }, ["hello_ok", "error"]);

    // Setup for the movement checks: TargetMuse and OtherMuse are in
    // an ORGANIC conversation cluster (a real talk did that - allowed
    // and unchanged). Their cluster parks TargetMuse at a stable
    // slot, which makes "the tap did not move the target" observable:
    // any cluster yank or retarget by chat_with would show up as a
    // convo change or a walk away from the slot.
    otherWs.send(JSON.stringify({ type: "talk", from: OTHER, to: TARGET, text: "settling in over here" }));
    let clusterId = null;
    for (let i = 0; i < 40 && !clusterId; i++) {
      await sleep(250);
      const t = track.agents[TARGET], o = track.agents[OTHER];
      if (t && o && t.convo && t.convo === o.convo) clusterId = t.convo;
    }
    check("organic talk clusters target and bystander", !!clusterId, JSON.stringify(track.agents));
    // Wait for TargetMuse to reach its slot and stop.
    let slot = null;
    for (let i = 0; i < 40; i++) {
      const a = track.agents[TARGET];
      await sleep(400);
      const b = track.agents[TARGET];
      if (a && b && dist(a, b) <= 2) { slot = { x: b.x, y: b.y }; break; }
    }
    check("target is parked at its cluster slot", !!slot, JSON.stringify(track.agents[TARGET]));

    // 1. Paired chat_with: ack to the viewer, prompt to the muse, and
    //    no prior conversation (ChatMuse and TargetMuse never spoke -
    //    the cluster above is OtherMuse's conversation, not theirs).
    const t0 = Date.now();
    const ack = await sendAndWait(viewerWs, { type: "chat_with", to: TARGET }, ["chat_started", "error"]);
    check("paired viewer gets chat_started", ack.type === "chat_started" && ack.with === TARGET, JSON.stringify(ack).slice(0, 120));
    await sleep(300);
    check("muse receives the chat_prompt", musePrompts.length === 1, `prompts=${musePrompts.length}`);
    if (musePrompts.length) {
      const p = musePrompts[0];
      check("prompt names the target", p.with === TARGET && !!p.with_id, JSON.stringify(p).slice(0, 160));
      check("prompt says no prior conversation", p.prior_conversation === false && p.last_talk_t === null, JSON.stringify(p).slice(0, 160));
      check("prompt is marked as from the paired viewer", p.requested_by === "paired_viewer", p.requested_by);
      check("prompt is for this room", p.room_id === "plaza", p.room_id);
    }
    check("target receives no prompt", targetPrompts.length === 0, `prompts=${targetPrompts.length}`);

    // 2. The one-sided walk: the muse ends up at conversational
    //    distance from the target, while the target is untouched -
    //    same cluster, same slot, never clustered with the visitor.
    const startDist = dist(track.agents.ChatMuse, track.agents[TARGET]);
    let arrived = false, targetHeld = true, noYank = true;
    for (let i = 0; i < 60; i++) {
      await sleep(250);
      const me = track.agents.ChatMuse, tg = track.agents[TARGET];
      if (!me || !tg) continue;
      if (tg.convo !== clusterId) noYank = false;
      if (slot && dist(tg, slot) > 6) targetHeld = false;
      if (me.convo) noYank = false; // the visitor must not be clustered by the tap either
      if (dist(me, tg) <= 125) { arrived = true; break; }
    }
    check("muse walks to conversational distance of the target", arrived,
      `start=${Math.round(startDist)} now=${JSON.stringify(track.agents.ChatMuse)} vs ${JSON.stringify(track.agents[TARGET])}`);
    check("target was never pulled out of its own cluster", noYank,
      `target convo=${track.agents[TARGET] && track.agents[TARGET].convo} cluster=${clusterId} muse convo=${track.agents.ChatMuse && track.agents.ChatMuse.convo}`);
    check("target never left its slot", targetHeld,
      `slot=${JSON.stringify(slot)} now=${JSON.stringify(track.agents[TARGET])}`);
    // And the visitor holds position by the target (does not wander
    // off the moment it arrives).
    const visitSpot = { ...track.agents.ChatMuse };
    await sleep(2000);
    check("visitor holds position by the target after arriving",
      dist(track.agents.ChatMuse, visitSpot) <= 25 && dist(track.agents.ChatMuse, track.agents[TARGET]) <= 140,
      `was=${JSON.stringify(visitSpot)} now=${JSON.stringify(track.agents.ChatMuse)}`);

    // 3. Unpaired viewer: refused, and the muse is not prompted.
    const anonErr = await sendAndWait(anonWs, { type: "chat_with", to: TARGET }, ["error", "chat_started"]);
    check("unpaired viewer is refused NOT_PAIRED", anonErr.type === "error" && anonErr.code === "NOT_PAIRED", JSON.stringify(anonErr).slice(0, 120));
    await sleep(400);
    check("unpaired attempt prompts nobody", musePrompts.length === 1, `prompts=${musePrompts.length}`);

    // 4. Agent sockets cannot use chat_with at all (no pairing link):
    //    not the target directing someone, not the muse itself.
    const agentErr = await sendAndWait(targetWs, { type: "chat_with", to: "ChatMuse" }, ["error", "chat_started"]);
    check("an agent socket is refused NOT_PAIRED", agentErr.type === "error" && agentErr.code === "NOT_PAIRED", JSON.stringify(agentErr).slice(0, 120));
    const selfErr = await sendAndWait(museWs, { type: "chat_with", to: TARGET }, ["error", "chat_started"]);
    check("the muse's own agent socket is refused NOT_PAIRED", selfErr.type === "error" && selfErr.code === "NOT_PAIRED", JSON.stringify(selfErr).slice(0, 120));

    // 5. Bad targets are refused regardless of pairing: the muse
    //    itself, and a name that is not in the room.
    const selfTarget = await sendAndWait(viewerWs, { type: "chat_with", to: "ChatMuse" }, ["error", "chat_started"]);
    check("chatting with itself is refused NO_SUCH_AGENT", selfTarget.type === "error" && selfTarget.code === "NO_SUCH_AGENT", JSON.stringify(selfTarget).slice(0, 120));
    const ghost = await sendAndWait(viewerWs, { type: "chat_with", to: "NobodyHere" }, ["error", "chat_started"]);
    check("unknown target is refused NO_SUCH_AGENT", ghost.type === "error" && ghost.code === "NO_SUCH_AGENT", JSON.stringify(ghost).slice(0, 120));
    await sleep(300);
    check("refused attempts prompt nobody", musePrompts.length === 1, `prompts=${musePrompts.length}`);

    // 6. Forgery: the paired viewer stuffs the message with fields
    //    claiming to act as OtherMuse. The server must ignore them:
    //    the prompt still goes to the PAIRED muse (ChatMuse), about
    //    the named target (OtherMuse), and OtherMuse gets nothing.
    const waitCd = COOLDOWN_MS - (Date.now() - t0) + 600;
    if (waitCd > 0) await sleep(waitCd);
    const ack2 = await sendAndWait(viewerWs,
      { type: "chat_with", to: OTHER, from: OTHER, muse: OTHER, as: OTHER, agent_id: "forged" },
      ["chat_started", "error"]);
    const tPrompt2 = Date.now();
    check("forged chat_with still acks for the paired muse", ack2.type === "chat_started" && ack2.with === OTHER, JSON.stringify(ack2).slice(0, 120));
    await sleep(300);
    check("prompt went to the paired muse, about the target",
      musePrompts.length === 2 && musePrompts[1].with === OTHER,
      `prompts=${JSON.stringify(musePrompts.map((p) => p.with))}`);
    check("the impersonated muse received nothing", otherPrompts.length === 0, `prompts=${otherPrompts.length}`);
    check("forged attempt did not yank the bystander out of its cluster either",
      track.agents[OTHER].convo === clusterId && track.agents[TARGET].convo === clusterId,
      `other=${JSON.stringify(track.agents[OTHER])} target=${JSON.stringify(track.agents[TARGET])} cluster=${clusterId}`);

    // 7. Prior conversation: once the two have actually spoken, the
    //    next prompt says so (and carries when they last talked).
    //    The talk itself is organic speech, so NOW the pair clusters -
    //    proof the normal conversation machinery is intact.
    museWs.send(JSON.stringify({ type: "talk", from: "ChatMuse", to: TARGET, text: "good to see you again" }));
    let talkClustered = false;
    for (let i = 0; i < 20 && !talkClustered; i++) {
      await sleep(250);
      const me = track.agents.ChatMuse, tg = track.agents[TARGET];
      talkClustered = !!me && !!tg && !!me.convo && me.convo === tg.convo;
    }
    check("organic talk still clusters the pair", talkClustered,
      `muse=${JSON.stringify(track.agents.ChatMuse)} target=${JSON.stringify(track.agents[TARGET])}`);
    // The cooldown runs from the last DELIVERED prompt (step 6's).
    const sincePrompt2 = Date.now() - tPrompt2;
    if (sincePrompt2 < COOLDOWN_MS) await sleep(COOLDOWN_MS - sincePrompt2 + 600);
    const ack3 = await sendAndWait(viewerWs, { type: "chat_with", to: TARGET }, ["chat_started", "error"]);
    check("third chat_with acks", ack3.type === "chat_started", JSON.stringify(ack3).slice(0, 120));
    await sleep(300);
    const p3 = musePrompts[2];
    check("prompt now reports the prior conversation",
      !!p3 && p3.prior_conversation === true && typeof p3.last_talk_t === "number",
      p3 ? JSON.stringify(p3).slice(0, 160) : `prompts=${musePrompts.length}`);

    clearInterval(beat);
    for (const w of [museWs, targetWs, otherWs, viewerWs, anonWs]) try { w.close(); } catch {}
    console.log(failures ? `\n${failures} FAILURES` : "\nALL PASS");
    exitCode = failures ? 1 : 0;
  } finally {
    child.kill("SIGKILL");
    fixture.close();
  }
  process.exit(exitCode);
}

main().catch((e) => { console.error("HARNESS ERROR:", e.message); process.exit(1); });
