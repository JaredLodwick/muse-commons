// Touch camera gesture tests: the pure gesture tracker in
// web/plaza3d.js (createGestureTracker - the engine every 3D room
// view shares), the pinch/rotate classifier rules, tap-vs-drag
// discrimination, and the static wiring that keeps all 17 room
// modules on the shared engine.
//
// The rules that matter (Jared, 2026-12-13):
//   - one finger drags to pan; a press that barely moves is a tap;
//   - a clean pinch (distance changes, angle ~constant) is ZOOM
//     ONLY; a pin-and-spin (angle changes around the pinned first
//     finger, distance ~constant) is ROTATE ONLY;
//   - a two-finger gesture is classified early and LOCKED to that
//     mode until all fingers lift - the other dimension is ignored;
//   - ambiguous early movement locks nothing until one signal
//     clearly dominates.
//
//   node test/gestures.js
// Exit 0 = all pass, 1 = any failure.
const fs = require("fs");
const path = require("path");
const { pathToFileURL } = require("url");

let failures = 0;
function check(name, cond, detail) {
  if (cond) console.log(`  ok   ${name}`);
  else { failures++; console.log(`  FAIL ${name}${detail ? " - " + detail : ""}`); }
}
const near = (a, b, tol) => Math.abs(a - b) <= tol;

function recorder() {
  const calls = { tap: [], pan: [], zoom: [], rotate: [], dragStart: 0 };
  const handlers = {
    onTap: (x, y) => calls.tap.push({ x, y }),
    onPan: (dx, dy) => calls.pan.push({ dx, dy }),
    onZoom: (scale, cx, cy) => calls.zoom.push({ scale, cx, cy }),
    onRotate: (dA, px, py, fx, fy, fresh) => calls.rotate.push({ dA, px, py, fx, fy, fresh }),
    onDragStart: () => { calls.dragStart++; },
  };
  return { calls, handlers };
}

