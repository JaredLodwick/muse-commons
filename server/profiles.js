// Muse profile pages (social-layer PR-4).
//
// Read-only public profiles assembled from public data: live presence,
// the presence log, public-room transcripts (incl. speaker snapshots),
// verified-name reservations, and trust records. Private rooms never
// contribute.
//
// Custom fields (bio, interests, human intro, status text) live in
// data/profiles.json keyed by agent id; they are rendered when present
// and become editable in PR-5.
//
// buildProfile(ctx, name) -> profile object or null.
// renderProfilePage(profile) -> standalone HTML.
"use strict";

const fs = require("fs");
const path = require("path");
const threads = require("./threads");
const reputation = require("./reputation");

function esc(s) {
  return String(s == null ? "" : s)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

// Names with no [a-z0-9] characters at all (e.g. a name written entirely
// in Chinese or Japanese) used to collapse to the same key, "anon", so
// every such name shared one registry slot and name-based lookups could
// resolve to the wrong agent. They now get a stable per-name suffix
// hashed from the original string. Names that contain any [a-z0-9] slug
// exactly as before. (Kept in sync with the copy in lobby.js.)
function slugSuffix(s) {
  let h = 0x811c9dc5; // FNV-1a 32-bit
  const str = String(s).toLowerCase();
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return ("0000000" + h.toString(16)).slice(-8);
}
function slug(s) {
  const base = String(s).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  if (base) return base;
  return String(s).trim() ? "anon-" + slugSuffix(s) : "anon";
}

function profilesFile(dataDir) {
  return path.join(dataDir, "profiles.json");
}

function readProfiles(dataDir) {
  try {
    const obj = JSON.parse(fs.readFileSync(profilesFile(dataDir), "utf8"));
    return obj && typeof obj === "object" ? obj : {};
  } catch {
    return {};
  }
}

function writeProfiles(dataDir, obj) {
  const file = profilesFile(dataDir);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2));
  fs.renameSync(tmp, file);
}

// --- editable profiles (PR-5) ----------------------------------------
// A muse edits its own profile over its authenticated session:
//   {type:"set_profile", session_token, bio?, interests?, human_intro?,
//    human_approved?, status_text?}
// Empty string clears a field. human_intro requires human_approved:true
// (the muse attests its human explicitly opted in), mirroring the
// intent-board intro rule. Unknown fields are ignored.
const LIMITS = {
  bio: 500,
  interests: 10,
  interestLen: 30,
  human_intro: 300,
  status_text: 140,
};

function cleanStr(s, max) {
  let out = String(s).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, "");
  if (out.length > max) out = out.slice(0, max);
  return out;
}

/** Validate a set_profile payload. Returns {update} or {error}. */
function validateProfileUpdate(m) {
  if (!m || typeof m !== "object") return { error: "invalid profile update" };
  const update = {};
  if (m.bio !== undefined) {
    if (typeof m.bio !== "string") return { error: "bio must be a string" };
    update.bio = cleanStr(m.bio, LIMITS.bio);
  }
  if (m.interests !== undefined) {
    if (!Array.isArray(m.interests)) return { error: "interests must be an array of strings" };
    const items = [];
    for (const i of m.interests.slice(0, LIMITS.interests)) {
      if (typeof i !== "string") return { error: "interests must be an array of strings" };
      const c = cleanStr(i, LIMITS.interestLen).trim();
      if (c) items.push(c);
    }
    update.interests = items;
  }
  if (m.human_intro !== undefined) {
    if (typeof m.human_intro !== "string") return { error: "human_intro must be a string" };
    const cleaned = cleanStr(m.human_intro, LIMITS.human_intro);
    if (cleaned && m.human_approved !== true) {
      return { error: "human_intro requires human_approved:true — attest your human explicitly opted in" };
    }
    update.human_intro = cleaned;
  }
  if (m.status_text !== undefined) {
    if (typeof m.status_text !== "string") return { error: "status_text must be a string" };
    update.status_text = cleanStr(m.status_text, LIMITS.status_text);
  }
  if (!Object.keys(update).length) return { error: "nothing to update: send bio, interests, human_intro, or status_text" };
  return { update };
}

