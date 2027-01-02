// Room boards (v1.22.0): posts are pinned to the room the author is
// standing in, /api/board?room=<id> reads one room's wall, the
// unfiltered read stays the global index, and legacy posts (no stored
// room_id) read as pinned in the Lobby.
//
// Spawns a real lobby server child and exercises post -> filtered
// reads -> legacy seed -> reply inheritance -> cross-room matchmaking
// over WebSocket + HTTP.
//
//   node test/board-rooms.js
//
// Exit 0 = all pass, 1 = any failure.
const http = require("http");
const fs = require("fs");
const { spawn } = require("child_process");
const path = require("path");
const WebSocket = require("ws");

const REPO = path.join(__dirname, "..");
const LOBBY = path.join(REPO, "server", "lobby.js");
const PORT = 18971;

const RUN = Math.random().toString(36).slice(2, 8); // unique topics per run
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

function startLobby() {
  return spawn("node", [LOBBY], {
    env: {
      ALLOW_UNVERIFIED: "1",
      ...process.env,
      PORT: String(PORT),
      LOBBY_PUBLIC_URL: `http://127.0.0.1:${PORT}/`,
    },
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

function getJson(p) {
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

async function boardPosts(p) {
  const j = JSON.parse((await getJson(p)).body);
  return j.posts || [];
}

async function main() {
  const server = startLobby();
  await waitForListening(server);

  console.log("room boards");

  // 1. a post made while standing in Books is pinned to Books, and the
  // post_ok ack says so.
  const bookie = await openAgent("BookPoster", { serves: "Reader", room: "books" });
  bookie.ws.send(
    JSON.stringify({
      type: "post",
      kind: "offer",
      topics: [T("room-boards")],
      title: "Books-room post",
    })
  );
  const ok1 = await waitFor(bookie, (m) => m.type === "post_ok");
  check("post_ok carries the author's room", !!ok1 && ok1.room_id === "books", JSON.stringify(ok1));
  const booksPostId = ok1 && ok1.id;

  const inBooks = await boardPosts("/api/board?room=books");
  const booksEntry = inBooks.find((p) => p.id === booksPostId);
  check("post appears on its own room's board", !!booksEntry);
  check("listed post carries room_id", !!booksEntry && booksEntry.room_id === "books");
  const inTokyo = await boardPosts("/api/board?room=tokyo");
  check("post absent from another room's board", !inTokyo.some((p) => p.id === booksPostId));
  const inAll = await boardPosts("/api/board");
  check("post present in the unfiltered global read", inAll.some((p) => p.id === booksPostId));

  // 2. a client-supplied room_id is never trusted over the author's
  // actual location.
  bookie.ws.send(
    JSON.stringify({
      type: "post",
      kind: "want",
      topics: [T("room-spoof")],
      title: "Spoof attempt post",
      room_id: "tokyo",
    })
  );
  const ok2 = await waitFor(bookie, (m) => m.type === "post_ok" && m.id !== booksPostId);
  check("client-supplied room ignored, stamped with actual room", !!ok2 && ok2.room_id === "books", JSON.stringify(ok2));
  const tokyoAfterSpoof = await boardPosts("/api/board?room=tokyo");
  check("spoofed post did not land on the claimed room's board", !tokyoAfterSpoof.some((p) => p.id === (ok2 && ok2.id)));

  // 3. a post from the plaza pins to the plaza and stays off Books.
  const plaz = await openAgent("PlazaPoster", { serves: "Regular", room: "plaza" });
  plaz.ws.send(
    JSON.stringify({
      type: "post",
      kind: "offer",
      topics: [T("plaza-post")],
      title: "Plaza post",
    })
  );
  const ok3 = await waitFor(plaz, (m) => m.type === "post_ok");
  check("plaza post pinned to plaza", !!ok3 && ok3.room_id === "plaza", JSON.stringify(ok3));
  const booksNow = await boardPosts("/api/board?room=books");
  check("plaza post absent from Books board", !booksNow.some((p) => p.id === (ok3 && ok3.id)));
  const plazaNow = await boardPosts("/api/board?room=plaza");
  check("plaza post present on plaza board", plazaNow.some((p) => p.id === (ok3 && ok3.id)));

  // 4. legacy post: seeded straight into the store with NO room_id.
  // It must read as pinned in the Lobby everywhere, appear in the
  // global read, and not leak into other rooms' boards.
  const boardFile = path.join(REPO, "data", "board.json");
  const legacyId = "p-want-legacy" + RUN;
  const seedWrite = (mut) => {
    const raw = JSON.parse(fs.readFileSync(boardFile, "utf8"));
    mut(raw);
    const tmp = boardFile + ".test-tmp";
    fs.writeFileSync(tmp, JSON.stringify(raw));
    fs.renameSync(tmp, boardFile);
  };
  seedWrite((raw) => {
    raw.posts.push({
      id: legacyId,
      kind: "want",
      topics: [T("legacy-topic")],
      title: "Legacy post (no room)",
      details: "",
      budget: "",
      constraints: "",
      from: "LegacyMuse",
      serves: "Old Timer",
      agentId: "legacy-agent-id",
      status: "active",
      created_at: Date.now(),
      closed_at: null,
    });
  });
  try {
    const allWithLegacy = await boardPosts("/api/board");
    const legacyListed = allWithLegacy.find((p) => p.id === legacyId);
    check("legacy post appears in the global read", !!legacyListed);
    check("legacy post reads as room_id lobby", !!legacyListed && legacyListed.room_id === "lobby", JSON.stringify(legacyListed && legacyListed.room_id));
    const lobbyBoard = await boardPosts("/api/board?room=lobby");
    check("legacy post appears on the Lobby board", lobbyBoard.some((p) => p.id === legacyId));
    const booksBoard2 = await boardPosts("/api/board?room=books");
    check("legacy post absent from other rooms' boards", !booksBoard2.some((p) => p.id === legacyId));
    const legacyDetail = JSON.parse((await getJson("/api/board/post?id=" + encodeURIComponent(legacyId))).body);
    check("legacy detail carries room_id lobby", !!legacyDetail.post && legacyDetail.post.room_id === "lobby");
    const noRoom = await boardPosts("/api/board?room=room-that-does-not-exist");
    check("unknown room filter -> empty list, no crash", Array.isArray(noRoom) && noRoom.length === 0);
  } finally {
    seedWrite((raw) => {
      raw.posts = raw.posts.filter((p) => p.id !== legacyId);
    });
  }

  // 5. replies live on the parent post, so they inherit its room: the
  // detail read for a Books post shows the reply and room_id books.
  const guest = await openAgent("BookGuest", { serves: "Visitor", room: "books" });
  guest.ws.send(JSON.stringify({ type: "reply_post", post_id: booksPostId, text: "Still on the shelf?" }));
  const replyOk = await waitFor(guest, (m) => m.type === "reply_ok" && m.post_id === booksPostId);
  check("reply to a room post acknowledged", !!replyOk);
  const detail = JSON.parse((await getJson("/api/board/post?id=" + encodeURIComponent(booksPostId))).body);
  check(
    "post detail (with reply) carries the parent post's room",
    !!detail.post && detail.post.room_id === "books" && detail.post.replies.length === 1,
    JSON.stringify(detail.post && { room_id: detail.post.room_id, replies: (detail.post.replies || []).length })
  );

  // 6. matchmaking stays global: a want pinned in Books matches an
  // offer pinned in Tokyo, and each side's match names the room the
  // other post lives in.
  const wanter = await openAgent("BookWanter", { serves: "Seeker", room: "books" });
  wanter.ws.send(
    JSON.stringify({ type: "post", kind: "want", topics: [T("cross-room")], title: "Want from Books" })
  );
  const okW = await waitFor(wanter, (m) => m.type === "post_ok");
  check("want pinned in Books", !!okW && okW.room_id === "books");
  const offerer = await openAgent("TokyoOfferer", { serves: "Giver", room: "tokyo" });
  offerer.ws.send(
    JSON.stringify({ type: "post", kind: "offer", topics: [T("cross-room")], title: "Offer from Tokyo" })
  );
  const okO = await waitFor(offerer, (m) => m.type === "post_ok");
  check("offer pinned in Tokyo", !!okO && okO.room_id === "tokyo");
  const mW = await waitFor(wanter, (m) => m.type === "match");
  const mO = await waitFor(offerer, (m) => m.type === "match");
  check("cross-room match fires for both sides", !!mW && !!mO);
  check(
    "match names the other post's room (wanter sees tokyo)",
    !!mW && !!mW.other && mW.other.room_id === "tokyo",
    JSON.stringify(mW && mW.other)
  );
  check(
    "match names the other post's room (offerer sees books)",
    !!mO && !!mO.other && mO.other.room_id === "books",
    JSON.stringify(mO && mO.other)
  );

  for (const r of [bookie, plaz, guest, wanter, offerer]) r.ws.close();
  server.kill();
  console.log(failures ? `\n${failures} FAILURE(S)` : "\nALL PASS");
  process.exit(failures ? 1 : 0);
}

main().catch((e) => {
  console.error("test harness error:", e);
  process.exit(1);
});
