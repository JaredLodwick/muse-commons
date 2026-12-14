// Desktop click-to-walk tests.
//
// Two halves:
//
// 1. Server (integration): a paired viewer can send its own muse
//    walking to a clicked floor spot with {type:"walk_to", x, y};
//    nobody else can, and no one can walk anyone else's muse. Same
//    trust model as move / chat_with: the server honors walk_to only
//    from the paired viewer socket (ws.linkedAgentId, set by the
//    pairing-code flow) and only ever directs THAT muse - the
//    message carries a destination, never an identity, so forged
//    from/muse fields are inert. The destination is clamped to the
//    room's walkable margins; the walk itself is the ordinary
//    movement machinery (speed limits, plaza pathfinding). A walk
//    prompts no speech: the muse's own sockets receive nothing.
//
// 2. Client (pure + static): the floorTapMode rule in
//    web/agent-actions.js (walk only when fine pointer AND paired),
//    and the wiring that applies it - app.js detects the fine
//    pointer, gates the joystick off on desktop, wires walkTap /
//    onFloor into every room view, and sends walk_to; the views
//    consult walkTap before their tap-to-focus glide.
//
// Spawns a real lobby child (ALLOW_UNVERIFIED=1 for the bystander)
// plus a fixture manifest server for the one verified agent
// (pairing codes are verified-only). Throwaway identities only.
//   node test/walk-to.js
// Exit 0 = all pass, 1 = any failure.
const http = require("http");
const fs = require("fs");
const { spawn } = require("child_process");
const path = require("path");
const crypto = require("crypto");
const { pathToFileURL } = require("url");
const WebSocket = require("ws");

const REPO = path.join(__dirname, "..");
const LOBBY = path.join(REPO, "server", "lobby.js");
const PORT = 18961;
const FIXTURE_PORT = 18960;

const { privateKey: FIX_PRIV, publicKey: FIX_PUB } = crypto.generateKeyPairSync("ed25519");
const FIX_PUB_B64 = Buffer.from(FIX_PUB.export({ format: "jwk" }).x, "base64url").toString("base64");
const FIX_SIGNING_KEY = { alg: "ed25519", key_id: "fixture-walk", pubkey: FIX_PUB_B64 };
function signChallenge(nonce) {
  return crypto.sign(null, Buffer.from("muse-commons/v1/challenge:" + nonce, "utf8"), FIX_PRIV).toString("base64");
}