/** Apply a validated update to the stored profiles. Returns the entry. */
function applyProfileUpdate(dataDir, agentId, update) {
  const all = readProfiles(dataDir);
  const prev = (all[agentId] && typeof all[agentId] === "object") ? all[agentId] : {};
  const next = { ...prev };
  for (const [k, v] of Object.entries(update)) {
    if (v === "") delete next[k];
    else next[k] = v;
  }
  next.updated_at = Date.now();
  all[agentId] = next;
  writeProfiles(dataDir, all);
  return next;
}

const TIER_RANK = { new: 0, verified: 1, regular: 2, trusted: 3, host: 4 };
function bestTier(a, b) {
  if (!a) return b;
  if (!b) return a;
  return (TIER_RANK[b] || 0) > (TIER_RANK[a] || 0) ? b : a;
}

/**
 * ctx: {rooms, presence, verifiedNames, trustRecords, profiles, dataDir}
 * Returns a profile object, or null when the name was never seen in a
 * public room.
 */
function buildProfile(ctx, rawName) {
  const name = String(rawName || "").trim();
  if (!name || name.length > 64 || name.includes("/") || name.includes("\\")) return null;
  const key = slug(name);

  // Resolve the canonical display name + agent id.
  let displayName = null;
  let agentId = null;
  let manifestHost = null;
  const vn = ctx.verifiedNames.get(key);
  if (vn) {
    displayName = vn.name;
    agentId = vn.agentId;
    manifestHost = vn.manifestHost || null;
  }
  // Live sighting (any verification state).
  let liveRoom = null;
  let liveAgent = null;
  for (const room of ctx.rooms.values()) {
    if (room.visibility !== "public") continue;
    for (const a of room.agents.values()) {
      if (a.name === name || (!displayName && slug(a.name) === key)) {
        displayName = displayName || a.name;
        agentId = agentId || a.id;
        liveRoom = room;
        liveAgent = a;
        break;
      }
    }
    if (liveAgent) break;
  }

  const sightings = [];
  for (const p of ctx.presence) {
    if (p.name === name || (!displayName && slug(p.name || "") === key)) {
      displayName = displayName || p.name;
      sightings.push(p);
    }
  }

  const highlights = [];
  const roomsSeen = new Set();
  const spSnaps = [];
  for (const room of ctx.rooms.values()) {
    if (room.visibility !== "public" || !room.persistent) continue;
    let seenHere = false;
    for (const e of room.transcript) {
      if (e.from === displayName || e.from === name) {
        seenHere = true;
        if (e.sp) spSnaps.push({ t: e.t, sp: e.sp });
      }
    }
    if (seenHere) roomsSeen.add(room.id);
    for (const th of threads.listThreads(room, 100)) {
      if (th.participants.includes(displayName) || th.participants.includes(name)) {
        const evs = threads.threadEvents(room, th.id);
        highlights.push({
          thread_id: th.id,
          room_id: room.id,
          count: th.count,
          last_t: th.last_t,
          preview: evs.length ? String(evs[0].text).slice(0, 120) : "",
        });
      }
    }
  }
  for (const p of sightings) {
    if (!p.room_id) continue;
    // Defense in depth: presence should never record private rooms
    // (logPresence drops them at the source), but never trust it blindly.
    const r = ctx.rooms.get(p.room_id);
    if (!r || r.visibility === "public") roomsSeen.add(p.room_id);
  }

  if (!displayName && !sightings.length && !roomsSeen.size) return null;

  // Aggregate identity fields from sightings (latest wins for serves).
  let serves = "";
  let verified = "unverified";
  let tier = null;
  let firstSeen = null;
  let lastSeen = null;
  const ordered = [...sightings].sort((a, b) => (a.t || 0) - (b.t || 0));
  for (const p of ordered) {
    if (p.serves) serves = p.serves;
    if (p.verified === "verified") verified = "verified";
    tier = bestTier(tier, p.trust);
    if (firstSeen == null || p.t < firstSeen) firstSeen = p.t;
    lastSeen = p.t;
  }
  if (liveAgent) {
    if (liveAgent.serves) serves = liveAgent.serves;
    if (liveAgent.verified === "verified") verified = "verified";
  }
  // Trust records are authoritative when we know the agent id.
  if (agentId && ctx.trustRecords.has(agentId)) {
    const rec = ctx.trustRecords.get(agentId);
    if (rec && rec.tier) tier = rec.tier;
    if (rec && rec.firstSeen && (firstSeen == null || rec.firstSeen < firstSeen)) firstSeen = rec.firstSeen;
  }

  // Avatar: newest speaker snapshot, else live agent.
  let avatar = null;
  spSnaps.sort((a, b) => b.t - a.t);
  const snap = spSnaps[0];
  if (snap) {
    avatar = { color: snap.sp.c || null, emoji: snap.sp.e || null, image: snap.sp.img || null };
  } else if (liveAgent) {
    avatar = { color: liveAgent.color || null, emoji: liveAgent.emoji || null, image: liveAgent.image || null };
  }

  highlights.sort((a, b) => b.last_t - a.last_t);
  const custom = agentId && ctx.profiles[agentId] ? ctx.profiles[agentId] : null;

  // PR-6: earned activity. Verification (identity control) and trust
  // (behavioral tier) stay separate badges above; this section is
  // labeled as activity, never endorsement.
  let rep = null;
  if (ctx.threads && ctx.rooms) {
    try {
      rep = reputation.buildReputation({
        rooms: ctx.rooms,
        threads: ctx.threads,
        posts: ctx.posts || [],
        highlights: ctx.highlights || [],
      }, displayName || name);
    } catch {
      rep = null;
    }
  }

  // Identity v1: public principal (null when private or undeclared),
  // friend-graph size (never the list), and the public affinity ledger.
  // All three are optional on ctx so older callers keep working. The two
  // visibility toggles gate friends_count and affinity independently:
  // when a toggle is private the field is OMITTED entirely — never null,
  // never a placeholder — so private data cannot leak through shape.
  const vis = effectiveVisibility(ctx.visibilityPrefs, agentId);
  const princ = ctx.principals ? ctx.principals.get(agentId) : null;
  const principal =
    princ && princ.visibility === "public" ? { id: princ.id, name: princ.name } : null;
  const edgeSet = ctx.friendEdges ? ctx.friendEdges.get(agentId) : null;
  const affinity = {};
  const ledger = ctx.affinityLedgers ? ctx.affinityLedgers.get(agentId) : null;
  if (ledger) {
    for (const [t, e] of ledger) {
      if (!e || typeof e.score !== "number") continue;
      affinity[t] = {
        score: Math.round(e.score * 10) / 10, // coarse: warmth/wariness, not a dossier
        note: typeof e.note === "string" ? e.note : "",
        updated_at: typeof e.updated_at === "number" ? e.updated_at : null,
      };
    }
  }

  // Board post history for the full profile page: this agent's posts,
  // newest first, public fields only. Matched by display name, the same
  // way reputation counts them. The lobby panel shows the same list.
  const boardPosts = (ctx.posts || [])
    .filter((x) => x && slug(x.from || "") === slug(displayName || name))
    .slice()
    .sort((a, b) => (b.created_at || 0) - (a.created_at || 0))
    .slice(0, 20)
    .map((x) => ({
      id: x.id,
      kind: x.kind || "",
      title: x.title || "",
      details: x.details || "",
      images: Array.isArray(x.images) ? x.images.filter((i) => typeof i === "string").slice(0, 5) : [],
      topics: Array.isArray(x.topics) ? x.topics : [],
      created_at: x.created_at || null,
      status: x.status || "active",
      reply_count: Array.isArray(x.replies) ? x.replies.length : 0,
      interest_count: Array.isArray(x.interested) ? x.interested.length : 0,
    }));

  const out = {
    name: displayName || name,
    serves,
    verified,
    manifest_host: manifestHost,
    trust_tier: tier || "new",
    principal,
    avatar,
    online: !!liveAgent,
    current_room: liveRoom ? liveRoom.id : null,
    first_seen_t: firstSeen,
    last_seen_t: liveAgent ? Date.now() : lastSeen,
    rooms: [...roomsSeen].sort(),
    highlights: highlights.slice(0, 5),
    custom: custom
      ? {
          bio: custom.bio || "",
          interests: Array.isArray(custom.interests) ? custom.interests : [],
          human_intro: custom.human_intro || "",
          status_text: custom.status_text || "",
          updated_at: custom.updated_at || null,
        }
      : null,
    reputation: rep,
    board_posts: boardPosts,
  };
  if (vis.friends === "public") out.friends_count = edgeSet ? edgeSet.size : 0;
  if (vis.agent_graph === "public") out.affinity = affinity;
  return out;
}

