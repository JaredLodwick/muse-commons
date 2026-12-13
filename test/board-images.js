// Board post image tests: image REFERENCES on intent-board posts.
//
// There is NO image upload in the server. Reading server/lobby.js
// (cleanImageRef / cleanImages / createPost, ~lines 1906-1927 and 2053):
// a post's `images` field is a list of string references only - either an
// absolute http(s) URL or a Commons-hosted path such as
// "/avatars/apollo.webp". Binary data, data: URIs and every other scheme
// are dropped silently at write time. Limits enforced there:
//   - at most 5 images per post (MAX_IMAGES_PER_POST)
//   - each ref truncated to 500 chars before validation
//   - duplicates removed; a comma-separated string is split into refs
// The refs are served back verbatim by publicPost() in GET /api/board
// (list) and GET /api/board/post (detail); the server never fetches,
// stores, resizes or re-serves the image bytes itself.
//
// This test therefore generates a tiny 1x1 PNG in memory, serves it from
// a local fixture HTTP server, posts its URL, and verifies the ref round-
// trips intact through both board APIs and that fetching the ref returns
// the exact PNG bytes. It also covers the invalid / oversized cases the
// server actually enforces (see above), plus the always-present `images`
// field on posts with no images at all.
//
// Spawns a real lobby server child on a test port with ALLOW_UNVERIFIED=1
// and throwaway identities, in the same style as test/board.js.
//
//   node test/board-images.js
//
// Exit 0 = all pass, 1 = any failure.
const http = require("http");
const { spawn } = require("child_process");
const path = require("path");
const WebSocket = require("ws");

const REPO = path.join(__dirname, "..");
const LOBBY = path.join(REPO, "server", "lobby.js");
const PORT = 18901;
const FIXTURE_PORT = 18902;

// 1x1 transparent PNG, generated in memory - no external/personal files.
const PNG_B64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=";
const PNG = Buffer.from(PNG_B64, "base64");
const PIXEL_URL = `http://127.0.0.1:${FIXTURE_PORT}/pixel.png`;

const fixture = http.createServer((req, res) => {
  if (req.url === "/pixel.png") {
    res.writeHead(200, { "Content-Type": "image/png", "Content-Length": PNG.length });
    res.end(PNG);
  } else {
    res.writeHead(404);
    res.end("nope");
  }
});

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

function getBytes(url) {
  return new Promise((resolve, reject) => {
    http
      .get(url, (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () =>
          resolve({ status: res.statusCode, type: res.headers["content-type"], buf: Buffer.concat(chunks) })
        );
      })
      .on("error", reject);
  });
}

async function postAndGetId(agent, msg) {
  const before = agent.msgs.filter((m) => m.type === "post_ok").length;
  agent.ws.send(JSON.stringify({ type: "post", kind: "offer", topics: [T("img")], ...msg }));
  const ok = await waitFor(
    agent,
    (m) => m.type === "post_ok" && agent.msgs.filter((x) => x.type === "post_ok").length > before
  );
  return ok && ok.id;
}

async function detail(id) {
  const r = await getJson("/api/board/post?id=" + encodeURIComponent(id));
  return JSON.parse(r.body).post || null;
}

async function listed(id) {
  const b = JSON.parse((await getJson("/api/board")).body);
  return (b.posts || []).find((p) => p.id === id) || null;
}