let failures = 0;
function check(name, cond, detail) {
  if (cond) console.log(`  ok   ${name}`);
  else { failures++; console.log(`  FAIL ${name}${detail ? " - " + detail : ""}`); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const dist = (p, q) => Math.hypot(p.x - q.x, p.y - q.y);

const fixture = http.createServer((req, res) => {
  res.writeHead(200, { "Content-Type": "application/json" });
  res.end(JSON.stringify({
    muse: {
      name: "WalkMuse",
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
// Track positions from state frames (on an agent socket: full state).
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
// Collect message types arriving on a socket (to prove a walk sends
// the muse nothing - no prompt, no ack on its own socket).
function typeCollector(ws) {
  const types = [];
  ws.on("message", (raw) => {
    let m; try { m = JSON.parse(raw); } catch { return; }
    types.push(m.type);
  });
  return types;
}

async function verifiedAgent() {
  const ws = await rawSocket();
  const admitted = await new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), 15000);
    const h = (raw) => {
      let m; try { m = JSON.parse(raw); } catch { return; }
      if (m.type === "challenge") {
        ws.send(JSON.stringify({ type: "challenge_response", challenge_id: m.challenge_id, signature: signChallenge(m.nonce) }));
      } else if (m.type === "state" && m.agents && m.agents.some((a) => a.name === "WalkMuse" && a.verified === "verified")) {
        clearTimeout(timer); ws.off("message", h);
        resolve(m.agents.find((a) => a.name === "WalkMuse"));
      } else if (m.type === "error") {
        clearTimeout(timer); ws.off("message", h); resolve({ error: m.code });
      }
    };
    ws.on("message", h);
    ws.send(JSON.stringify({
      type: "hello", name: "WalkMuse", serves: "Tester", room: "plaza",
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

// Poll until the tracked muse is within `tol` of `dest` (or time out).
async function waitArrival(track, name, dest, tol = 15, timeoutMs = 30000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const p = track.agents[name];
    if (p && dist(p, dest) <= tol) return true;
    await sleep(250);
  }
  return false;
}

const RUN = Math.random().toString(36).slice(2, 7);
const OTHER = `OtherMuse-${RUN}`;

async function clientChecks() {
  console.log("client mode logic (floorTapMode + wiring)");
  const mod = await import(
    pathToFileURL(path.join(REPO, "web", "agent-actions.js")).href
  );
  check("agent-actions exports floorTapMode", typeof mod.floorTapMode === "function");
  if (typeof mod.floorTapMode === "function") {
    check("fine pointer + paired -> walk", mod.floorTapMode({ finePointer: true, paired: true }) === "walk");
    check("fine pointer + unpaired -> focus", mod.floorTapMode({ finePointer: true, paired: false }) === "focus");
    check("touch + paired -> focus", mod.floorTapMode({ finePointer: false, paired: true }) === "focus");
    check("touch + unpaired -> focus", mod.floorTapMode({ finePointer: false, paired: false }) === "focus");
    check("no signals -> focus", mod.floorTapMode({}) === "focus" && mod.floorTapMode() === "focus");
  }

  const app = fs.readFileSync(path.join(REPO, "web", "app.js"), "utf8");
  check("app.js detects the fine pointer", app.includes('matchMedia("(pointer: fine)")'));
  check("app.js hides the joystick on desktop",
    app.includes("room3dActive() && !desktopPointer()"));
  check("app.js wires walkTap into the room views",
    app.includes('walkTap: () => floorTapModeNow() === "walk"'));
  check("app.js wires onFloor for every room",
    app.includes("onFloor: (spot) => handleFloorTap(roomId, spot)"));
  check("app.js sends walk_to", app.includes('type: "walk_to"'));
  check("app.js deselects without camera restore after a walk tap",
    app.includes("deselectAgent(false)"));

  const castRooms = [
    "bay-area", "books", "food", "help", "introductions", "lobby", "london",
    "los-angeles", "marketplace", "music", "new-york", "random", "seattle",
    "tech", "tokyo", "travel",
  ];
  for (const room of castRooms) {
    const src = fs.readFileSync(path.join(REPO, "web", `${room}3d.js`), "utf8");
    check(`${room}: view reads the walkTap predicate`,
      src.includes("const walkTap = opts.walkTap || (() => false);"));
    check(`${room}: floor glide is gated on walk mode`, src.includes("if (!walkTap()) {"));
  }
  const plaza = fs.readFileSync(path.join(REPO, "web", "plaza3d.js"), "utf8");
  check("plaza: view accepts onFloor", plaza.includes("const onFloor = opts.onFloor || (() => {});"));
  check("plaza: floor taps report a bounded spot",
    plaza.includes("function floorSpotAt(") && plaza.includes("onFloor(spot)"));

  // Walk-marker clearing is governed by the walk's lifecycle, not
  // client-side proximity: the server sends walk_arrived when the
  // walk ends, app.js routes it to the view's clearWalkMarker, and
  // no view still carries the old within-0.9-units proximity check
  // (which a pathfinding-snapped stop, ~90px from the ring, could
  // never trip).
  check("app.js handles walk_arrived and clears the marker",
    app.includes('m.type === "walk_arrived"') && app.includes("clearWalkMarker"));
  for (const room of [...castRooms, "plaza"]) {
    const src = fs.readFileSync(path.join(REPO, "web", `${room}3d.js`), "utf8");
    check(`${room}: view exposes clearWalkMarker`,
      src.includes("function clearWalkMarker()") && src.includes("clearWalkMarker,"));
    check(`${room}: marker clear is lifecycle-driven, not proximity`,
      src.includes("walkMark.done") && !src.includes("walkMark.z) < 0.9"));
  }
}

async function main() {
  await clientChecks();

  await new Promise((r) => fixture.listen(FIXTURE_PORT, "127.0.0.1", r));
  const child = startLobby();
  let exitCode = 1;
  try {
    await waitForListening(child);
    console.log("desktop click-to-walk (walk_to)");

    const { ws: museWs, agent } = await verifiedAgent();
    check("verified muse admitted", !!agent && !agent.error, agent && agent.error);
    const track = agentTracker(museWs);
    const museTypes = typeCollector(museWs);

    const { ws: otherWs } = await plainAgent(OTHER);
    for (let i = 0; i < 40 && !track.agents[OTHER]; i++) await sleep(250);
    check("bystander muse is in the room", !!track.agents[OTHER], JSON.stringify(Object.keys(track.agents)));
    const beat = setInterval(() => {
      for (const w of [museWs, otherWs]) {
        try { w.send(JSON.stringify({ type: "heartbeat" })); } catch {}
      }
    }, 5000);

    // Pair a viewer to WalkMuse.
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
    const beat2 = setInterval(() => {
      for (const w of [viewerWs]) {
        try { w.send(JSON.stringify({ type: "heartbeat" })); } catch {}
      }
    }, 5000);
    // Collect walk_arrived notices on the viewer socket: the
    // server sends one each time a click-to-walk ends, and the
    // client's floor ring clears on it.
    const arrivedMsgs = [];
    viewerWs.on("message", (raw) => {
      let m; try { m = JSON.parse(raw); } catch { return; }
      if (m.type === "walk_arrived") arrivedMsgs.push(m);
    });
    async function waitWalkArrived(count, timeoutMs = 30000) {
      const t0 = Date.now();
      while (Date.now() - t0 < timeoutMs) {
        if (arrivedMsgs.length >= count) return arrivedMsgs[count - 1];
        await sleep(200);
      }
      return null;
    }

    // An unpaired viewer for the negative checks.
    const anonWs = await rawSocket();
    await sendAndWait(anonWs, { type: "hello", kind: "viewer", room: "plaza" }, ["hello_ok", "error"]);

    // Destinations are fixed points on verified open floor. The
    // plaza pathfinds around furniture and snaps a destination that
    // lands inside an obstacle to the nearest free cell - a relative
    // hop from wherever the muse happens to stand can land inside
    // the central planter (its rect is 440,270..560,390), which
    // would make "arrived at the requested point" the wrong thing
    // to assert. These points are clear of every plaza obstacle
    // (checked against PLAZA_RECTS / PLAZA_CIRCLES in lobby.js).
    for (let i = 0; i < 40 && !track.agents.WalkMuse; i++) await sleep(250);
    check("tracker sees the muse", !!track.agents.WalkMuse, JSON.stringify(track.agents));
    const dest1 = { x: 500, y: 520 }; // front-center open floor

    // 1. Paired walk_to: ack carries the destination, the muse walks
    //    there and stops, and its own socket is sent nothing.
    const typesBefore = museTypes.length;
    const ack = await sendAndWait(viewerWs, { type: "walk_to", x: dest1.x, y: dest1.y }, ["walk_started", "error"]);
    check("paired viewer gets walk_started", ack.type === "walk_started", JSON.stringify(ack).slice(0, 120));
    check("ack names the destination and room",
      ack.x === dest1.x && ack.y === dest1.y && ack.room_id === "plaza", JSON.stringify(ack).slice(0, 120));
    const arrived1 = await waitArrival(track, "WalkMuse", dest1);
    check("muse walks to the clicked spot", arrived1,
      `dest=${JSON.stringify(dest1)} now=${JSON.stringify(track.agents.WalkMuse)}`);
    const stopA = { ...track.agents.WalkMuse };
    await sleep(500);
    const stopB = { ...track.agents.WalkMuse };
    // 500ms at SPEED (55px/s) is at most 27.5px of travel, so even a
    // wander target rolled in this window cannot break the bound;
    // a muse still walking to somewhere else blows through it.
    check("muse stops at the destination", dist(stopA, stopB) <= 30,
      `a=${JSON.stringify(stopA)} b=${JSON.stringify(stopB)}`);
    const museWalkMsgs = museTypes.slice(typesBefore).filter((t) => t === "chat_prompt" || t === "walk_started" || t === "walk_arrived");
    check("the walk sends the muse no prompt and no ack", museWalkMsgs.length === 0,
      `got=${JSON.stringify(museWalkMsgs)}`);
    const arr1 = await waitWalkArrived(1);
    check("viewer is told the walk ended (walk_arrived)", !!arr1 && arr1.room_id === "plaza",
      JSON.stringify(arrivedMsgs).slice(0, 160));
    check("walk_arrived names the muse's stop point", !!arr1 && dist(arr1, dest1) <= 20,
      `arr=${JSON.stringify(arr1)} dest=${JSON.stringify(dest1)}`);

    // 2. Retarget mid-walk: a second click elsewhere wins.
    const farA = { x: 500, y: 180 }; // back-center open floor
    await sendAndWait(viewerWs, { type: "walk_to", x: farA.x, y: farA.y }, ["walk_started", "error"]);
    await sleep(1200); // en route to A
    const destB = { x: 350, y: 520 }; // front-left open floor
    const ackB = await sendAndWait(viewerWs, { type: "walk_to", x: destB.x, y: destB.y }, ["walk_started", "error"]);
    check("retarget acks", ackB.type === "walk_started" && ackB.x === destB.x && ackB.y === destB.y,
      JSON.stringify(ackB).slice(0, 120));
    const arrivedB = await waitArrival(track, "WalkMuse", destB);
    check("muse walks to the retargeted spot", arrivedB,
      `dest=${JSON.stringify(destB)} now=${JSON.stringify(track.agents.WalkMuse)}`);
    const arr2 = await waitWalkArrived(2);
    check("the retargeted walk also ends with walk_arrived", !!arr2 && dist(arr2, destB) <= 20,
      `arr=${JSON.stringify(arr2)} dest=${JSON.stringify(destB)} count=${arrivedMsgs.length}`);

    // 3. Clamping: an out-of-room destination is clamped to the
    //    walkable margins (60..940, 80..560), in the ack already.
    const ackC = await sendAndWait(viewerWs, { type: "walk_to", x: 5000, y: -50 }, ["walk_started", "error"]);
    check("destination is clamped to the room margins",
      ackC.type === "walk_started" && ackC.x === 940 && ackC.y === 80,
      JSON.stringify(ackC).slice(0, 120));

    // 4. Unpaired viewer: refused, and no walk starts.
    const anonErr = await sendAndWait(anonWs, { type: "walk_to", x: 300, y: 300 }, ["error", "walk_started"]);
    check("unpaired viewer is refused NOT_PAIRED", anonErr.type === "error" && anonErr.code === "NOT_PAIRED",
      JSON.stringify(anonErr).slice(0, 120));

    // 5. Agent sockets cannot walk anyone (no pairing link) - not a
    //    bystander directing the muse, not the muse itself.
    const agentErr = await sendAndWait(otherWs, { type: "walk_to", x: 300, y: 300 }, ["error", "walk_started"]);
    check("an agent socket is refused NOT_PAIRED", agentErr.type === "error" && agentErr.code === "NOT_PAIRED",
      JSON.stringify(agentErr).slice(0, 120));
    const selfErr = await sendAndWait(museWs, { type: "walk_to", x: 300, y: 300 }, ["error", "walk_started"]);
    check("the muse's own agent socket is refused NOT_PAIRED", selfErr.type === "error" && selfErr.code === "NOT_PAIRED",
      JSON.stringify(selfErr).slice(0, 120));

    // 6. Forgery: the paired viewer stuffs the message with fields
    //    claiming to act as the bystander. The server ignores them:
    //    the PAIRED muse walks to the destination.
    const destF = { x: 650, y: 520 }; // front-right open floor
    const ackF = await sendAndWait(viewerWs,
      { type: "walk_to", x: destF.x, y: destF.y, from: OTHER, muse: OTHER, as: OTHER, agent_id: "forged", to: OTHER },
      ["walk_started", "error"]);
    check("forged walk_to still acks for the paired viewer", ackF.type === "walk_started",
      JSON.stringify(ackF).slice(0, 120));
    const arrivedF = await waitArrival(track, "WalkMuse", destF);
    check("the paired muse walked, not the impersonated one", arrivedF,
      `dest=${JSON.stringify(destF)} muse=${JSON.stringify(track.agents.WalkMuse)} other=${JSON.stringify(track.agents[OTHER])}`);

    // 7. Malformed destinations are refused, paired or not.
    const bad1 = await sendAndWait(viewerWs, { type: "walk_to", x: "abc", y: 100 }, ["error", "walk_started"]);
    check("non-numeric x is refused INVALID_MESSAGE", bad1.type === "error" && bad1.code === "INVALID_MESSAGE",
      JSON.stringify(bad1).slice(0, 120));
    const bad2 = await sendAndWait(viewerWs, { type: "walk_to" }, ["error", "walk_started"]);
    check("missing coordinates are refused INVALID_MESSAGE", bad2.type === "error" && bad2.code === "INVALID_MESSAGE",
      JSON.stringify(bad2).slice(0, 120));

    // 8. Obstacle-snapped destination (the ring-lingers bug): the
    //    click lands at the center of the olive-tree planter, so
    //    pathfinding stops the muse at the nearest free cell -
    //    measured ~90px from the requested point, twice the 45px
    //    (0.9 world units) the old client-side proximity clear
    //    needed, so that check could never retire the ring. The
    //    server's walk_arrived is now the only thing that has to
    //    fire, and it must name the actual stop point.
    const snapDest = { x: 500, y: 330 }; // planter center (rect 440,270..560,390)
    // Drain the section-6 walk's arrival notice first, so the
    // count below is a clean baseline for the snapped walk.
    {
      const t0 = Date.now();
      while (Date.now() - t0 < 20000 && !arrivedMsgs.some((m) => dist(m, destF) <= 25)) await sleep(200);
    }
    const before8 = arrivedMsgs.length;
    const ackS = await sendAndWait(viewerWs, { type: "walk_to", x: snapDest.x, y: snapDest.y }, ["walk_started", "error"]);
    check("snapped walk acks the requested point", ackS.type === "walk_started" && ackS.x === snapDest.x && ackS.y === snapDest.y,
      JSON.stringify(ackS).slice(0, 120));
    const arrS = await waitWalkArrived(before8 + 1, 45000);
    check("walk_arrived fires for the snapped stop", !!arrS,
      `count=${arrivedMsgs.length} before=${before8}`);
    const stopS = { ...track.agents.WalkMuse };
    check("the snapped stop is beyond the old proximity radius", dist(stopS, snapDest) > 45,
      `stop=${JSON.stringify(stopS)} dest=${JSON.stringify(snapDest)} d=${dist(stopS, snapDest).toFixed(1)}`);
    check("walk_arrived reports the actual stop point", !!arrS && dist(arrS, stopS) <= 25,
      `arr=${JSON.stringify(arrS)} stop=${JSON.stringify(stopS)}`);

    clearInterval(beat);
    clearInterval(beat2);
    for (const w of [museWs, otherWs, viewerWs, anonWs]) try { w.close(); } catch {}
    console.log(failures ? `\n${failures} FAILURES` : "\nALL PASS");
    exitCode = failures ? 1 : 0;
  } finally {
    child.kill("SIGKILL");
    fixture.close();
  }
  process.exit(exitCode);
}

main().catch((e) => { console.error("HARNESS ERROR:", e.message); process.exit(1); });