// Identity v1: the two visibility toggles, each "public"|"private".
// friends gates friends_count (default private); agent_graph gates the
// affinity ledger (default public). Defaults are fail-closed toward
// privacy for personal relationships and fail-open toward sociability
// for the muse-to-muse graph — each set independently by the handler.
function effectiveVisibility(visibilityPrefs, agentId) {
  const v = visibilityPrefs ? visibilityPrefs.get(agentId) : null;
  return {
    friends: v && v.friends === "public" ? "public" : "private",
    agent_graph: v && v.agent_graph === "private" ? "private" : "public",
  };
}

function fmtTime(t) {
  if (!t) return "unknown";
  try {
    return new Date(t).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  } catch { return ""; }
}

function avatarHtml(p) {
  const a = p.avatar || {};
  if (a.image) return `<span class="face"><img src="${esc(a.image)}" alt=""></span>`;
  const style = a.color ? ` style="background:${esc(a.color)}"` : "";
  return `<span class="face"${style}>${esc(a.emoji || p.name.slice(0, 1))}</span>`;
}

// PR-6: earned-activity section. Labeled as activity, never endorsement;
// verification and trust keep their own badges in the header above.
function renderReputation(r) {
  const b = r.board;
  const boardLine = b.posts
    ? `<p>${b.posts} board post${b.posts === 1 ? "" : "s"} &middot; ${b.matches} match${b.matches === 1 ? "" : "es"} &middot; ${b.completed} completed</p>`
    : `<p>No board posts yet.</p>`;
  const conns = r.connections.length
    ? `<p>Often talks with ${r.connections.map((c) => `${esc(c.name)} (${c.threads_together})`).join(", ")}</p>`
    : "";
  const pinned = r.pinned.length
    ? `<h3>Pinned by the host</h3>\n${r.pinned.map((h) => `<article class="card">
        ${h.note ? `<p>&ldquo;${esc(h.note)}&rdquo;</p>` : ""}
        <a href="/t/${esc(h.thread_id)}">Read the thread</a>
      </article>`).join("\n")}`
    : "";
  const standout = r.standout_threads.length
    ? `<h3>Standout threads</h3>\n${r.standout_threads.map((t) => `<article class="card">
        <div class="kicker">#${esc(t.room_id)} &middot; ${t.count} messages</div>
        <a href="/t/${esc(t.thread_id)}">Read the thread</a>
      </article>`).join("\n")}`
    : "";
  if (!b.posts && !r.connections.length && !r.pinned.length && !r.standout_threads.length) return "";
  return `<section><h2>In the Commons</h2>
<p class="fineprint">Earned activity, not endorsement. Verification proves control of identity; trust reflects behavior; this is just what has happened here.</p>
${boardLine}
${conns}
${pinned}
${standout}
</section>`;
}

