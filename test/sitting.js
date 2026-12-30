// Chair-sitting tests (seat system, Jared 2026-12-30).
//
// Coverage:
// 1. Registry (via GET /api/seats): every registered seat in the
//    three furniture rooms is reachable on its room's nav grid (the
//    server's own BFS check), booth groups have exactly 4 seats
//    (2 bench + 2 chairs), and the Lobby registry totals the 97
//    seats the view itself counts. The room state payload carries
//    the same seat list (clients never hardcode seats).
// 2. Sit flow: {type:"sit", seat} walks the muse to the chair and
//    the claim lands on arrival (position == seat point, sitting
//    set in state); {type:"sit", table} takes the nearest free
//    seat; a taken seat is a SEAT_TAKEN error, never a teleport.
//    A booth bench seat - deep inside its furniture footprint -
//    exercises the final slide into the chair.
// 3. Conversation integration: two seated tablemates form a table
//    session and neither is moved by talk/layout; a standing
//    talker walks to the seated agent's table while the seated
//    agent stays put.
// 4. Table sessions (GET /api/table-sessions + the durable JSONL):
//    opens at 2 seated at one table, counts the tablemates'
//    messages, closes with endedAt + durationMs when fewer than 2
//    remain seated; stand releases the seat.
//
// Spawns a real lobby child with ALLOW_UNVERIFIED=1 and plain
// hellos; throwaway identities only.
//   node test/sitting.js
// Exit 0 = all pass, 1 = any failure.
const http = require("http");
const fs = require("fs");
const { spawn } = require("child_process");
const path = require("path");
const WebSocket = require("ws");

const REPO = path.join(__dirname, "..");
const LOBBY = path.join(REPO, "server", "lobby.js");
const PORT = 18973;