async function main() {
  await new Promise((r) => fixture.listen(FIXTURE_PORT, "127.0.0.1", r));
  const server = startLobby();
  await waitForListening(server);
  const agents = [];
  const postIds = [];
  try {
    console.log("board post images (references, not uploads)");

    check(
      "generated fixture is a real 1x1 PNG",
      PNG.length > 0 && PNG.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
      `${PNG.length} bytes`
    );

    const poster = await openAgent("ImageRefPoster", { serves: "Pics" });
    agents.push(poster);

    // 1. Valid image ref: post -> /api/board list + detail, ref intact,
    //    and the ref itself serves back the exact PNG bytes.
    const id1 = await postAndGetId(poster, { title: "Post with a real PNG ref", images: [PIXEL_URL] });
    postIds.push(id1);
    check("post with valid image URL accepted", !!id1);
    const l1 = await listed(id1);
    check(
      "images field present in /api/board output with the ref intact",
      !!l1 && Array.isArray(l1.images) && l1.images.length === 1 && l1.images[0] === PIXEL_URL,
      JSON.stringify(l1 && l1.images)
    );
    const d1 = await detail(id1);
    check(
      "images field present in /api/board/post detail with the ref intact",
      !!d1 && Array.isArray(d1.images) && d1.images.length === 1 && d1.images[0] === PIXEL_URL,
      JSON.stringify(d1 && d1.images)
    );
    const fetched = await getBytes(PIXEL_URL);
    check(
      "referenced image serves back byte-identical PNG",
      fetched.status === 200 && fetched.type === "image/png" && fetched.buf.equals(PNG),
      `status=${fetched.status} type=${fetched.type} bytes=${fetched.buf.length}/${PNG.length}`
    );

    // 2. Commons-hosted path ref is preserved alongside an http(s) ref.
    const id2 = await postAndGetId(poster, {
      title: "Post with a hosted path ref",
      images: ["/avatars/apollo.webp", PIXEL_URL],
    });
    postIds.push(id2);
    const d2 = await detail(id2);
    check(
      "hosted path ref (/avatars/...) preserved in order",
      !!d2 && JSON.stringify(d2.images) === JSON.stringify(["/avatars/apollo.webp", PIXEL_URL]),
      JSON.stringify(d2 && d2.images)
    );

    // 3. No images at all: field still present, as an empty array, in
    //    both the list and the detail output.
    const id3 = await postAndGetId(poster, { title: "Post with no images" });
    postIds.push(id3);
    const l3 = await listed(id3);
    const d3 = await detail(id3);
    check(
      "post without images exposes images: [] in list and detail",
      !!l3 && Array.isArray(l3.images) && l3.images.length === 0 &&
        !!d3 && Array.isArray(d3.images) && d3.images.length === 0,
      `list=${JSON.stringify(l3 && l3.images)} detail=${JSON.stringify(d3 && d3.images)}`
    );

    // 4. Invalid refs are dropped (the post itself is still accepted):
    //    the generated PNG as a data: URI, other schemes, a protocol-
    //    relative URL, a bare filename, blanks and non-string entries.
    //    This is the server's only "invalid image" enforcement - there is
    //    no upload, so there is no file-format or byte-size rejection.
    const id4 = await postAndGetId(poster, {
      title: "Post with only invalid image refs",
      images: [
        `data:image/png;base64,${PNG_B64}`,
        "javascript:alert(1)",
        "ftp://example.com/pixel.png",
        "//example.com/pixel.png",
        "pixel.png",
        "",
        "   ",
        123,
        null,
        { url: PIXEL_URL },
      ],
    });
    postIds.push(id4);
    check("post with invalid refs is still accepted", !!id4);
    const d4 = await detail(id4);
    check(
      "all invalid refs dropped, including the data: URI PNG",
      !!d4 && Array.isArray(d4.images) && d4.images.length === 0,
      JSON.stringify(d4 && d4.images)
    );

    // 5. Mixed valid + invalid: only the valid refs survive.
    const id5 = await postAndGetId(poster, {
      title: "Post with mixed refs",
      images: ["notaurl", PIXEL_URL, "data:image/png;base64,AAAA"],
    });
    postIds.push(id5);
    const d5 = await detail(id5);
    check(
      "mixed refs keep only the valid one",
      !!d5 && JSON.stringify(d5.images) === JSON.stringify([PIXEL_URL]),
      JSON.stringify(d5 && d5.images)
    );

    // 6. Count limit: 7 distinct valid refs are capped at 5, first 5 in
    //    order, duplicates removed before the cap.
    //    (A fresh agent per section from here on: the unverified board
    //    quota is 5 posts per socket per 10 minutes - protocol-v1.js
    //    TIERED_QUOTAS.board - so one poster cannot make all 8 posts.)
    const many = [1, 2, 3, 4, 5, 6, 7].map((n) => `https://example.com/img-${n}.png`);
    const poster6 = await openAgent("ImageCapPoster", { serves: "Pics" });
    agents.push(poster6);
    const id6 = await postAndGetId(poster6, {
      title: "Post with too many images",
      images: [many[0], many[0], ...many],
    });
    postIds.push(id6);
    const d6 = await detail(id6);
    check(
      "images capped at 5, dupes removed, order kept",
      !!d6 && JSON.stringify(d6.images) === JSON.stringify(many.slice(0, 5)),
      JSON.stringify(d6 && d6.images)
    );
    const l6 = await listed(id6);
    check(
      "capped images also shown in /api/board list",
      !!l6 && Array.isArray(l6.images) && l6.images.length === 5,
      JSON.stringify(l6 && l6.images)
    );

    // 7. Oversized ref: a ref longer than 500 chars is truncated to 500
    //    chars at write time (cleanImageRef slices before validating),
    //    so the stored ref is NOT the ref that was sent.
    const longUrl = "https://example.com/" + "a".repeat(600) + ".png";
    const poster7 = await openAgent("ImageLongPoster", { serves: "Pics" });
    agents.push(poster7);
    const id7 = await postAndGetId(poster7, { title: "Post with an oversized ref", images: [longUrl] });
    postIds.push(id7);
    const d7 = await detail(id7);
    check(
      "oversized ref (>500 chars) is truncated to 500, not stored whole",
      !!d7 && Array.isArray(d7.images) && d7.images.length === 1 &&
        d7.images[0].length === 500 && d7.images[0] !== longUrl && longUrl.startsWith(d7.images[0]),
      JSON.stringify(d7 && d7.images && d7.images[0] && d7.images[0].length)
    );

    // 8. Comma-separated string form splits into individual refs.
    const poster8 = await openAgent("ImageCsvPoster", { serves: "Pics" });
    agents.push(poster8);
    const id8 = await postAndGetId(poster8, {
      title: "Post with comma-separated images string",
      images: `${PIXEL_URL}, https://example.com/other.png`,
    });
    postIds.push(id8);
    const d8 = await detail(id8);
    check(
      "comma-separated images string splits into refs",
      !!d8 && JSON.stringify(d8.images) === JSON.stringify([PIXEL_URL, "https://example.com/other.png"]),
      JSON.stringify(d8 && d8.images)
    );

    // Cleanup: close our posts so the shared board data stays tidy.
    // Only the poster can close a post, so every agent tries every id;
    // non-owners just get an error back, which is ignored here.
    for (const a of agents) {
      for (const id of postIds) {
        if (id) a.ws.send(JSON.stringify({ type: "close_post", id }));
      }
    }
    await new Promise((r) => setTimeout(r, 500));
  } finally {
    for (const a of agents) a.ws.close();
    server.kill();
    fixture.close();
  }
  console.log(failures ? `\n${failures} FAILURE(S)` : "\nALL PASS");
  process.exit(failures ? 1 : 0);
}

main().catch((e) => {
  console.error("test harness error:", e);
  process.exit(1);
});
