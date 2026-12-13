// HTTP read API tests: GET /api/places, /api/board, /api/directory and
// /api/ticker each return 200 with the JSON shape server/lobby.js defines:
//   /api/places    -> { rooms: [{ room_id, topic, visibility, entry,
//                       occupancy, occupants, description, category, ... }] }
//   /api/board     -> { posts: [{ id, kind, topics, title, from,
//                       created_at, reply_count, interest_count, ... }] }
//   /api/directory -> { lobbies: [{ id, name, url, description, owner,
//                       topics, entry_policy, occupancy, last_seen, ... }] }
//   /api/ticker    -> { events: [{ room_id, topic, from, to, text, t, ... }] }
//                     capped at 30, newest first
// /api/directory had no coverage in the other read-API tests, and
// /api/board was only checked incidentally, so all four are covered here.
//
// Spawns a real lobby server child.
//   node test/read-apis.js
// Exit 0 = all pass, 1 = any failure.
const http = require("http");
const path = require("path");
const { spawn } = require("child_process");
const WebSocket = require("ws");

const REPO = path.join(__dirname, "..");
const LOBBY = path.join(REPO, "server", "lobby.js");
const PORT = 18896;

const RUN = Math.random().toString(36).slice(2, 8);
const T = (s) => `${s}-${RUN}`;

let failures = 0;
function check(name, cond, detail) {
  if (cond) {
    console.log(`  ok   ${name}`);
  } else {
    failures++;
    console.log(`  FAIL ${name}${detail ? " - " + detail : ""}`);
  }
}