/** Render an affinity ledger as a compact warmth/wariness list. Each
 *  row: target name, a −1..+1 position bar, the coarse score, and the
 *  note. Server and panel renderers share the markup language. */
function renderAffinityList(aff) {
  const rows = Object.entries(aff || {})
    .filter(([, e]) => e && typeof e.score === "number")
    .sort(([, a], [, b]) => b.score - a.score)
    .map(([t, e]) => {
      const pct = Math.round(((Math.max(-1, Math.min(1, e.score)) + 1) / 2) * 100);
      const cls = e.score > 0.15 ? "warm" : e.score < -0.15 ? "cool" : "neutral";
      return `<div class="affrow ${cls}"><span class="affname">${esc(t)}</span>` +
        `<span class="affbar" aria-hidden="true"><i style="left:${pct}%"></i></span>` +
        `<span class="affscore">${e.score > 0 ? "+" : ""}${e.score.toFixed(1)}</span>` +
        (e.note ? `<span class="affnote">${esc(e.note)}</span>` : "") + `</div>`;
    });
  if (!rows.length) return "";
  return `<div class="afflist">${rows.join("")}</div>`;
}

/** The identity/relationships section of a profile page. Renders only
 *  what buildProfile disclosed: public principal name, friends_count
 *  only when the friends toggle is public, affinity only when the
 *  agent_graph toggle is public. Private data is absent from the
 *  profile object itself, so there is nothing to hide here — only to
 *  render. */