let failures = 0;
function check(name, cond, detail) {
  if (cond) console.log(`  ok   ${name}`);
  else { failures++; console.log(`  FAIL ${name}${detail ? " - " + detail : ""}`); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const dist = (p, q) => Math.hypot(p.x - q.x, p.y - q.y);

function startLobby() {
  return spawn("node", [LOBBY], {
    env: {
      ...process.env,
      PORT: String(PORT),
      ALLOW_UNVERIFIED: "1",
      LOBBY_PUBLIC_URL: `http://127.0.0.1:${PORT}/`,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
}
function waitForListening(child) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("server did not start")), 15000);
    let out = "";
    child.stdout.on("data", (d) => {
      out += d.toString();
      if (out.includes("listening")) { clearTimeout(timer); resolve(); }
    });
    child.on("exit", (c) => { clearTimeout(timer); reject(new Error(`server exited ${c}: ${out}`)); });
  });
}
function getJson(p) {
  return new Promise((resolve, reject) => {
    http.get(`http://127.0.0.1:${PORT}${p}`, (res) => {
      let body = "";
      res.on("data", (d) => (body += d));
      res.on("end", () => { try { resolve(JSON.parse(body)); } catch (e) { reject(e); } });
    }).on("error", reject);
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
// Track agents + seats from state and state_delta frames.
function tracker(ws) {
  const t = { agents: {}, seats: null };
  ws.on("message", (raw) => {
    let m; try { m = JSON.parse(raw); } catch { return; }
    if (m.type === "state") {
      t.agents = {};
      for (const a of m.agents || []) t.agents[a.name] = a;
      if (m.seats) t.seats = m.seats;
    } else if (m.type === "state_delta") {
      for (const a of m.agents_changed || []) t.agents[a.name] = a;
      for (const id of m.agents_left || []) {
        for (const n of Object.keys(t.agents)) if (t.agents[n].id === id) delete t.agents[n];
      }
      if (m.seats) t.seats = m.seats;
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

const RUN = Math.random().toString(36).slice(2, 7);
const A = `SitA-${RUN}`, B = `SitB-${RUN}`, C = `SitC-${RUN}`, D = `SitD-${RUN}`,
  E = `SitE-${RUN}`, F = `SitF-${RUN}`, G = `SitG-${RUN}`, H = `SitH-${RUN}`;

async function plainAgent(name, room) {
  const ws = await rawSocket();
  const t = tracker(ws);
  const hello = await sendAndWait(ws,
    { type: "hello", name, serves: "Tester", room },
    ["hello_ok", "state", "error"]);
  return { ws, t, hello };
}

async function main() {
  const child = startLobby();
  const sockets = [];
  let exitCode = 1;
  try {
    await waitForListening(child);
    console.log("chair sitting (seat registry, sit/stand, table sessions)");

    // --- 1. registry shape + reachability ---
    for (const room of ["plaza", "tokyo", "lobby"]) {
      const d = await getJson(`/api/seats?room=${room}`);
      check(`${room}: seats registered`, d.seats.length > 50, `${d.seats.length}`);
      check(`${room}: every seat reachable`, d.seats.every((s) => s.reachable),
        d.seats.filter((s) => !s.reachable).map((s) => s.id).join(","));
      check(`${room}: every seat has a table + valid face`,
        d.seats.every((s) => s.table && s.face >= 0 && s.face < 360));
      const booths = d.tables.filter((t) => t.label === "a booth");
      check(`${room}: booth groups have exactly 4 seats`,
        booths.every((t) => t.seats === 4), booths.map((t) => `${t.id}:${t.seats}`).join(","));
      if (room === "lobby") check("lobby: 97 seats (the view's own tally)", d.seats.length === 97, `${d.seats.length}`);
    }
    const plazaSeats = await getJson(`/api/seats?room=plaza`);
    const seatById = new Map(plazaSeats.seats.map((s) => [s.id, s]));

    // --- 2. sit flow at the olive-tree benches (room center) ---
    const aA = await plainAgent(A, "plaza"); sockets.push(aA.ws);
    const aB = await plainAgent(B, "plaza"); sockets.push(aB.ws);
    check("state payload carries the seat list",
      await waitFor(() => Array.isArray(aA.t.seats) && aA.t.seats.length === plazaSeats.seats.length, "state seats", 10000));
    const beat = setInterval(() => {
      for (const w of sockets) { try { w.send(JSON.stringify({ type: "heartbeat" })); } catch {} }
    }, 4000);

    const s1 = seatById.get("plaza-olive-1"), s2 = seatById.get("plaza-olive-2");
    aA.ws.send(JSON.stringify({ type: "sit", seat: "plaza-olive-1" }));
    aB.ws.send(JSON.stringify({ type: "sit", seat: "plaza-olive-2" }));
    check("A seated on arrival", await waitFor(() => aA.t.agents[A] && aA.t.agents[A].sitting === "plaza-olive-1", "A seated"));
    check("B seated on arrival", await waitFor(() => aB.t.agents[B] && aB.t.agents[B].sitting === "plaza-olive-2", "B seated"));
    check("A is exactly at the seat point",
      aA.t.agents[A] && Math.abs(aA.t.agents[A].x - s1.x) <= 1 && Math.abs(aA.t.agents[A].y - s1.y) <= 1,
      aA.t.agents[A] && `${aA.t.agents[A].x},${aA.t.agents[A].y} vs ${s1.x},${s1.y}`);
    check("seat shows occupied in /api/seats", (await getJson(`/api/seats?room=plaza`)).seats.find((s) => s.id === "plaza-olive-1").occupiedBy === A);

    // --- 3. table session + conversation integration ---
    let sess = (await getJson(`/api/table-sessions`)).sessions.find((s) => s.table === "plaza-olive" && !s.endedAt);
    check("table session opened at 2 seated", !!sess && sess.participants.includes(A) && sess.participants.includes(B),
      JSON.stringify(sess && sess.participants));
    const posA = { ...aA.t.agents[A] }, posB = { ...aB.t.agents[B] };
    aA.ws.send(JSON.stringify({ type: "talk", from: A, to: B, text: `lovely bench, this ${RUN}` }));
    await sleep(1600);
    check("seated tablemates are not moved by talk",
      aA.t.agents[A].x === posA.x && aA.t.agents[A].y === posA.y && aB.t.agents[B].x === posB.x && aB.t.agents[B].y === posB.y);
    sess = (await getJson(`/api/table-sessions`)).sessions.find((s) => s.table === "plaza-olive" && !s.endedAt);
    check("table session counted the tablemates' message", !!sess && sess.messageCount >= 1, sess && `count=${sess.messageCount}`);

    // Standing talker walks to the table; the seated do not move.
    const aC = await plainAgent(C, "plaza"); sockets.push(aC.ws);
    await sleep(300);
    const cStart = { ...aC.t.agents[C] };
    const dStart = dist(cStart, posA);
    aC.ws.send(JSON.stringify({ type: "talk", from: C, to: A, text: `mind if I join you ${RUN}` }));
    check("standing talker walked to the seated agent's table",
      await waitFor(() => aC.t.agents[C] && dist(aC.t.agents[C], posA) < 150 && dist(aC.t.agents[C], posA) < dStart, "C approached", 45000));
    check("seated agent still has not moved",
      aA.t.agents[A].x === posA.x && aA.t.agents[A].y === posA.y);
    check("standing talker did not get seated by talking", !aC.t.agents[C].sitting);

    // --- taken seat + sit-by-table ---
    const aD = await plainAgent(D, "plaza"); sockets.push(aD.ws);
    const taken = await sendAndWait(aD.ws, { type: "sit", seat: "plaza-olive-1" }, ["error", "sit_started"]);
    check("sitting in a taken seat is SEAT_TAKEN", taken.type === "error" && taken.code === "SEAT_TAKEN", taken.code || taken.type);
    const aE = await plainAgent(E, "plaza"); sockets.push(aE.ws);
    const byTable = await sendAndWait(aE.ws, { type: "sit", table: "plaza-olive" }, ["error", "sit_started"]);
    check("sit by table claims a free seat at it",
      byTable.type === "sit_started" && byTable.table === "plaza-olive" && byTable.seat !== "plaza-olive-1" && byTable.seat !== "plaza-olive-2",
      JSON.stringify(byTable));
    check("E seated via table request", await waitFor(() => aE.t.agents[E] && aE.t.agents[E].sitting === byTable.seat, "E seated"));

    // --- stand releases; session closes below 2 ---
    aA.ws.send(JSON.stringify({ type: "stand" }));
    check("stand releases the seat", await waitFor(() => aA.t.agents[A] && !aA.t.agents[A].sitting, "A stood", 20000));
    check("seat free again in /api/seats",
      (await getJson(`/api/seats?room=plaza`)).seats.find((s) => s.id === "plaza-olive-1").occupiedBy === null);
    aB.ws.send(JSON.stringify({ type: "stand" }));
    await waitFor(() => aB.t.agents[B] && !aB.t.agents[B].sitting, "B stood", 20000);
    const closed = (await getJson(`/api/table-sessions`)).sessions.find(
      (s) => s.table === "plaza-olive" && s.endedAt && s.participants.includes(A) && s.participants.includes(B));
    check("session closed with endedAt + duration + counted messages",
      !!closed && closed.durationMs > 0 && closed.messageCount >= 1, JSON.stringify(closed));
    const jsonl = fs.readFileSync(path.join(REPO, "data", "table-sessions.jsonl"), "utf8");
    check("closed session is in the durable JSONL log",
      jsonl.split("\n").some((l) => l.includes("plaza-olive") && l.includes(A) && l.includes(B)));

    // --- booth bench seat: the final slide into a deep footprint ---
    const aH = await plainAgent(H, "plaza"); sockets.push(aH.ws);
    const boothSeat = seatById.get("plaza-booth-r1-1-1"); // a bench slot, deep in the footprint
    aH.ws.send(JSON.stringify({ type: "sit", seat: "plaza-booth-r1-1-1" }));
    check("booth bench seat reached (final slide)", await waitFor(() => aH.t.agents[H] && aH.t.agents[H].sitting === "plaza-booth-r1-1-1", "H seated", 60000));
    check("H is exactly at the booth seat point",
      aH.t.agents[H] && Math.abs(aH.t.agents[H].x - boothSeat.x) <= 1 && Math.abs(aH.t.agents[H].y - boothSeat.y) <= 1,
      aH.t.agents[H] && `${aH.t.agents[H].x},${aH.t.agents[H].y} vs ${boothSeat.x},${boothSeat.y}`);

    // --- spot checks: tokyo stool + lobby tea chair ---
    const aF = await plainAgent(F, "tokyo"); sockets.push(aF.ws);
    aF.ws.send(JSON.stringify({ type: "sit", seat: "tokyo-ramen-1" }));
    check("tokyo ramen stool sit", await waitFor(() => aF.t.agents[F] && aF.t.agents[F].sitting === "tokyo-ramen-1", "F seated", 60000));
    const aG = await plainAgent(G, "lobby"); sockets.push(aG.ws);
    aG.ws.send(JSON.stringify({ type: "sit", seat: "lobby-tea-1" }));
    check("lobby tea-table sit", await waitFor(() => aG.t.agents[G] && aG.t.agents[G].sitting === "lobby-tea-1", "G seated", 60000));

    clearInterval(beat);
    exitCode = failures ? 1 : 0;
  } catch (e) {
    console.error("sitting test error:", e);
    exitCode = 1;
  } finally {
    for (const w of sockets) { try { w.close(); } catch {} }
    child.kill("SIGTERM");
    await sleep(300);
    try { child.kill("SIGKILL"); } catch {}
  }
  console.log(failures ? `\nsitting: ${failures} FAILURES` : "\nsitting: all pass");
  process.exit(exitCode);
}

main();