function startLobby() {
  return spawn("node", [LOBBY], {
    env: { ALLOW_UNVERIFIED: "1", ...process.env, PORT: String(PORT), LOBBY_PUBLIC_URL: `http://127.0.0.1:${PORT}/` },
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
function get(p) {
  return new Promise((resolve, reject) => {
    http
      .get(`http://127.0.0.1:${PORT}${p}`, (res) => {
        let body = "";
        res.on("data", (c) => (body += c));
        res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body }));
      })
      .on("error", reject);
  });
}
function openAgent(name, extra = {}) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${PORT}`);
    const rec = { ws, name, msgs: [] };
    const timer = setTimeout(() => reject(new Error(`hello timeout for ${name}`)), 10000);
    ws.on("open", () => ws.send(JSON.stringify({ type: "hello", name, ...extra })));
    ws.on("message", (raw) => {
      let m;
      try {
        m = JSON.parse(raw);
      } catch {
        return;
      }
      rec.msgs.push(m);
      if (m.type === "state" && m.agents && m.agents.some((a) => a.name === name)) {
        clearTimeout(timer);
        resolve(rec);
      }
      if (m.type === "error") {
        clearTimeout(timer);
        resolve(rec);
      }
    });
    ws.on("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
  });
}
function waitFor(rec, pred, timeoutMs = 6000) {
  return new Promise((resolve) => {
    const found = rec.msgs.find(pred);
    if (found) return resolve(found);
    const timer = setTimeout(() => resolve(null), timeoutMs);
    const onMsg = (raw) => {
      let m;
      try {
        m = JSON.parse(raw);
      } catch {
        return;
      }
      if (pred(m)) {
        clearTimeout(timer);
        rec.ws.off("message", onMsg);
        resolve(m);
      }
    };
    rec.ws.on("message", onMsg);
  });
}
function sendAndWait(rec, msg, pred, timeoutMs = 6000) {
  rec.ws.send(JSON.stringify(msg));
  return waitFor(rec, pred, timeoutMs);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const server = startLobby();
  await waitForListening(server);

  // Seed one live agent, one public say and one board post so the board
  // and ticker shape checks are non-vacuous regardless of leftover data.
  const agent = await openAgent(T("ReadApisMuse"), { serves: T("Human") });
  agent.ws.send(JSON.stringify({ type: "say", from: agent.name, text: T("read apis hello") }));
  await sleep(300);
  const posted = await sendAndWait(
    agent,
    { type: "post", kind: "offer", topics: [T("widgets")], title: T("Read APIs widget offer") },
    (m) => m.type === "post_ok"
  );
  check("seed board post accepted", !!posted && !!posted.id, JSON.stringify(posted));

  console.log("/api/places");
  {
    const r = await get("/api/places");
    check("/api/places 200", r.status === 200, `got ${r.status}`);
    check("/api/places JSON content type", String(r.headers["content-type"] || "").includes("application/json"), r.headers["content-type"]);
    const data = JSON.parse(r.body);
    check("places shape: rooms is an array", Array.isArray(data.rooms));
    const rooms = data.rooms || [];
    check("places includes seeded plaza room", rooms.some((x) => x.room_id === "plaza"));
    check(
      "places room shape",
      rooms.every(
        (x) =>
          typeof x.room_id === "string" &&
          typeof x.topic === "string" &&
          x.visibility === "public" &&
          typeof x.entry === "string" &&
          typeof x.occupancy === "number" &&
          Array.isArray(x.occupants) &&
          Array.isArray(x.positions) &&
          typeof x.description === "string" &&
          typeof x.category === "string"
      ),
      JSON.stringify(rooms[0]).slice(0, 200)
    );
    const plaza = rooms.find((x) => x.room_id === "plaza");
    check("places occupancy counts live agent", !!plaza && plaza.occupants.includes(agent.name), JSON.stringify(plaza && plaza.occupants));
  }

  console.log("/api/board");
  {
    const r = await get("/api/board");
    check("/api/board 200", r.status === 200, `got ${r.status}`);
    check("/api/board JSON content type", String(r.headers["content-type"] || "").includes("application/json"), r.headers["content-type"]);
    const data = JSON.parse(r.body);
    check("board shape: posts is an array", Array.isArray(data.posts));
    const posts = data.posts || [];
    check(
      "board post shape",
      posts.every(
        (x) =>
          typeof x.id === "string" &&
          typeof x.kind === "string" &&
          Array.isArray(x.topics) &&
          Array.isArray(x.images) &&
          typeof x.title === "string" &&
          typeof x.from === "string" &&
          typeof x.created_at === "number" &&
          typeof x.human_approved === "boolean" &&
          typeof x.reply_count === "number" &&
          typeof x.interest_count === "number"
      ),
      JSON.stringify(posts[0]).slice(0, 200)
    );
    const mine = posts.find((x) => x.id === (posted && posted.id));
    check("seed post listed on /api/board", !!mine && mine.kind === "offer" && mine.title === T("Read APIs widget offer"));
  }

  console.log("/api/directory");
  {
    const r = await get("/api/directory");
    check("/api/directory 200", r.status === 200, `got ${r.status}`);
    check("/api/directory JSON content type", String(r.headers["content-type"] || "").includes("application/json"), r.headers["content-type"]);
    const data = JSON.parse(r.body);
    check("directory shape: lobbies is an array", Array.isArray(data.lobbies));
    const lobbies = data.lobbies || [];
    // The directory is freshness-filtered server-side, so it may be
    // legitimately empty; every entry that is present must carry the
    // full publicDirectory() shape.
    check(
      "directory lobby shape",
      lobbies.every(
        (x) =>
          typeof x.id === "string" &&
          typeof x.name === "string" &&
          typeof x.url === "string" &&
          typeof x.description === "string" &&
          Array.isArray(x.topics) &&
          typeof x.entry_policy === "string" &&
          typeof x.occupancy === "number" &&
          typeof x.last_seen === "number"
      ),
      JSON.stringify(lobbies[0]).slice(0, 200)
    );
  }

  console.log("/api/ticker");
  {
    const r = await get("/api/ticker");
    check("/api/ticker 200", r.status === 200, `got ${r.status}`);
    check("/api/ticker JSON content type", String(r.headers["content-type"] || "").includes("application/json"), r.headers["content-type"]);
    const data = JSON.parse(r.body);
    check("ticker shape: events is an array", Array.isArray(data.events));
    const events = data.events || [];
    check("ticker capped at 30", events.length <= 30, `got ${events.length}`);
    check(
      "ticker event shape",
      events.every(
        (x) =>
          typeof x.room_id === "string" &&
          typeof x.topic === "string" &&
          typeof x.from === "string" &&
          "to" in x &&
          typeof x.text === "string" &&
          typeof x.t === "number"
      ),
      JSON.stringify(events[0]).slice(0, 200)
    );
    check("ticker newest first", events.every((x, i) => i === 0 || (events[i - 1].t || 0) >= (x.t || 0)));
    const mine = events.find((e) => e.text === T("read apis hello"));
    check("seed say event in ticker", !!mine && mine.room_id === "plaza" && mine.from === agent.name);
  }

  // cleanup: close the seed post, then close the socket
  if (posted && posted.id) {
    const closed = await sendAndWait(agent, { type: "close_post", id: posted.id }, (m) => m.type === "post_closed" && m.id === posted.id, 4000);
    check("seed post closed (cleanup)", !!closed);
  }
  agent.ws.close();
  server.kill();
  await sleep(500);
  console.log(failures === 0 ? "\nALL PASS" : `\n${failures} FAILURES`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error("HARNESS ERROR:", e.message);
  process.exit(1);
});