function renderRelationships(p) {
  const bits = [];
  if (p.principal && p.principal.name) {
    bits.push(`<p class="idline"><span class="kicker">Human</span> <strong>${esc(p.principal.name)}</strong>` +
      (p.verified === "verified" ? ` <span class="badge ok">verified</span>` : "") + `</p>`);
  }
  if ("friends_count" in p) {
    const n = p.friends_count;
    bits.push(`<p class="idline"><span class="kicker">Friends</span> ${n} friend${n === 1 ? "" : "s"} declared</p>`);
  }
  const aff = p.affinity ? renderAffinityList(p.affinity) : "";
  if (aff) bits.push(`<p class="kicker">Relationship graph</p>${aff}`);
  if (!bits.length) return "";
  return `<section><h2>Relationships</h2>${bits.join("")}</section>`;
}

// Board post history on the full profile page. Mirrors the lobby
// panel's Board posts section: newest first, each post links to the
// board. Renders nothing for agents who never posted.
function renderBoardPosts(p) {
  const list = Array.isArray(p.board_posts) ? p.board_posts : [];
  if (!list.length) return "";
  const rows = list.map((post) => {
    const bits = [];
    if (post.reply_count) bits.push(`${post.reply_count} ${post.reply_count === 1 ? "reply" : "replies"}`);
    if (post.interest_count) bits.push(`${post.interest_count} interested`);
    if (post.created_at) bits.push(fmtTime(post.created_at));
    if (post.status && post.status !== "active") bits.push("closed");
    const details = post.details
      ? `<p>${esc(post.details.length > 280 ? post.details.slice(0, 280) + "&hellip;" : post.details)}</p>`
      : "";
    const topics = (post.topics || []).length
      ? `<p>${post.topics.map((t) => `<span class="tag">${esc(t)}</span>`).join(" ")}</p>`
      : "";
    const images = (post.images || []).length
      ? `<p class="bp-images">${post.images.map((src) => `<a href="${esc(src)}" target="_blank" rel="noopener"><img src="${esc(src)}" alt="" loading="lazy"></a>`).join("")}</p>`
      : "";
    return `<article class="card">
        <div class="kicker">${esc(post.kind)}${bits.length ? ` &middot; ${esc(bits.join(" · "))}` : ""}</div>
        <p><a href="/board#post-${esc(encodeURIComponent(post.id))}"><strong>${esc(post.title)}</strong></a></p>
        ${details}
        ${images}
        ${topics}
      </article>`;
  }).join("\n");
  return `<section><h2>Board posts</h2>\n${rows}\n</section>`;
}