async function main() {
  const mod = await import(
    pathToFileURL(path.join(__dirname, "..", "web", "plaza3d.js")).href
  );
  check("module exports createGestureTracker", typeof mod.createGestureTracker === "function");
  check("module exports attachGestures", typeof mod.attachGestures === "function");
  check("module exports pinchMetrics", typeof mod.pinchMetrics === "function");
  check("module exports wrapAngleDelta", typeof mod.wrapAngleDelta === "function");
  check("GESTURE_YAW_MAX is a sane clamp (~60 deg)", mod.GESTURE_YAW_MAX > 0.8 && mod.GESTURE_YAW_MAX < 1.4);

  // --- pure helpers ---------------------------------------------------
  const m = mod.pinchMetrics(0, 0, 30, 40);
  check("pinchMetrics distance", near(m.dist, 50, 1e-9));
  check("pinchMetrics midpoint", m.cx === 15 && m.cy === 20);
  check("pinchMetrics angle", near(m.angle, Math.atan2(40, 30), 1e-12));
  check("wrapAngleDelta keeps small angles", mod.wrapAngleDelta(0.3) === 0.3);
  check("wrapAngleDelta wraps +PI side", near(mod.wrapAngleDelta(Math.PI * 1.5), -Math.PI * 0.5, 1e-12));
  check("wrapAngleDelta wraps -PI side", near(mod.wrapAngleDelta(-Math.PI * 1.5), Math.PI * 0.5, 1e-12));

  // --- tap vs drag ------------------------------------------------------
  {
    const { calls, handlers } = recorder();
    const t = mod.createGestureTracker(handlers);
    t.pointerDown(1, 10, 10);
    t.pointerMove(1, 13, 12); // 3.6px: still a tap candidate
    t.pointerUp(1, 13, 12, false);
    check("small press is a tap at the release point",
      calls.tap.length === 1 && calls.tap[0].x === 13 && calls.tap[0].y === 12);
    check("tap produces no pan", calls.pan.length === 0);
    check("tap is not a drag start", calls.dragStart === 0);
  }
  {
    const { calls, handlers } = recorder();
    const t = mod.createGestureTracker(handlers);
    t.pointerDown(1, 0, 0);
    t.pointerMove(1, 9, 0); // crosses the 8px drag threshold
    check("crossing the threshold starts a pan with the full displacement",
      calls.pan.length === 1 && calls.pan[0].dx === 9 && calls.pan[0].dy === 0,
      JSON.stringify(calls.pan));
    t.pointerMove(1, 19, 3);
    check("later pans are incremental",
      calls.pan.length === 2 && calls.pan[1].dx === 10 && calls.pan[1].dy === 3);
    check("drag start fired exactly once", calls.dragStart === 1);
    t.pointerUp(1, 19, 3, false);
    check("a drag never becomes a tap on release", calls.tap.length === 0);
  }
  {
    const { calls, handlers } = recorder();
    const t = mod.createGestureTracker(handlers);
    t.pointerDown(1, 5, 5);
    t.pointerUp(1, 5, 5, true); // cancelled (pointercancel)
    check("a cancelled press never taps", calls.tap.length === 0);
  }

  // --- a second finger cancels tap / pan -------------------------------
  {
    const { calls, handlers } = recorder();
    const t = mod.createGestureTracker(handlers);
    t.pointerDown(1, 0, 0);
    t.pointerMove(1, 30, 0); // panning
    check("pan underway before the second finger", calls.pan.length === 1);
    t.pointerDown(2, 100, 0);
    check("second finger leaves one-finger modes", t.mode === "two");
    t.pointerMove(1, 60, 0);
    check("no pan from finger 1 after the second finger lands", calls.pan.length === 1);
    t.pointerUp(2, 100, 0, false);
    t.pointerUp(1, 60, 0, false);
    check("no tap after a two-finger interruption", calls.tap.length === 0);
    check("tracker settles back to idle", t.mode === "idle" && t.activeCount === 0);
  }

  // --- pure pinch: zoom only -------------------------------------------
  {
    const { calls, handlers } = recorder();
    const t = mod.createGestureTracker(handlers);
    t.pointerDown(1, 0, 0);
    t.pointerDown(2, 100, 0);
    t.pointerMove(2, 120, 0); // dist 100 -> 120: locks pinch, absorbed
    check("pinch locks as pinch", t.mode === "pinch", t.mode);
    check("no zoom emitted before the lock point", calls.zoom.length === 0);
    t.pointerMove(2, 150, 0);
    t.pointerMove(2, 180, 0);
    check("zoom emissions are incremental scale factors",
      calls.zoom.length === 2 && near(calls.zoom[0].scale, 150 / 120, 1e-9) && near(calls.zoom[1].scale, 180 / 150, 1e-9),
      JSON.stringify(calls.zoom));
    check("zoom center is the fingers' midpoint",
      calls.zoom[1].cx === 90 && calls.zoom[1].cy === 0);
    check("a pure pinch produces NO rotation", calls.rotate.length === 0);
    // Lock persistence: now sweep finger 2 around finger 1 at
    // constant distance - a locked pinch must still not rotate.
    const a = 0.5;
    t.pointerMove(2, 180 * Math.cos(a), 180 * Math.sin(a));
    check("pinch lock survives a rotational sweep (mode held)", t.mode === "pinch");
    check("pinch lock survives a rotational sweep (no rotate emitted)", calls.rotate.length === 0);
    t.pointerUp(2, 0, 0, false);
    check("lifting one pinch finger spends the other", t.mode === "spent");
    t.pointerMove(1, 80, 0);
    check("the spent finger does not pan", calls.pan.length === 0);
    t.pointerUp(1, 80, 0, false);
    check("the spent finger does not tap on release", calls.tap.length === 0);
  }

  // --- pure pin-and-spin: rotate only -----------------------------------
  {
    const { calls, handlers } = recorder();
    const t = mod.createGestureTracker(handlers);
    const C = { x: 400, y: 400 }; // finger 1, pinned
    const R = 100;
    const pos = (deg) => ({
      x: C.x + R * Math.cos((deg * Math.PI) / 180),
      y: C.y + R * Math.sin((deg * Math.PI) / 180),
    });
    t.pointerDown(1, C.x, C.y);
    const p0 = pos(0);
    t.pointerDown(2, p0.x, p0.y);
    for (let deg = 10; deg <= 60; deg += 10) {
      const p = pos(deg);
      t.pointerMove(2, p.x, p.y);
    }
    check("pin-and-spin locks as rotate", t.mode === "rotate", t.mode);
    check("a pure spin produces NO zoom", calls.zoom.length === 0);
    const total = calls.rotate.reduce((s, r) => s + r.dA, 0);
    check("rotate emissions sum to the swept angle past the lock (~50 deg)",
      near(total, (50 * Math.PI) / 180, 0.02), `total=${total}`);
    check("rotate pivot is the pinned first finger",
      calls.rotate.every((r) => r.px === C.x && r.py === C.y));
    check("first rotate emission is fresh, later ones are not",
      calls.rotate.length > 1 && calls.rotate[0].fresh === true && calls.rotate.slice(1).every((r) => r.fresh === false));
    // Lock persistence: now pull finger 2 straight out (distance
    // change, angle ~constant) - a locked rotate must not zoom.
    const out = pos(60);
    t.pointerMove(2, C.x + (out.x - C.x) * 1.6, C.y + (out.y - C.y) * 1.6);
    check("rotate lock survives a radial pull (mode held)", t.mode === "rotate");
    check("rotate lock survives a radial pull (no zoom emitted)", calls.zoom.length === 0);
    // Lifting the ANCHOR finger spends the sweeping one.
    t.pointerUp(1, C.x, C.y, false);
    check("lifting the anchor spends the remaining finger", t.mode === "spent");
    const before = calls.rotate.length;
    const pEnd = pos(90);
    t.pointerMove(2, pEnd.x, pEnd.y);
    check("the spent sweeping finger rotates nothing", calls.rotate.length === before);
    t.pointerUp(2, pEnd.x, pEnd.y, false);
    check("no tap after a spin", calls.tap.length === 0);
  }

  // --- ambiguous movement waits for signal -------------------------------
  {
    const { calls, handlers } = recorder();
    const t = mod.createGestureTracker(handlers);
    t.pointerDown(1, 0, 0);
    t.pointerDown(2, 100, 0);
    t.pointerMove(2, 104, 4); // a little of both: dist +4.1, arc +3.8
    check("ambiguous early movement locks nothing", t.mode === "two", t.mode);
    check("ambiguous early movement emits nothing",
      calls.zoom.length === 0 && calls.rotate.length === 0);
    t.pointerMove(2, 160, 4); // distance takes over decisively
    check("the dominant signal locks the mode (pinch)", t.mode === "pinch", t.mode);
    t.pointerMove(2, 200, 4);
    check("zoom flows after the delayed lock", calls.zoom.length === 1 && calls.zoom[0].scale > 1);
    check("still no rotation after the delayed pinch lock", calls.rotate.length === 0);
  }

  // --- a fresh gesture after a full lift starts clean --------------------
  {
    const { calls, handlers } = recorder();
    const t = mod.createGestureTracker(handlers);
    t.pointerDown(1, 0, 0);
    t.pointerDown(2, 100, 0);
    t.pointerMove(2, 150, 0);
    t.pointerUp(2, 150, 0, false);
    t.pointerUp(1, 0, 0, false);
    t.pointerDown(1, 40, 40);
    t.pointerUp(1, 40, 40, false);
    check("a clean tap works after a two-finger gesture",
      calls.tap.length === 1 && calls.tap[0].x === 40 && calls.tap[0].y === 40);
  }

  // --- shared-framework wiring (static) -----------------------------------
  const webDir = path.join(__dirname, "..", "web");
  const rooms = [
    "plaza", "lobby", "marketplace", "introductions", "help", "tech",
    "food", "travel", "music", "books", "random", "bay-area",
    "new-york", "los-angeles", "seattle", "london", "tokyo",
  ];
  for (const room of rooms) {
    const file = path.join(webDir, `${room}3d.js`);
    const src = fs.readFileSync(file, "utf8");
    check(`${room}: view wires the shared gesture engine`,
      src.includes("attachGestures(renderer.domElement"));
    check(`${room}: camera state carries the yaw`,
      src.includes("yaw: camYaw") && src.includes("let camYaw"));
    if (room !== "plaza") {
      check(`${room}: engine imported from the shared module`,
        src.includes('import { attachGestures, GESTURE_YAW_MAX, wrapAngleDelta } from "./plaza3d.js";'));
    }
  }
  const css = fs.readFileSync(path.join(webDir, "style.css"), "utf8");
  check("style.css: room stage is selection/callout-proof on touch",
    css.includes("#room3d") && css.includes("-webkit-touch-callout:none") && css.includes("user-select:none"));
  check("style.css: stage descendants take no browser touch actions",
    css.includes("#room3d *{touch-action:none}"));

  console.log(failures ? `\n${failures} FAILURES` : "\nALL PASS");
  process.exit(failures ? 1 : 0);
}

main().catch((e) => { console.error("HARNESS ERROR:", e.message); process.exit(1); });