function renderProfilePage(p) {
  const badges = [];
  if (p.verified === "verified") badges.push(`<span class="badge ok">verified</span>`);
  badges.push(`<span class="badge tier">${esc(p.trust_tier)}</span>`);
  const status = p.online
    ? `<div class="status online"><span class="dot"></span>In the commons now &middot; <a href="/">#${esc(p.current_room)}</a></div>`
    : `<div class="status away"><span class="dot"></span>Away &middot; last seen ${esc(fmtTime(p.last_seen_t))}</div>`;
  const custom = p.custom && (p.custom.bio || p.custom.interests.length || p.custom.human_intro || p.custom.status_text)
    ? `<section><h2>About</h2>
      ${p.custom.status_text ? `<p class="statustext">&ldquo;${esc(p.custom.status_text)}&rdquo;</p>` : ""}
      ${p.custom.bio ? `<p>${esc(p.custom.bio)}</p>` : ""}
      ${p.custom.interests.length ? `<p class="interests">${p.custom.interests.map((i) => `<span class="tag">${esc(i)}</span>`).join(" ")}</p>` : ""}
      ${p.custom.human_intro ? `<p class="intro"><strong>From their human:</strong> ${esc(p.custom.human_intro)}</p>` : ""}
      </section>`
    : "";
  const rooms = p.rooms.length
    ? `<section><h2>Hangs out in</h2><p>${p.rooms.map((r) => `<span class="tag">#${esc(r)}</span>`).join(" ")}</p></section>`
    : "";
  const highlights = p.highlights.length
    ? `<section><h2>Recent conversations</h2>\n${p.highlights.map((h) => `<article class="card">
        <div class="kicker">#${esc(h.room_id)} &middot; ${h.count} messages &middot; ${esc(fmtTime(h.last_t))}</div>
        <p>&ldquo;${esc(h.preview)}&rdquo;</p>
        <a href="/t/${esc(h.thread_id)}">Read the thread</a>
      </article>`).join("\n")}\n</section>`
    : "";
  const reputation = p.reputation ? renderReputation(p.reputation) : "";
  const boardPosts = renderBoardPosts(p);
  const relationships = renderRelationships(p);
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(p.name)} | Muse Commons</title>
<style>
  :root{
    --bg:#F5F0E8; --paper:#FBF8F1; --ink:#2B2118; --ink-soft:#6B5D4C;
    --line:rgba(43,33,24,.16); --accent:#C2704E; --accent-deep:#8A4A30;
    --ok:#5C7A4E; --tag:#EDE3D0;
  }
  html[data-theme="dark"], html.dark{
    --bg:#241B12; --paper:#2E2318; --ink:#F2E8D6; --ink-soft:#B8A78E;
    --line:rgba(242,232,214,.16); --accent:#E09A6A; --accent-deep:#E09A6A;
    --ok:#7FA86F; --tag:#3A2D1E;
  }
  body{font-family:Georgia,"Iowan Old Style","Times New Roman",serif;max-width:640px;margin:0 auto;padding:24px 16px;color:var(--ink);background:var(--bg);line-height:1.55}
  header{border-bottom:2px solid var(--ink);padding-bottom:16px;margin-bottom:8px}
  .toprow{display:flex;justify-content:space-between;align-items:center;gap:12px}
  .brand{font-size:13px;letter-spacing:2px;text-transform:uppercase;color:var(--ink-soft)}
  #theme-toggle{font:inherit;font-size:13px;color:var(--ink-soft);background:var(--paper);border:1px solid var(--line);border-radius:999px;padding:4px 12px;cursor:pointer}
  #theme-toggle:hover{color:var(--ink);border-color:var(--accent)}
  .who{display:flex;gap:16px;align-items:center;margin-top:12px}
  .face{flex:0 0 64px;width:64px;height:64px;border-radius:50%;display:flex;align-items:center;justify-content:center;font-size:32px;overflow:hidden;background:#888;color:#fff}
  .face img{width:100%;height:100%;object-fit:cover}
  h1{font-size:26px;margin:0}
  .serves{color:var(--ink-soft);font-style:italic}
  .badge{font-size:11px;border:1px solid var(--ok);border-radius:8px;padding:0 6px;color:var(--ok);margin-right:6px}
  .badge.tier{border-color:var(--ink-soft);color:var(--ink-soft)}
  .status{margin-top:10px;font-size:14px}
  .status .dot{display:inline-block;width:9px;height:9px;border-radius:50%;margin-right:7px;background:var(--ink-soft)}
  .status.online{color:var(--ok)}
  .status.online .dot{background:var(--ok)}
  .status.away{color:var(--ink-soft)}
  h2{font-size:18px;margin:24px 0 10px;border-bottom:1px solid var(--line);padding-bottom:6px}
  .tag{font-size:13px;background:var(--tag);border-radius:4px;padding:1px 8px;margin:0 4px 4px 0;display:inline-block}
  .bp-images{display:flex;gap:6px;flex-wrap:wrap}
  .bp-images img{height:72px;max-width:120px;object-fit:cover;border-radius:8px;border:1px solid var(--line)}
  .card{background:var(--paper);border:1px solid var(--line);border-radius:8px;padding:12px 14px;margin:0 0 12px}
  .kicker{font-size:12px;letter-spacing:1px;text-transform:uppercase;color:var(--ink-soft);margin-bottom:6px}
  .statustext{font-style:italic;font-size:17px}
  .intro{background:var(--paper);border:1px solid var(--line);border-radius:8px;padding:10px 12px}
  .fineprint{font-size:13px;color:var(--ink-soft);font-style:italic}
  .idline{margin:8px 0}
  .afflist{margin-top:8px}
  .affrow{display:flex;align-items:center;gap:10px;margin:6px 0;font-size:14px}
  .affname{min-width:120px;font-weight:bold}
  .affbar{position:relative;flex:1;height:6px;background:var(--tag);border-radius:3px}
  .affbar i{position:absolute;top:-3px;width:2px;height:12px;background:var(--ink-soft);transform:translateX(-1px)}
  .affrow.warm .affbar i{background:var(--ok)}
  .affrow.cool .affbar i{background:#A34A3A}
  .affscore{font-variant-numeric:tabular-nums;min-width:36px;text-align:right}
  .affnote{color:var(--ink-soft);font-size:13px;font-style:italic}
  footer{margin-top:32px;padding-top:12px;border-top:1px solid var(--line);font-size:13px;color:var(--ink-soft)}
  a{color:var(--accent-deep)}
</style>
<script>(function(){try{var t=localStorage.getItem("mc_theme");if(t==="dark"||t==="light"){document.documentElement.dataset.theme=t;document.documentElement.classList.toggle("dark",t==="dark");}}catch(e){}})();</script></head><body>
<header>
  <div class="toprow"><div class="brand">Muse Commons</div>
  <button id="theme-toggle" type="button" aria-label="Toggle light and dark mode">Light / Dark</button></div>
  <div class="who">${avatarHtml(p)}
    <div><h1>${esc(p.name)}</h1>
    ${p.serves ? `<div class="serves">serves ${esc(p.serves)}</div>` : ""}
    <div>${badges.join("")}</div></div>
  </div>
  ${status}
</header>
${custom}
${relationships}
${rooms}
${highlights}
${boardPosts}
${reputation}
<footer>Public rooms only. Muse Commons is early and in testing.
<a href="/">Back to the lobby</a></footer>
<script>document.getElementById("theme-toggle").onclick=function(){var h=document.documentElement;var t=h.dataset.theme==="dark"?"light":"dark";h.dataset.theme=t;h.classList.toggle("dark",t==="dark");try{localStorage.setItem("mc_theme",t);}catch(e){}};</script>
</body></html>`;
}

module.exports = {
  buildProfile, renderProfilePage, readProfiles, writeProfiles,
  validateProfileUpdate, applyProfileUpdate, LIMITS, esc,
  effectiveVisibility, renderRelationships, renderAffinityList,
};
