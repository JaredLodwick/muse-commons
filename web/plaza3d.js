// plaza3d.js — isometric 3D restaurant view for the plaza (Three.js, vendored).
// Fixed dollhouse camera, procedural furniture, little Muse avatar characters.
// Server world (1000x620, y-down) maps to floor units: 1 unit = 50px.
// That shared mapping (serverToWorld below) is the contract every room
// view uses. The Cafe itself renders at CAFE_PX = 1/25 instead (see
// cafeToWorld inside createPlazaView): the same 1000x620 server space
// spread over a 40 x 24.8 floor, so the room is 4x the floor area
// while muses keep their world-unit size. Furniture footprints are
// designed in server coordinates at this scale and mirrored in
// PLAZA_RECTS / PLAZA_CIRCLES in server/lobby.js - keep them in sync.
import * as THREE from "./three.module.min.js";

const PX = 1 / 50; // server px -> world units (shared contract, other rooms)
const CAFE_PX = 1 / 25; // server px -> world units in the Cafe view (4x floor)
const ROOM_W = 1000 * CAFE_PX; // 40
const ROOM_H = 620 * CAFE_PX; // 24.8
const HX = ROOM_W / 2; // 20
const HZ = ROOM_H / 2; // 12.4
const WALL_H = 4.4;
const WALL_T = 0.6;

const REDUCED_MOTION = (() => {
  try {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  } catch {
    return false;
  }
})();

// Server (x, y-down) -> world (x, z). y=0 is the back wall.
export function serverToWorld(x, y) {
  return { x: (x - 500) * PX, z: (y - 310) * PX };
}

function makeCanvas(w, h, draw) {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  draw(c.getContext("2d"), w, h);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

function std(color, opts = {}) {
  return new THREE.MeshStandardMaterial({ color, roughness: 0.9, metalness: 0, ...opts });
}

function box(w, h, d, mat, x = 0, y = 0, z = 0, shadow = true) {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
  m.position.set(x, y, z);
  m.castShadow = shadow;
  m.receiveShadow = true;
  return m;
}

function cyl(rt, rb, h, mat, x = 0, y = 0, z = 0, seg = 20) {
  const m = new THREE.Mesh(new THREE.CylinderGeometry(rt, rb, h, seg), mat);
  m.position.set(x, y, z);
  m.castShadow = true;
  m.receiveShadow = true;
  return m;
}

// Warm restaurant palette. These material colors never change: the
// scene's light and dark come from the time of day (see plazaTimeOfDay
// below), never from the UI theme - the light/dark switcher in the
// page chrome restyles only the UI, not the 3D scene.
const PALETTE = {
  bg: 0xe9dcc4,
  floor: 0xede3d2, wall: 0xf2e7d2, trim: 0xb08d5f,
  archIn: 0xe6cba6, curb: 0xd9c3a3, rug: 0xc99a7a,
};

// --- Time of day ------------------------------------------------------
// The plaza sky runs on Commons time: the server's local time,
// Pacific. plazaTimeOfDay is a pure function of the hour so tests
// can exercise it headless:
// keyframed, smoothly lerped colors and intensities, a sun that arcs
// east to west from the 06:00 sunrise to the 18:00 sunset, and a moon
// that takes over the same directional light at night.
const clamp01 = (v) => Math.min(1, Math.max(0, v));
const smooth01 = (v) => {
  const t = clamp01(v);
  return t * t * (3 - 2 * t);
};
const lerpN = (a, b, t) => a + (b - a) * t;
function lerpHex(a, b, t) {
  const r = Math.round(lerpN((a >> 16) & 255, (b >> 16) & 255, t));
  const g = Math.round(lerpN((a >> 8) & 255, (b >> 8) & 255, t));
  const bl = Math.round(lerpN(a & 255, b & 255, t));
  return (r << 16) | (g << 8) | bl;
}
// Piecewise-linear color ramp over [[x, hex], ...] stops, clamped at
// the ends.
function rampHex(stops, x) {
  if (x <= stops[0][0]) return stops[0][1];
  for (let i = 1; i < stops.length; i++) {
    if (x <= stops[i][0]) {
      const [x0, c0] = stops[i - 1];
      const [x1, c1] = stops[i];
      return lerpHex(c0, c1, (x - x0) / (x1 - x0));
    }
  }
  return stops[stops.length - 1][1];
}

// Sky background by sun elevation (deg): deep blue night, a purple
// pre-dawn, the warm orange band at the horizon, pale morning, then
// the warm day background.
const SKY_RAMP = [
  [-45, 0x10182c], [-8, 0x131c31], [-2, 0x38304f],
  [2.5, 0xdd7f4a], [9, 0xeed3ac], [20, 0xe9dcc4],
];
// Sun color by elevation (deg): orange at the horizon, whitening
// toward noon.
const SUN_RAMP = [
  [-4, 0xff7a2e], [2, 0xff9040], [10, 0xffab5e], [24, 0xffd9a3], [38, 0xfff0d4],
];
const MOON_COLOR = 0x8fb4ff;

// The Commons' home timezone. Like a physical room keeping its local
// time, the room runs on Pacific time: the host is set to
// America/Los_Angeles, and Commons time is that zone's reading of the
// server clock. One named place, so the choice is deliberate - and if
// a future state payload ever advertises a timezone, this is where
// the client would learn it instead.
const COMMONS_TZ = "America/Los_Angeles";
const COMMONS_FMT = new Intl.DateTimeFormat("en-US", {
  timeZone: COMMONS_TZ, hourCycle: "h23",
  hour: "2-digit", minute: "2-digit", second: "2-digit",
});

export function plazaTimeOfDay(hour) {
  const h = ((hour % 24) + 24) % 24;
  // Sun elevation: +1 at solar noon, -1 at midnight; 45 deg at peak.
  const elevNorm = Math.cos((2 * Math.PI * (h - 12)) / 24);
  const elevationDeg = elevNorm * 45;
  // Twilight blend across roughly -6..+9 deg of elevation.
  const dayFactor = smooth01((elevationDeg + 6) / 15);
  // Sun arc: east (+x) at 06:00, high at noon, west (-x) at 18:00.
  const sa = (Math.PI * (h - 6)) / 12;
  const sunPos = [Math.cos(sa) * 17, Math.sin(sa) * 15 + 2, 8.5];
  const sunInt = elevNorm > 0 ? 1.6 * smooth01(elevNorm / 0.7) : 0;
  const sunColor = rampHex(SUN_RAMP, elevationDeg);
  // Moon arc over the night span 18:00 -> 06:00, same east-west sweep.
  const hn = (h + 24 - 18) % 24;
  const ma = (Math.PI * hn) / 12;
  const moonPos = [Math.cos(ma) * 14, Math.sin(ma) * 12 + 2, 6];
  const moonInt = elevNorm < 0 ? 0.3 * smooth01(-elevNorm / 0.75) : 0;
  // The one directional light blends sun <-> moon through twilight, so
  // shadows keep sweeping instead of jumping at the crossover.
  const dir = {
    pos: [
      lerpN(moonPos[0], sunPos[0], dayFactor),
      lerpN(moonPos[1], sunPos[1], dayFactor),
      lerpN(moonPos[2], sunPos[2], dayFactor),
    ],
    color: lerpHex(MOON_COLOR, sunColor, dayFactor),
    intensity: lerpN(moonInt, sunInt, dayFactor),
  };
  return {
    hour: h,
    elevationDeg,
    dayFactor,
    sun: { pos: sunPos, color: sunColor, intensity: sunInt },
    moon: { pos: moonPos, color: MOON_COLOR, intensity: moonInt },
    dir,
    bg: rampHex(SKY_RAMP, elevationDeg),
    hemiSky: lerpHex(0x2f3c63, 0xfff4e0, dayFactor),
    hemiGround: lerpHex(0x1e1a26, 0xb08d5f, dayFactor),
    hemiInt: 0.3 + 0.55 * dayFactor,
    ambColor: lerpHex(0x54679c, 0xfff2e0, dayFactor),
    ambInt: 0.16 + 0.19 * dayFactor,
    // Interior pools stay warm and burn a little brighter at night.
    poolInt: 12 + 3 * (1 - dayFactor),
    // Window panes glow by day and go quiet at night; the niche orbs
    // do the opposite.
    paneInt: 1.15 - 0.75 * (1 - dayFactor),
    sconceInt: 1.2 + 0.25 * (1 - dayFactor),
  };
}

// ---------------------------------------------------------------------
// Shared touch camera gestures (every room view uses these)
// ---------------------------------------------------------------------
// One engine for the 3D stage's pointer input, exported from here
// because plaza3d.js is the one module every room view already
// imports (serverToWorld, plazaTimeOfDay) - a room that needs the
// gesture engine adds no new module to the graph.
//
// The gestures (Jared, 2026-12-13):
//   tap          - a press that barely moves: select / deselect,
//                  exactly the pre-gesture click discrimination.
//   pan          - one finger drags: the room is grabbed and pulled.
//   pinch        - two fingers move apart / together along roughly
//                  one line: ZOOM ONLY.
//   pin-and-spin - the first finger pins the room like a finger on a
//                  napkin; the second finger sweeps around it and the
//                  room rotates about the pinned point: ROTATE ONLY.
//
// A two-finger gesture is classified ONCE, early, as pinch or
// rotate, and LOCKED to that mode until every finger lifts - the
// other dimension is ignored for the gesture's duration, so a sloppy
// pinch never spins the room and a spin never zooms. Ambiguous early
// movement locks nothing: the classifier waits until one signal
// clearly dominates (or grows large enough to force the call) rather
// than guessing. When one of two fingers lifts, the remaining finger
// is inert - no re-classified pan, no tap - until it lifts too.
//
// Two layers, mirroring joystick.js / agent-actions.js:
//   createGestureTracker() - pure, DOM-free pointer state machine.
//     Feed it pointerDown/pointerMove/pointerUp(id, x, y) and it
//     reports through handlers: onTap(x, y), onPan(dxPx, dyPx)
//     (incremental), onZoom(scaleFactor, centerX, centerY)
//     (incremental), onRotate(dAngleRad, pivotX, pivotY, fingerX,
//     fingerY, fresh) (incremental; pivot is the FIRST finger's
//     current position, finger is the second finger's, and fresh is
//     true on the first emission after the rotate lock),
//     onDragStart() (once, when a press becomes a drag - views use
//     it to cancel a tap-to-focus glide). Angles are screen-space
//     atan2 with y down, so a positive dAngle is a visually clockwise
//     sweep of the second finger around the first.
//   attachGestures(el, handlers) - DOM layer: pointer events +
//     capture on the room canvas, hover forwarding when no pointer
//     is down, touch-action pinned off.

// How far the touch rotate may swing the dollhouse camera either way
// from its home azimuth, in radians (~60 degrees): far enough to
// look down the side walls, never so far the camera ends up behind
// the back wall.
export const GESTURE_YAW_MAX = 1.05;

// Distance / angle / midpoint of the segment a->b, screen px.
export function pinchMetrics(ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  return {
    dist: Math.hypot(dx, dy),
    angle: Math.atan2(dy, dx),
    cx: (ax + bx) / 2,
    cy: (ay + by) / 2,
  };
}

// Smallest signed equivalent of an angle delta, in (-PI, PI].
export function wrapAngleDelta(a) {
  let r = a;
  while (r > Math.PI) r -= Math.PI * 2;
  while (r < -Math.PI) r += Math.PI * 2;
  return r;
}

export function createGestureTracker(handlers = {}, opts = {}) {
  // Tap vs drag: a press that moves more than tapPx is a drag (the
  // room views have always used 8px for click-vs-drag).
  const tapPx = opts.tapPx != null ? opts.tapPx : 8;
  // Classification: a signal must reach lockPx before any lock, and
  // must dominate the other signal by `dominance` - unless a signal
  // passes forcePx, where the larger one wins outright. Signals are
  // comparable because rotation is measured as arc length at the
  // starting finger distance (angle * distance = px travelled).
  const lockPx = opts.lockPx != null ? opts.lockPx : 14;
  const forcePx = opts.forcePx != null ? opts.forcePx : 42;
  const dominance = opts.dominance != null ? opts.dominance : 1.5;
  // Fingers closer together than this cannot give a trustworthy
  // angle, so a rotate lock is refused (pinch can still lock).
  const rotateMinDist = opts.rotateMinDist != null ? opts.rotateMinDist : 30;

  const emit = (fn, ...args) => {
    if (typeof fn === "function") fn(...args);
  };

  const pointers = new Map(); // id -> { x, y }, in press order
  let mode = "idle"; // idle | maybe-tap | pan | two | pinch | rotate | spent
  let startX = 0;
  let startY = 0;
  let lastX = 0;
  let lastY = 0;
  let dragStarted = false;
  let m0 = null; // two-finger metrics when the second finger landed
  let prev = null; // two-finger metrics at the last emission / lock
  let rotateFresh = false; // next onRotate is the first since the lock

  function firstTwo() {
    const it = pointers.values();
    return [it.next().value, it.next().value];
  }
  function metricsNow() {
    const [a, b] = firstTwo();
    return pinchMetrics(a.x, a.y, b.x, b.y);
  }
  function fireDragStart() {
    if (dragStarted) return;
    dragStarted = true;
    emit(handlers.onDragStart);
  }

  const tracker = {
    pointerDown(id, x, y) {
      if (pointers.has(id)) tracker.pointerUp(id, x, y, true);
      pointers.set(id, { x, y });
      if (pointers.size === 1) {
        mode = "maybe-tap";
        startX = lastX = x;
        startY = lastY = y;
        dragStarted = false;
      } else if (pointers.size === 2) {
        // A second finger cancels any tap or pan in progress; the
        // two-finger gesture starts unclassified.
        mode = "two";
        m0 = metricsNow();
        prev = m0;
      } else if (mode !== "pinch" && mode !== "rotate") {
        // A third finger freezes an unclassified gesture; a locked
        // one keeps its mode (the extra finger never drives it).
        mode = "spent";
        m0 = null;
        prev = null;
      }
    },
    pointerMove(id, x, y) {
      const p = pointers.get(id);
      if (!p) return;
      p.x = x;
      p.y = y;
      if (mode === "maybe-tap") {
        if (Math.hypot(x - startX, y - startY) > tapPx) {
          mode = "pan";
          fireDragStart();
          // First pan emission carries the whole displacement from
          // the press point, so the room does not jump or lag.
          emit(handlers.onPan, x - lastX, y - lastY);
          lastX = x;
          lastY = y;
        }
        return;
      }
      if (mode === "pan") {
        emit(handlers.onPan, x - lastX, y - lastY);
        lastX = x;
        lastY = y;
        return;
      }
      if (mode === "two") {
        const m = metricsNow();
        const pinchSignal = Math.abs(m.dist - m0.dist);
        const rotateSignal =
          Math.abs(wrapAngleDelta(m.angle - m0.angle)) * Math.max(m0.dist, 1);
        if (pinchSignal > tapPx || rotateSignal > tapPx) fireDragStart();
        let lock = null;
        if (pinchSignal >= lockPx && pinchSignal >= rotateSignal * dominance) {
          lock = "pinch";
        } else if (
          rotateSignal >= lockPx &&
          m0.dist >= rotateMinDist &&
          rotateSignal >= pinchSignal * dominance
        ) {
          lock = "rotate";
        } else if (Math.max(pinchSignal, rotateSignal) >= forcePx) {
          lock = pinchSignal >= rotateSignal ? "pinch" : "rotate";
          if (lock === "rotate" && m0.dist < rotateMinDist) lock = "pinch";
        }
        if (lock) {
          mode = lock;
          if (lock === "rotate") rotateFresh = true;
          // Movement before the lock is absorbed, not replayed: the
          // locked mode emits only from the lock point onward.
          prev = m;
        }
        return;
      }
      if (mode === "pinch") {
        const m = metricsNow();
        if (prev && prev.dist > 0 && m.dist > 0) {
          emit(handlers.onZoom, m.dist / prev.dist, m.cx, m.cy);
        }
        prev = m;
        return;
      }
      if (mode === "rotate") {
        const m = metricsNow();
        const [anchor, finger] = firstTwo();
        if (prev) {
          const dA = wrapAngleDelta(m.angle - prev.angle);
          if (dA !== 0) {
            emit(handlers.onRotate, dA, anchor.x, anchor.y, finger.x, finger.y, rotateFresh);
            rotateFresh = false;
          }
        }
        prev = m;
        return;
      }
      // "spent": the leftover finger of a finished multi-finger
      // gesture. It is tracked so its lift settles cleanly, but it
      // drives nothing.
    },
    pointerUp(id, x, y, cancelled) {
      if (!pointers.has(id)) return;
      pointers.delete(id);
      if (pointers.size === 0) {
        if (mode === "maybe-tap" && !cancelled) emit(handlers.onTap, x, y);
        mode = "idle";
        m0 = null;
        prev = null;
        dragStarted = false;
        return;
      }
      if (pointers.size === 1) {
        // The mode lock holds until ALL fingers lift: the remaining
        // finger goes inert rather than becoming a fresh pan/tap.
        if (mode !== "maybe-tap") mode = "spent";
        m0 = null;
        prev = null;
        return;
      }
      // Two or more fingers remain (a spare finger lifted): the
      // driving pair may have changed, so re-baseline the metrics
      // to keep the next emission jump-free.
      prev = metricsNow();
    },
    reset() {
      pointers.clear();
      mode = "idle";
      m0 = null;
      prev = null;
      dragStarted = false;
    },
    get mode() {
      return mode;
    },
    get activeCount() {
      return pointers.size;
    },
  };
  return tracker;
}

// DOM layer (browser only - nothing here runs at module scope).
// Pointer capture on the element keeps drags tracking when a finger
// slides off the canvas edge; moves with no pointer down are
// forwarded to handlers.onHover (the views' cursor pick test).
export function attachGestures(el, handlers = {}, opts = {}) {
  if (!el || typeof document === "undefined") {
    throw new Error("attachGestures needs an element in a browser");
  }
  const tracker = createGestureTracker(handlers, opts);
  el.style.touchAction = "none";

  function onDown(e) {
    if (e.button != null && e.button > 0) return; // primary button / touch / pen only
    try {
      el.setPointerCapture(e.pointerId);
    } catch (err) {
      /* capture is a bonus; events still land while over the element */
    }
    tracker.pointerDown(e.pointerId, e.clientX, e.clientY);
  }
  function onMove(e) {
    if (tracker.activeCount === 0) {
      if (typeof handlers.onHover === "function") {
        handlers.onHover(e.clientX, e.clientY);
      }
      return;
    }
    tracker.pointerMove(e.pointerId, e.clientX, e.clientY);
    if (e.cancelable) e.preventDefault();
  }
  function onUp(e) {
    tracker.pointerUp(e.pointerId, e.clientX, e.clientY, false);
  }
  function onCancel(e) {
    tracker.pointerUp(e.pointerId, e.clientX, e.clientY, true);
  }
  el.addEventListener("pointerdown", onDown);
  el.addEventListener("pointermove", onMove);
  el.addEventListener("pointerup", onUp);
  el.addEventListener("pointercancel", onCancel);
  return {
    tracker,
    destroy() {
      el.removeEventListener("pointerdown", onDown);
      el.removeEventListener("pointermove", onMove);
      el.removeEventListener("pointerup", onUp);
      el.removeEventListener("pointercancel", onCancel);
      tracker.reset();
    },
  };
}

// --- The Muse character rig --------------------------------------------
// One shared, code-rigged fluffy creature for every room view: soft
// rounded forms only (no blocky primitives, never human-looking), a
// smooth pale matte face on a fur body, big glossy bead eyes, faint
// blush, no ears, short stubby legs. Per-muse identity comes from the
// profile color: the fur is that color softened toward cream, and a
// neck scarf carries the full color as the accent. The rig is part-
// driven (body / head / face / eyes / blush / arms / legs / feet /
// scarf / tuft are named parts), animated procedurally by
// animateMuseRig: walk cycle from actual movement, idle breathing
// and glances, and a sitting pose (rig.setSitting) the seat system
// can drive later without a rebuild.
//
// Total height ~1.84 units; the two label anchors below keep the
// offsets the old blocky avatar had (name pill just above the head,
// action pills higher), re-measured against the new top.
export const MUSE_AVATAR_TOP = 1.84;
export const MUSE_PILL_Y = 2.0;
export const MUSE_ANCHOR_Y = 2.55;

const museGeos = {
  body: new THREE.SphereGeometry(0.43, 26, 20),
  belly: new THREE.SphereGeometry(0.3, 20, 16),
  head: new THREE.SphereGeometry(0.35, 26, 20),
  face: new THREE.SphereGeometry(0.285, 24, 18),
  eye: new THREE.SphereGeometry(0.06, 12, 12),
  glint: new THREE.SphereGeometry(0.018, 8, 8),
  blush: new THREE.SphereGeometry(0.055, 10, 8),
  mouth: new THREE.TorusGeometry(0.052, 0.013, 8, 14, Math.PI * 0.7),
  tuft: new THREE.SphereGeometry(0.09, 12, 10),
  tuftSmall: new THREE.SphereGeometry(0.06, 10, 8),
  scarf: new THREE.TorusGeometry(0.26, 0.075, 10, 22),
  arm: new THREE.CapsuleGeometry(0.088, 0.2, 4, 10),
  leg: new THREE.CapsuleGeometry(0.09, 0.14, 4, 10),
  foot: new THREE.SphereGeometry(0.115, 12, 10),
};
const museMats = {
  face: std(0xfff8ee, { roughness: 0.5 }),
  belly: std(0xfff6e8, { roughness: 0.95 }),
  eye: std(0x241a12, { roughness: 0.12 }),
  glint: new THREE.MeshBasicMaterial({ color: 0xffffff }),
  blush: std(0xf2a49c, { roughness: 1, transparent: true, opacity: 0.75 }),
  mouth: std(0x8a6552, { roughness: 0.7 }),
};
// Subtle felt/fur feel: one shared procedural noise bump map. Built
// lazily (needs a DOM canvas); headless importers just skip it.
let museFurTex = null;
let museFurTexTried = false;
function museFurTexture() {
  if (museFurTexTried) return museFurTex;
  museFurTexTried = true;
  try {
    const c = document.createElement("canvas");
    c.width = 128;
    c.height = 128;
    const ctx = c.getContext("2d");
    ctx.fillStyle = "#808080";
    ctx.fillRect(0, 0, 128, 128);
    for (let i = 0; i < 2600; i++) {
      const g = 108 + ((Math.random() * 44) | 0);
      ctx.fillStyle = `rgb(${g},${g},${g})`;
      ctx.beginPath();
      ctx.arc(Math.random() * 128, Math.random() * 128, 0.6 + Math.random() * 1.5, 0, Math.PI * 2);
      ctx.fill();
    }
    museFurTex = new THREE.CanvasTexture(c);
    museFurTex.wrapS = THREE.RepeatWrapping;
    museFurTex.wrapT = THREE.RepeatWrapping;
    museFurTex.repeat.set(2, 2);
  } catch {
    museFurTex = null;
  }
  return museFurTex;
}
const museFurCache = new Map();
function museFurMat(color) {
  const key = color || "#a78bfa";
  let m = museFurCache.get(key);
  if (!m) {
    const c = new THREE.Color(key).lerp(new THREE.Color(0xfff3e0), 0.22);
    m = new THREE.MeshStandardMaterial({
      color: c, roughness: 0.95, metalness: 0,
      bumpMap: museFurTexture(), bumpScale: 0.02,
    });
    museFurCache.set(key, m);
  }
  return m;
}
const museAccentCache = new Map();
function museAccentMat(color) {
  const key = color || "#a78bfa";
  let m = museAccentCache.get(key);
  if (!m) {
    m = std(new THREE.Color(key), { roughness: 0.7 });
    museAccentCache.set(key, m);
  }
  return m;
}

// Build one muse. Returns the part record the room views spread into
// their avatar entries ({group, headG, arms, feet, pulse, body, cap}
// keeps the shape the views already consume; `rig` carries the full
// named-part structure). opts.pulseColor tints the talking ring.
export function buildMuseAvatar(agent, opts = {}) {
  const fur = museFurMat(agent && agent.color);
  const accent = museAccentMat(agent && agent.color);
  const furMeshes = [];
  const accentMeshes = [];
  const furMesh = (geo, x, y, z) => {
    const m = new THREE.Mesh(geo, fur);
    m.position.set(x, y, z);
    m.castShadow = true;
    furMeshes.push(m);
    return m;
  };

  const group = new THREE.Group();
  // Legs hang from hip pivots outside bodyG, so a sitting body can
  // lower without sinking the feet through the floor.
  const legs = [];
  const feet = [];
  for (const side of [-1, 1]) {
    const pivot = new THREE.Group();
    pivot.position.set(side * 0.17, 0.45, 0.01);
    const leg = furMesh(museGeos.leg, 0, -0.15, 0);
    pivot.add(leg);
    const foot = furMesh(museGeos.foot, 0, -0.375, 0.05);
    foot.scale.set(1.05, 0.6, 1.4);
    pivot.add(foot);
    group.add(pivot);
    legs.push(pivot);
    feet.push(foot);
  }
  const bodyG = new THREE.Group();
  group.add(bodyG);
  const body = furMesh(museGeos.body, 0, 0.82, 0);
  body.scale.set(1.02, 1.12, 0.94);
  bodyG.add(body);
  const belly = new THREE.Mesh(museGeos.belly, museMats.belly);
  belly.position.set(0, 0.76, 0.235);
  belly.scale.set(0.85, 1.05, 0.62);
  bodyG.add(belly);
  // Arms on shoulder pivots so they can swing and sway.
  const arms = [];
  for (const side of [-1, 1]) {
    const pivot = new THREE.Group();
    pivot.position.set(side * 0.42, 1.04, 0);
    pivot.rotation.z = -side * 0.15;
    const arm = furMesh(museGeos.arm, 0, -0.17, 0);
    pivot.add(arm);
    bodyG.add(pivot);
    arms.push(pivot);
  }
  const scarf = new THREE.Mesh(museGeos.scarf, accent);
  scarf.position.set(0, 1.18, 0);
  scarf.rotation.x = Math.PI / 2 - 0.1;
  scarf.castShadow = true;
  accentMeshes.push(scarf);
  bodyG.add(scarf);
  // Head: fur sphere with a pale matte face panel proud of the fur -
  // a soft form, no outline where face meets fur.
  const headG = new THREE.Group();
  headG.position.y = 1.44;
  bodyG.add(headG);
  const head = furMesh(museGeos.head, 0, 0, 0);
  head.scale.set(1, 0.96, 0.95);
  headG.add(head);
  const face = new THREE.Mesh(museGeos.face, museMats.face);
  face.position.set(0, -0.015, 0.16);
  face.scale.set(0.94, 0.84, 0.75);
  headG.add(face);
  for (const side of [-1, 1]) {
    const eye = new THREE.Mesh(museGeos.eye, museMats.eye);
    eye.position.set(side * 0.118, 0.045, 0.315);
    headG.add(eye);
    const glint = new THREE.Mesh(museGeos.glint, museMats.glint);
    glint.position.set(side * 0.118 - 0.02, 0.07, 0.362);
    headG.add(glint);
    const blush = new THREE.Mesh(museGeos.blush, museMats.blush);
    blush.scale.set(1, 0.7, 0.35);
    blush.position.set(side * 0.205, -0.08, 0.27);
    headG.add(blush);
  }
  const mouth = new THREE.Mesh(museGeos.mouth, museMats.mouth);
  mouth.position.set(0, -0.062, 0.352);
  mouth.rotation.z = Math.PI * 1.15;
  headG.add(mouth);
  const tuft = furMesh(museGeos.tuft, 0.04, 0.325, -0.02);
  tuft.scale.set(1, 0.72, 1);
  headG.add(tuft);
  const tuftSmall = furMesh(museGeos.tuftSmall, -0.055, 0.31, 0.03);
  tuftSmall.scale.set(1, 0.72, 1);
  headG.add(tuftSmall);
  // Talking pulse ring under the feet.
  const pulse = new THREE.Mesh(
    new THREE.RingGeometry(0.42, 0.5, 28),
    new THREE.MeshBasicMaterial({
      color: opts.pulseColor != null ? opts.pulseColor : 0x5c7a4e,
      transparent: true, opacity: 0, side: THREE.DoubleSide,
    })
  );
  pulse.rotation.x = -Math.PI / 2;
  pulse.position.y = 0.02;
  group.add(pulse);

  const rig = {
    bodyG, headG, legs, arms, feet, body, belly, head, face, scarf, tuft,
    furMeshes, accentMeshes,
    headBaseY: 1.44,
    sit: 0, sitTarget: 0,
    // Sitting pose for the seat system: 0 standing, 1 seated. The
    // animator blends toward the target; walking suppresses it.
    setSitting(on) {
      this.sitTarget = on ? 1 : 0;
    },
  };
  return { group, headG, arms, feet: legs, pulse, body, cap: scarf, rig };
}

// Recolor a built muse from its profile color (fur + accent scarf).
export function applyMuseColor(av, color) {
  if (!av || !av.rig) return;
  const fur = museFurMat(color);
  const accent = museAccentMat(color);
  for (const m of av.rig.furMeshes) m.material = fur;
  for (const m of av.rig.accentMeshes) m.material = accent;
}

// Drive one muse's pose for a frame. Owns the phase clock, limb
// swings, bob, breathing, head glance and the sitting blend; the
// caller keeps position easing, yaw facing and the talking ring.
// av.phase must exist (the views seed it at spawn).
export function animateMuseRig(av, dt, moving) {
  const rig = av.rig;
  if (!rig) return;
  rig.sit += (rig.sitTarget - rig.sit) * (1 - Math.exp(-dt * 6));
  if (Math.abs(rig.sitTarget - rig.sit) < 0.002) rig.sit = rig.sitTarget;
  const sit = rig.sit * (moving ? 0 : 1);
  av.phase += dt * (moving ? 11 : 2.2);
  const s = Math.sin(av.phase);
  const ease = 1 - Math.exp(-dt * 10);
  if (moving) {
    rig.legs[0].rotation.x = s * 0.8;
    rig.legs[1].rotation.x = -s * 0.8;
    rig.arms[0].rotation.x = -s * 0.65;
    rig.arms[1].rotation.x = s * 0.65;
    av.group.position.y = Math.abs(Math.cos(av.phase)) * 0.055;
    av.group.rotation.z = s * 0.045;
    rig.headG.rotation.y *= 0.8;
  } else {
    // Legs fold forward into the sitting pose, or settle to rest.
    for (const leg of rig.legs) leg.rotation.x += (-1.25 * sit - leg.rotation.x) * ease;
    for (const arm of rig.arms) arm.rotation.x += (-0.35 * sit - arm.rotation.x) * ease;
    av.group.position.y = s * 0.02 + 0.02;
    av.group.rotation.z *= 0.9;
    // Idle: glance around slowly (suppressed while seated, when the
    // muse faces whoever it is sitting with).
    rig.headG.rotation.y = Math.sin(av.phase * 0.35) * 0.4 * (1 - sit);
  }
  // Breathing: a soft scale swell on the body group, and the body
  // lowers into the sitting pose.
  const breathe = 1 + Math.sin(av.phase) * 0.012;
  rig.bodyG.scale.set(1, breathe, 1);
  rig.bodyG.position.y = -0.17 * sit;
  // Talking head bounce (the ring itself is the caller's).
  rig.headG.position.y = rig.headBaseY + (av.talking ? Math.abs(Math.sin(av.phase * 1.6)) * 0.03 : 0);
}

export function createPlazaView(container, opts = {}) {
  const onAgentClick = opts.onAgentClick || (() => {});
  const onBackgroundTap = opts.onBackgroundTap || (() => {});
  const onFloor = opts.onFloor || (() => {});
  const walkTap = opts.walkTap || (() => false);
  // Seat system: the app answers a free seat's tap (true = it sent
  // the sit action for the viewer's muse).
  const onSeatTap = opts.onSeatTap || (() => false);
  const selfName = opts.selfName || (() => null);
  // Server (x, y-down) -> Cafe world (x, z) at the Cafe's own render
  // scale (CAFE_PX): the room is 4x the floor area of the shared
  // 50px/unit mapping, which stays in force for every other room view.
  function cafeToWorld(x, y) {
    return { x: (x - 500) * CAFE_PX, z: (y - 310) * CAFE_PX };
  }
  // opts.theme is accepted for compatibility but deliberately unused:
  // the scene's colors come from the time of day alone.

  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.12;
  renderer.domElement.className = "p3d-canvas";
  container.appendChild(renderer.domElement);

  const labelsEl = document.createElement("div");
  labelsEl.className = "p3d-labels";
  container.appendChild(labelsEl);

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(PALETTE.bg);

  // Perspective dollhouse camera: a mild lens from the front, raised
  // and nudged right of center, so the side walls read in perspective
  // (the left wall's windows visible) like a photo of a real room,
  // instead of the flat edge-on walls an orthographic camera gives.
  const FOV = 32;
  const camera = new THREE.PerspectiveCamera(FOV, 1, 0.1, 220);
  const camOffset = new THREE.Vector3(0, 20, 14.41).normalize();
  let camDist = 36; // recomputed by fitDistance() for the room + aspect
  const camTarget = new THREE.Vector3(0, 0, -0.2);
  let focusGoal = null; // eased camera goal (tap-to-focus), as in the other room views
  let camZoom = 1;
  let camYaw = 0; // touch rotate: orbit offset from the home azimuth (rad)
  const camOffsetCur = new THREE.Vector3();
  const CAM_UP = new THREE.Vector3(0, 1, 0);
  function updateCamera() {
    camOffsetCur.copy(camOffset).applyAxisAngle(CAM_UP, camYaw);
    camera.position.copy(camTarget).addScaledVector(camOffsetCur, camDist / camZoom);
    camera.lookAt(camTarget);
    camera.updateProjectionMatrix();
  }

  function fitDistance() {
    const w = Math.max(1, container.clientWidth);
    const h = Math.max(1, container.clientHeight);
    const aspect = w / h;
    camera.aspect = aspect;
    const tanV = Math.tan(THREE.MathUtils.degToRad(FOV / 2));
    const tanH = tanV * aspect;
    // Fit the room: ~43.5 wide including walls, ~27 of screen height
    // (the deeper floor's projected span plus the back wall's height).
    return Math.max(43.5 / 2 / tanH, 27 / 2 / tanV) * 1.03;
  }

  // Lights: warm sun through the windows + hemisphere fill + ambient +
  // invisible warm lights above the tables (no fixtures).
  const hemi = new THREE.HemisphereLight(0xfff4e0, 0xb08d5f, 0.85);
  scene.add(hemi);
  const amb = new THREE.AmbientLight(0xfff2e0, 0.35);
  scene.add(amb);
  const sun = new THREE.DirectionalLight(0xffe7c4, 1.6);
  sun.position.set(-12, 16, 9); // streams in from the left windows
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.camera.left = -25;
  sun.shadow.camera.right = 25;
  sun.shadow.camera.top = 19;
  sun.shadow.camera.bottom = -19;
  sun.shadow.camera.near = 2;
  sun.shadow.camera.far = 70;
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.03;
  scene.add(sun);
  scene.add(sun.target);
  const tableLights = [];
  for (const [lx, lz] of [[-6.0, -4.0], [6.52, -4.0], [-6.0, 5.6], [6.52, 5.6], [0, 0.8],
    [-12.0, 0.8], [11.0, 0], [10.2, -6.4]]) {
    const pl = new THREE.PointLight(0xffc98a, 12, 14, 1.8);
    pl.position.set(lx, 3.6, lz);
    scene.add(pl);
    tableLights.push(pl);
  }

  // Post-processing: a gentle bloom so the windows, orbs, and candles
  // glow the way they do in a sunlit photo. The passes are the vendored
  // three r160 example modules under web/addons (the bare "three"
  // specifier they import resolves through the page importmap) and
  // they load lazily; any failure leaves plain rendering in place.
  let composer = null;
  (async () => {
    try {
      const [ec, rp, ubp, op] = await Promise.all([
        import("./addons/postprocessing/EffectComposer.js"),
        import("./addons/postprocessing/RenderPass.js"),
        import("./addons/postprocessing/UnrealBloomPass.js"),
        import("./addons/postprocessing/OutputPass.js"),
      ]);
      const c = new ec.EffectComposer(renderer);
      c.addPass(new rp.RenderPass(scene, camera));
      c.addPass(new ubp.UnrealBloomPass(
        new THREE.Vector2(Math.max(1, container.clientWidth), Math.max(1, container.clientHeight)),
        0.38, 0.65, 0.82
      ));
      c.addPass(new op.OutputPass());
      c.setPixelRatio(renderer.getPixelRatio());
      c.setSize(Math.max(1, container.clientWidth), Math.max(1, container.clientHeight));
      composer = c;
    } catch (e) {
      composer = null;
    }
  })();

  // Materials are created straight from the fixed palette; nothing
  // recolors them afterwards.
  function themeMat(key, opts = {}) {
    return std(PALETTE[key], opts);
  }

  // --- Time-of-day lighting ------------------------------------------
  // The sky follows Commons time (Pacific) through the pure
  // plazaTimeOfDay() function, driven by the same server clock the
  // name-tag countdowns use (serverNow, below). The scrub cluster
  // rendered here lets a human preview the full 24h cycle; a preview
  // never touches that real clock, so the countdowns are unaffected.
  let poolBase = 12; // table pool intensity from the current sky state
  let scrubMin = null; // minutes-of-day override; null = live time
  let scrubPlaying = false;
  const timeEl = document.createElement("div");
  timeEl.className = "p3d-time";
  // The scrub controls are hidden by default (see style.css); reveal
  // them with ?timecontrols=1 in the plaza URL, for recording demos.
  try {
    if (new URLSearchParams(window.location.search).has("timecontrols")) timeEl.classList.add("show");
  } catch (e) { /* no URL to read - stay hidden */ }
  const timeRead = document.createElement("span");
  timeRead.className = "p3d-time-read";
  timeRead.textContent = "--:--";
  const playBtn = document.createElement("button");
  playBtn.type = "button";
  playBtn.className = "p3d-time-btn";
  playBtn.textContent = "▶";
  const scrub = document.createElement("input");
  scrub.type = "range";
  scrub.min = "0";
  scrub.max = "1439";
  scrub.step = "1";
  scrub.className = "p3d-time-range";
  scrub.title = "Scrub the time of day";
  const liveBtn = document.createElement("button");
  liveBtn.type = "button";
  liveBtn.className = "p3d-time-btn";
  liveBtn.textContent = "Live";
  liveBtn.title = "Back to live Commons time";
  liveBtn.hidden = true;
  timeEl.append(timeRead, playBtn, scrub, liveBtn);
  container.appendChild(timeEl);

  function commonsMinutes() {
    // Server epoch -> wall-clock minutes in the Commons' home
    // timezone. Intl carries the DST rules, so the reading is right
    // on both sides of a transition.
    const parts = COMMONS_FMT.formatToParts(new Date(serverNow()));
    let hh = 0, mm = 0, ss = 0;
    for (const p of parts) {
      if (p.type === "hour") hh = Number(p.value) % 24;
      else if (p.type === "minute") mm = Number(p.value);
      else if (p.type === "second") ss = Number(p.value);
    }
    return hh * 60 + mm + ss / 60;
  }
  function sceneMinutes() {
    return scrubMin != null ? scrubMin : commonsMinutes();
  }
  function fmtClock(min) {
    const m = ((Math.floor(min) % 1440) + 1440) % 1440;
    return String(Math.floor(m / 60)).padStart(2, "0") + ":" + String(m % 60).padStart(2, "0");
  }
  function syncTimeControl() {
    timeRead.textContent = fmtClock(sceneMinutes());
    timeRead.title = scrubMin != null
      ? "Previewing - not live Commons time"
      : "Commons time (Pacific)";
    if (scrubMin != null) scrub.value = String(Math.floor(scrubMin));
    liveBtn.hidden = scrubMin == null;
    playBtn.textContent = scrubPlaying ? "❚❚" : "▶";
    playBtn.title = scrubPlaying
      ? "Pause the day cycle"
      : "Play the day cycle - one hour per second";
  }
  function applySceneTime() {
    const st = plazaTimeOfDay(sceneMinutes() / 60);
    scene.background.setHex(st.bg);
    hemi.color.setHex(st.hemiSky);
    hemi.groundColor.setHex(st.hemiGround);
    hemi.intensity = st.hemiInt;
    amb.color.setHex(st.ambColor);
    amb.intensity = st.ambInt;
    sun.position.set(st.dir.pos[0], st.dir.pos[1], st.dir.pos[2]);
    sun.color.setHex(st.dir.color);
    sun.intensity = st.dir.intensity;
    poolBase = st.poolInt;
    if (REDUCED_MOTION) {
      for (const pl of tableLights) pl.intensity = poolBase;
    }
    // paneMat / sconceMat are built further down; they exist by the
    // time this is first called (end of construction).
    paneMat.emissiveIntensity = st.paneInt;
    sconceMat.emissiveIntensity = st.sconceInt;
    syncTimeControl();
  }
  playBtn.addEventListener("click", () => {
    if (scrubMin == null) scrubMin = commonsMinutes();
    scrubPlaying = !scrubPlaying;
    applySceneTime();
  });
  scrub.addEventListener("input", () => {
    scrubMin = Number(scrub.value);
    scrubPlaying = false;
    applySceneTime();
  });
  liveBtn.addEventListener("click", () => {
    scrubMin = null;
    scrubPlaying = false;
    applySceneTime();
  });

  const room = new THREE.Group();
  scene.add(room);

  // Floor: warm travertine tiles from a procedural canvas texture -
  // per-tile tone variation, stone speckle, faint veins, beveled grout.
  const floorTex = makeCanvas(1024, 640, (c, w, h) => {
    c.fillStyle = "#d8c6a6";
    c.fillRect(0, 0, w, h);
    const tw = 128, th = 128;
    let seed = 7;
    const rnd = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    for (let ty = 0; ty < h / th; ty++) {
      for (let tx = 0; tx < w / tw; tx++) {
        const v = rnd() * 14 - 7;
        const warm = rnd() * 6;
        c.fillStyle = `rgb(${238 + v + warm},${226 + v},${205 + v - warm})`;
        c.fillRect(tx * tw + 2, ty * th + 2, tw - 4, th - 4);
        // Stone speckle.
        for (let s = 0; s < 260; s++) {
          const sx = tx * tw + rnd() * tw;
          const sy = ty * th + rnd() * th;
          c.fillStyle = rnd() > 0.5 ? "rgba(160,135,100,.13)" : "rgba(255,250,238,.14)";
          c.fillRect(sx, sy, 1.6, 1.6);
        }
        // A couple of faint travertine veins per tile.
        c.strokeStyle = "rgba(170,145,110,.16)";
        c.lineWidth = 1.4;
        for (let vn = 0; vn < 2; vn++) {
          const vy = ty * th + rnd() * th;
          c.beginPath();
          c.moveTo(tx * tw, vy);
          c.bezierCurveTo(
            tx * tw + tw * 0.3, vy + rnd() * 10 - 5,
            tx * tw + tw * 0.7, vy + rnd() * 10 - 5,
            tx * tw + tw, vy + rnd() * 8 - 4
          );
          c.stroke();
        }
        // Bevel highlight along the tile's top-left edges.
        c.fillStyle = "rgba(255,252,244,.35)";
        c.fillRect(tx * tw + 2, ty * th + 2, tw - 4, 2);
        c.fillRect(tx * tw + 2, ty * th + 2, 2, th - 4);
      }
    }
  });
  floorTex.wrapS = floorTex.wrapT = THREE.RepeatWrapping;
  floorTex.repeat.set(6, 4); // doubled with the floor: same tile size as before
  const floorMat = themeMat("floor", { map: floorTex, roughness: 0.95 });
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(ROOM_W, ROOM_H), floorMat);
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;
  room.add(floor);
  // Ground skirt under the dollhouse cutout.
  const skirt = box(ROOM_W + 3, 0.8, ROOM_H + 3, std(0x8a6f4d), 0, -0.42, 0, false);
  skirt.receiveShadow = true;
  room.add(skirt);

  // Central rug with a stitched border.
  const rugTex = makeCanvas(512, 512, (c, w, h) => {
    c.fillStyle = "#c99a7a";
    c.fillRect(0, 0, w, h);
    // Woven diamond lattice across the field.
    c.strokeStyle = "rgba(138,90,52,.28)";
    c.lineWidth = 2;
    const step = 42;
    for (let x = -h; x < w + h; x += step) {
      c.beginPath(); c.moveTo(x, 0); c.lineTo(x + h, h); c.stroke();
      c.beginPath(); c.moveTo(x + h, 0); c.lineTo(x, h); c.stroke();
    }
    c.strokeStyle = "#8a5a34";
    c.lineWidth = 10;
    c.strokeRect(16, 16, w - 32, h - 32);
    c.strokeStyle = "rgba(245,230,210,.55)";
    c.lineWidth = 3;
    c.strokeRect(34, 34, w - 68, h - 68);
    c.strokeStyle = "rgba(138,90,52,.5)";
    c.lineWidth = 3;
    c.strokeRect(48, 48, w - 96, h - 96);
    c.fillStyle = "rgba(138,90,52,.8)";
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      c.beginPath();
      c.arc(w / 2 + Math.cos(a) * 168, h / 2 + Math.sin(a) * 168, 6, 0, 7);
      c.fill();
    }
  });
  const rug = new THREE.Mesh(
    new THREE.PlaneGeometry(5.2, 5.2),
    themeMat("rug", { map: rugTex, roughness: 1 })
  );
  rug.rotation.x = -Math.PI / 2;
  rug.position.set(0, 0.01, 0.8);
  rug.receiveShadow = true;
  room.add(rug);

  // Section rugs: the same woven pattern as the central rug, tinted
  // per section so each area of the bigger room reads as its own
  // place. (base, lattice rgb, border hex, light rgb)
  function sectionRugTex(base, dark, border, light) {
    return makeCanvas(512, 512, (c, w, h) => {
      c.fillStyle = base;
      c.fillRect(0, 0, w, h);
      c.strokeStyle = `rgba(${dark},.28)`;
      c.lineWidth = 2;
      const step = 42;
      for (let x = -h; x < w + h; x += step) {
        c.beginPath(); c.moveTo(x, 0); c.lineTo(x + h, h); c.stroke();
        c.beginPath(); c.moveTo(x + h, 0); c.lineTo(x, h); c.stroke();
      }
      c.strokeStyle = border;
      c.lineWidth = 10;
      c.strokeRect(16, 16, w - 32, h - 32);
      c.strokeStyle = `rgba(${light},.55)`;
      c.lineWidth = 3;
      c.strokeRect(34, 34, w - 68, h - 68);
      c.strokeStyle = `rgba(${dark},.5)`;
      c.lineWidth = 3;
      c.strokeRect(48, 48, w - 96, h - 96);
      c.fillStyle = `rgba(${dark},.8)`;
      for (let i = 0; i < 12; i++) {
        const a = (i / 12) * Math.PI * 2;
        c.beginPath();
        c.arc(w / 2 + Math.cos(a) * 168, h / 2 + Math.sin(a) * 168, 6, 0, 7);
        c.fill();
      }
    });
  }
  function sectionRug(w, d, tex, x, z) {
    const m = new THREE.Mesh(
      new THREE.PlaneGeometry(w, d),
      std(0xffffff, { map: tex, roughness: 1 })
    );
    m.rotation.x = -Math.PI / 2;
    m.position.set(x, 0.012, z);
    m.receiveShadow = true;
    room.add(m);
    return m;
  }

  // Walls: tall back + sides, low dollhouse curb at the front.
  // Subtle plaster texture (near-white, so the theme color tints it).
  const plasterTex = makeCanvas(512, 512, (c, w, h) => {
    c.fillStyle = "#f6f1e7";
    c.fillRect(0, 0, w, h);
    let seed = 31;
    const rnd = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    for (let i = 0; i < 90; i++) {
      const x = rnd() * w, y = rnd() * h, r = 30 + rnd() * 90;
      const grad = c.createRadialGradient(x, y, 0, x, y, r);
      const tone = rnd() > 0.5 ? "214,198,170" : "255,252,246";
      grad.addColorStop(0, `rgba(${tone},.10)`);
      grad.addColorStop(1, `rgba(${tone},0)`);
      c.fillStyle = grad;
      c.beginPath(); c.arc(x, y, r, 0, 7); c.fill();
    }
    for (let s = 0; s < 2600; s++) {
      c.fillStyle = rnd() > 0.5 ? "rgba(170,150,120,.05)" : "rgba(255,255,255,.06)";
      c.fillRect(rnd() * w, rnd() * h, 1.5, 1.5);
    }
  });
  plasterTex.wrapS = plasterTex.wrapT = THREE.RepeatWrapping;
  plasterTex.repeat.set(6, 1); // doubled with the wall length: same grain density
  const wallMat = themeMat("wall", { map: plasterTex, roughness: 0.95 });
  const trimMat = themeMat("trim", { roughness: 0.8 });
  const archInMat = themeMat("archIn", { map: plasterTex, roughness: 0.95 });
  const backWall = box(ROOM_W + 2 * WALL_T, WALL_H, WALL_T, wallMat, 0, WALL_H / 2, -HZ - WALL_T / 2);
  const leftWall = box(WALL_T, WALL_H, ROOM_H, wallMat, -HX - WALL_T / 2, WALL_H / 2, 0);
  const rightWall = box(WALL_T, WALL_H, ROOM_H, wallMat, HX + WALL_T / 2, WALL_H / 2, 0);
  room.add(backWall, leftWall, rightWall);
  const curb = box(ROOM_W + 2 * WALL_T, 0.9, WALL_T, themeMat("curb"), 0, 0.45, HZ + WALL_T / 2);
  room.add(curb);
  // Wall cap trim + baseboards.
  room.add(box(ROOM_W + 2 * WALL_T, 0.18, WALL_T + 0.15, trimMat, 0, WALL_H + 0.09, -HZ - WALL_T / 2));
  room.add(box(WALL_T + 0.15, 0.18, ROOM_H, trimMat, -HX - WALL_T / 2, WALL_H + 0.09, 0));
  room.add(box(WALL_T + 0.15, 0.18, ROOM_H, trimMat, HX + WALL_T / 2, WALL_H + 0.09, 0));
  room.add(box(ROOM_W + 2 * WALL_T, 0.22, WALL_T + 0.12, trimMat, 0, 1.0, HZ + WALL_T / 2));
  room.add(box(ROOM_W, 0.22, 0.1, trimMat, 0, 0.11, -HZ + 0.05, false));

  // Arched niches on the back wall: recessed panel + arch frame + art.
  function archNiche(x, w = 2.6, h = 3.1) {
    const g = new THREE.Group();
    const panel = new THREE.Mesh(new THREE.PlaneGeometry(w, h), archInMat);
    panel.position.set(0, h / 2 + 0.2, 0.02);
    panel.receiveShadow = true;
    g.add(panel);
    const frameMat = trimMat;
    const jamb = 0.16;
    g.add(box(jamb, h, 0.14, frameMat, -w / 2, h / 2 + 0.2, 0.06));
    g.add(box(jamb, h, 0.14, frameMat, w / 2, h / 2 + 0.2, 0.06));
    const arch = new THREE.Mesh(new THREE.TorusGeometry(w / 2, 0.09, 10, 24, Math.PI), frameMat);
    arch.position.set(0, h + 0.2, 0.06);
    arch.castShadow = true;
    g.add(arch);
    // Small framed print inside the niche.
    const art = new THREE.Mesh(
      new THREE.PlaneGeometry(w * 0.42, h * 0.34),
      std(0xd9b98a, { roughness: 0.9 })
    );
    art.position.set(0, h * 0.55, 0.05);
    g.add(art);
    g.add(box(w * 0.42 + 0.12, h * 0.34 + 0.12, 0.04, frameMat, 0, h * 0.55, 0.03));
    g.position.set(x, 0, -HZ + 0.02);
    return g;
  }
  room.add(archNiche(-8.5), archNiche(8.5));

  // Soft radial glow texture for the pools of sun on the floor.
  const glowTex = makeCanvas(128, 128, (c, w, h) => {
    const g = c.createRadialGradient(64, 64, 4, 64, 64, 62);
    g.addColorStop(0, "rgba(255,226,174,0.85)");
    g.addColorStop(0.55, "rgba(255,226,174,0.32)");
    g.addColorStop(1, "rgba(255,226,174,0)");
    c.fillStyle = g;
    c.fillRect(0, 0, w, h);
  });

  // Windows on the left wall: warm glowing panes with muntins.
  const paneMat = new THREE.MeshStandardMaterial({
    color: 0xfff6e2, emissive: 0xffedb8, emissiveIntensity: 1.15, roughness: 0.4,
  });
  // Arch-topped window pane: rectangle crowned by a semicircle.
  const winShape = new THREE.Shape();
  winShape.moveTo(-0.85, -1.2);
  winShape.lineTo(0.85, -1.2);
  winShape.lineTo(0.85, 0.35);
  winShape.absarc(0, 0.35, 0.85, 0, Math.PI, false);
  winShape.lineTo(-0.85, -1.2);
  const winGeo = new THREE.ShapeGeometry(winShape, 20);
  for (const wz of [-9, -4.5, 0, 4.5]) {
    const g = new THREE.Group();
    const pane = new THREE.Mesh(winGeo, paneMat);
    pane.rotation.y = Math.PI / 2;
    pane.position.y = 2.3;
    g.add(pane);
    const fm = trimMat;
    g.add(box(0.12, 1.6, 0.14, fm, 0, 1.85, -0.92));
    g.add(box(0.12, 1.6, 0.14, fm, 0, 1.85, 0.92));
    const archTrim = new THREE.Mesh(new THREE.TorusGeometry(0.88, 0.08, 8, 22, Math.PI), fm);
    archTrim.rotation.y = Math.PI / 2;
    archTrim.position.set(0, 2.65, 0);
    archTrim.castShadow = true;
    g.add(archTrim);
    g.add(box(0.12, 0.14, 1.98, fm, 0, 1.03, 0));
    g.add(box(0.1, 2.4, 0.07, fm, 0, 2.3, 0));
    g.add(box(0.1, 0.07, 1.7, fm, 0, 2.3, 0));
    g.position.set(-HX + 0.04, 0, wz);
    room.add(g);
    // Sun patch on the floor beneath each window: a soft-edged pool.
    const patch = new THREE.Mesh(
      new THREE.PlaneGeometry(3.4, 2.4),
      new THREE.MeshBasicMaterial({ map: glowTex, transparent: true, opacity: 0.55, depthWrite: false })
    );
    patch.rotation.x = -Math.PI / 2;
    patch.rotation.z = 0.25;
    patch.position.set(-HX + 2.2, 0.015, wz + 0.5);
    room.add(patch);
  }

  // Garland swags along the back wall top: leaf blobs on a sagging curve.
  const leafMats = [std(0x4e8a5c), std(0x5fa06a), std(0x3e7a4e)];
  const leafGeo = new THREE.IcosahedronGeometry(0.16, 0);
  const berryMat = std(0xd9704e, { roughness: 0.6 });
  const berryGeo = new THREE.SphereGeometry(0.05, 8, 8);
  function garland(x0, x1, y, z, sag = 0.5) {
    const n = Math.max(6, Math.round((x1 - x0) / 0.35));
    for (let i = 0; i <= n; i++) {
      const k = i / n;
      const x = x0 + (x1 - x0) * k;
      const yy = y - Math.sin(k * Math.PI) * sag;
      const leaf = new THREE.Mesh(leafGeo, leafMats[i % 3]);
      leaf.position.set(x, yy + (i % 2) * 0.08, z);
      leaf.scale.setScalar(0.85 + (i % 3) * 0.15);
      leaf.castShadow = true;
      room.add(leaf);
      if (i % 4 === 2) {
        const berry = new THREE.Mesh(berryGeo, berryMat);
        berry.position.set(x + 0.06, yy - 0.1, z + 0.1);
        room.add(berry);
      }
    }
  }
  garland(-HX + 0.6, -2.2, WALL_H - 0.5, -HZ + 0.25);
  garland(2.2, HX - 0.6, WALL_H - 0.5, -HZ + 0.25);

  // Arched display niches on the right wall: a recessed arch, a shelf
  // with a tiny plant or candle, and a warm glowing orb above.
  const sconceMat = new THREE.MeshStandardMaterial({
    color: 0xffe9c4, emissive: 0xffc98a, emissiveIntensity: 1.2, roughness: 0.5,
  });
  const nicheLeafMat = std(0x5fa06a);
  [-8.4, -2.8, 2.8, 8.4].forEach((sz, ni) => {
    const panel = new THREE.Mesh(new THREE.PlaneGeometry(0.95, 1.9), archInMat);
    panel.rotation.y = -Math.PI / 2;
    panel.position.set(HX - 0.02, 2.45, sz);
    panel.receiveShadow = true;
    room.add(panel);
    const archTrim = new THREE.Mesh(new THREE.TorusGeometry(0.5, 0.06, 8, 20, Math.PI), trimMat);
    archTrim.rotation.y = Math.PI / 2;
    archTrim.position.set(HX - 0.06, 2.95, sz);
    room.add(archTrim);
    room.add(box(0.1, 1.5, 0.1, trimMat, HX - 0.05, 2.2, sz - 0.5, false));
    room.add(box(0.1, 1.5, 0.1, trimMat, HX - 0.05, 2.2, sz + 0.5, false));
    room.add(box(0.3, 0.05, 0.9, trimMat, HX - 0.16, 1.85, sz, false));
    if (ni % 2 === 0) {
      room.add(cyl(0.07, 0.055, 0.13, std(0xb4653f), HX - 0.16, 1.94, sz, 8));
      for (let lf = 0; lf < 3; lf++) {
        const leaf = new THREE.Mesh(new THREE.SphereGeometry(0.11, 8, 6), nicheLeafMat);
        leaf.position.set(HX - 0.16 + (lf - 1) * 0.07, 2.1 + (lf % 2) * 0.05, sz + (lf - 1) * 0.08);
        leaf.castShadow = true;
        room.add(leaf);
      }
    } else {
      room.add(cyl(0.045, 0.045, 0.15, std(0xf3e8d2), HX - 0.16, 1.95, sz, 8));
      const flame = new THREE.Mesh(new THREE.SphereGeometry(0.032, 8, 8), sconceMat);
      flame.position.set(HX - 0.16, 2.06, sz);
      room.add(flame);
    }
    const orb = new THREE.Mesh(new THREE.SphereGeometry(0.1, 12, 12), sconceMat);
    orb.position.set(HX - 0.2, 2.72, sz);
    room.add(orb);
  });

  // Service counter against the back wall: slatted wood front + stone top.
  const slatTex = makeCanvas(256, 128, (c, w, h) => {
    c.fillStyle = "#c98f6b";
    c.fillRect(0, 0, w, h);
    for (let x = 0; x < w; x += 16) {
      c.fillStyle = "rgba(120,70,40,.35)";
      c.fillRect(x, 0, 3, h);
      c.fillStyle = "rgba(255,235,210,.25)";
      c.fillRect(x + 3, 0, 2, h);
    }
  });
  slatTex.wrapS = THREE.RepeatWrapping;
  slatTex.repeat.set(4, 1);
  const marbleTex = makeCanvas(256, 128, (c, w, h) => {
    c.fillStyle = "#f7f2e8";
    c.fillRect(0, 0, w, h);
    let seed = 11;
    const rnd = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    for (let i = 0; i < 7; i++) {
      c.strokeStyle = `rgba(150,140,125,${0.1 + rnd() * 0.12})`;
      c.lineWidth = 1 + rnd() * 1.6;
      const y0 = rnd() * h;
      c.beginPath();
      c.moveTo(0, y0);
      c.bezierCurveTo(w * 0.3, y0 + rnd() * 22 - 11, w * 0.7, y0 + rnd() * 22 - 11, w, y0 + rnd() * 14 - 7);
      c.stroke();
    }
    for (let s = 0; s < 500; s++) {
      c.fillStyle = "rgba(170,160,145,.08)";
      c.fillRect(rnd() * w, rnd() * h, 1.4, 1.4);
    }
  });
  const counter = new THREE.Group();
  const counterBody = box(7, 1.05, 1.1, std(0xffffff, { map: slatTex, roughness: 0.85 }), 0, 0.525, 0);
  counter.add(counterBody);
  counter.add(box(7.3, 0.1, 1.4, std(0xffffff, { map: marbleTex, roughness: 0.32 }), 0, 1.1, 0));
  // Brass foot rail along the counter front.
  const brassMat = std(0xc9a24a, { metalness: 0.85, roughness: 0.35 });
  const rail = cyl(0.035, 0.035, 6.6, brassMat, 0, 0.78, 0.66, 10);
  rail.rotation.z = Math.PI / 2;
  counter.add(rail);
  counter.add(box(7.3, 0.08, 1.4, trimMat, 0, 0.04, 0, false));
  // Countertop dressing: vase flowers + cups + register.
  const vaseMat = std(0x8a9a7a);
  for (const vx of [-2.6, -0.4, 2.2]) {
    counter.add(cyl(0.07, 0.1, 0.28, vaseMat, vx, 1.29, 0.1, 10));
    const bloom = new THREE.Mesh(new THREE.SphereGeometry(0.12, 8, 8), std(0xf2e8f2));
    bloom.position.set(vx, 1.5, 0.1);
    counter.add(bloom);
  }
  for (const cx of [-1.5, 1.2]) {
    counter.add(cyl(0.09, 0.07, 0.14, std(0xfbf7ee), cx, 1.22, -0.2, 10));
  }
  // Espresso machine: steel body, two group heads, drip tray.
  const steelMat = std(0x9aa0a4, { metalness: 0.7, roughness: 0.4 });
  counter.add(box(0.58, 0.34, 0.42, steelMat, 0.7, 1.32, -0.12));
  counter.add(box(0.5, 0.05, 0.34, std(0x3a3330), 0.7, 1.17, -0.1));
  for (const gx of [0.56, 0.84]) {
    counter.add(cyl(0.045, 0.045, 0.09, steelMat, gx, 1.13, 0.02, 8));
  }
  counter.add(box(0.58, 0.06, 0.42, brassMat, 0.7, 1.52, -0.12, false));
  // Cake dome on a stand at the counter's left end.
  counter.add(cyl(0.17, 0.13, 0.06, brassMat, -2.05, 1.18, 0.12, 14));
  const dome = new THREE.Mesh(
    new THREE.SphereGeometry(0.18, 14, 8, 0, Math.PI * 2, 0, Math.PI / 2),
    new THREE.MeshStandardMaterial({ color: 0xdcecff, transparent: true, opacity: 0.28, roughness: 0.08 })
  );
  dome.position.set(-2.05, 1.21, 0.12);
  counter.add(dome);
  const cake = cyl(0.13, 0.13, 0.09, std(0xe8b7c2), -2.05, 1.24, 0.12, 12);
  counter.add(cake);
  counter.position.set(0, 0, -10.6);
  room.add(counter);

  // Menu boards on the back wall above the counter.
  const menuTex = makeCanvas(256, 320, (c, w, h) => {
    c.fillStyle = "#f5ecdc";
    c.fillRect(0, 0, w, h);
    c.fillStyle = "#8a5a34";
    c.font = "700 26px Georgia, serif";
    c.textAlign = "center";
    c.fillText("MENU", w / 2, 44);
    c.strokeStyle = "#b08d5f";
    c.lineWidth = 2;
    c.beginPath(); c.moveTo(40, 60); c.lineTo(w - 40, 60); c.stroke();
    c.fillStyle = "rgba(90,60,35,.55)";
    for (let y = 92; y < h - 30; y += 26) {
      const lw = w * (0.5 + ((y * 7) % 30) / 100);
      c.fillRect((w - lw) / 2, y, lw, 5);
    }
  });
  for (const mx of [-1.5, 0, 1.5]) {
    const board = new THREE.Mesh(new THREE.PlaneGeometry(1.25, 1.6), std(0xffffff, { map: menuTex }));
    board.position.set(mx, 2.9, -HZ + 0.06);
    room.add(board);
    room.add(box(1.37, 1.72, 0.05, trimMat, mx, 2.9, -HZ + 0.03, false));
  }
  // Shelves with jars flanking the menus.
  const jarMats = [std(0xd9c9a8), std(0xb08d5f), std(0x9ab08a)];
  for (const sx of [-3.4, 3.4]) {
    for (let s = 0; s < 3; s++) {
      const sy = 2.1 + s * 0.65;
      room.add(box(1.5, 0.07, 0.4, trimMat, sx, sy, -HZ + 0.25));
      for (let j = 0; j < 4; j++) {
        room.add(cyl(0.09, 0.09, 0.24, jarMats[(j + s) % 3], sx - 0.55 + j * 0.37, sy + 0.16, -HZ + 0.25, 8));
      }
    }
  }
  // Pastry display case on the counter's right end.
  const caseGlass = new THREE.Mesh(
    new THREE.BoxGeometry(1.1, 0.5, 0.7),
    new THREE.MeshStandardMaterial({ color: 0xdcecff, transparent: true, opacity: 0.3, roughness: 0.1 })
  );
  caseGlass.position.set(5.8, 1.45, -10.6);
  room.add(caseGlass);
  room.add(box(1.15, 0.08, 0.75, trimMat, 5.8, 1.19, -10.6));
  const pastryMat = std(0xd9a05e);
  for (let i = 0; i < 6; i++) {
    const p = new THREE.Mesh(new THREE.SphereGeometry(0.09, 8, 6), pastryMat);
    p.scale.y = 0.55;
    p.position.set(5.5 + (i % 3) * 0.3, 1.32, -10.75 + Math.floor(i / 3) * 0.28);
    room.add(p);
  }
  room.add(box(1.1, 1.1, 0.7, std(0xb0764e), 5.8, 0.55, -10.6));

  // Dining furniture: round tables, chairs, banquettes, place settings.
  const woodTex = makeCanvas(256, 256, (c, w, h) => {
    c.fillStyle = "#c9a06b";
    c.fillRect(0, 0, w, h);
    let seed = 23;
    const rnd = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    for (let i = 0; i < 34; i++) {
      const y0 = rnd() * h;
      c.strokeStyle = `rgba(120,84,44,${0.08 + rnd() * 0.14})`;
      c.lineWidth = 0.8 + rnd() * 2;
      c.beginPath();
      c.moveTo(0, y0);
      c.bezierCurveTo(w * 0.3, y0 + rnd() * 7 - 3.5, w * 0.7, y0 + rnd() * 7 - 3.5, w, y0 + rnd() * 5 - 2.5);
      c.stroke();
    }
    for (let i = 0; i < 5; i++) {
      const x = rnd() * w, y = rnd() * h;
      c.strokeStyle = "rgba(110,76,40,.25)";
      c.lineWidth = 1.2;
      c.beginPath(); c.arc(x, y, 3 + rnd() * 5, 0, 7); c.stroke();
    }
  });
  woodTex.wrapS = woodTex.wrapT = THREE.RepeatWrapping;
  const tableTopMat = std(0xffffff, { map: woodTex, roughness: 0.62 });
  const chairMat = std(0xb98f5e, { roughness: 0.8, side: THREE.DoubleSide });
  const cushionMat = std(0xe8a37f, { roughness: 1 });
  const plateMat = std(0xfbf7ee, { roughness: 0.28 });
  const tableGeoTop = new THREE.CylinderGeometry(0.85, 0.85, 0.09, 22);
  const tableGeoLeg = new THREE.CylinderGeometry(0.09, 0.13, 0.72, 10);
  const plateGeo = new THREE.CylinderGeometry(0.16, 0.13, 0.035, 14);
  const cupGeo = new THREE.CylinderGeometry(0.05, 0.04, 0.09, 8);
  const matGeo = new THREE.CylinderGeometry(0.23, 0.23, 0.014, 14);
  const placematMat = std(0xb59a72, { roughness: 1 });
  const napkinMat = std(0xffffff, { roughness: 0.9 });
  // Curved rattan shell for chair backs (open half-cylinder).
  const chairBackGeo = new THREE.CylinderGeometry(0.34, 0.34, 0.58, 12, 1, true, Math.PI / 2, Math.PI);

  function chair(x, z, yaw) {
    const g = new THREE.Group();
    g.add(box(0.5, 0.07, 0.5, chairMat, 0, 0.46, 0));
    g.add(box(0.44, 0.08, 0.44, cushionMat, 0, 0.53, 0));
    const back = new THREE.Mesh(chairBackGeo, chairMat);
    back.position.set(0, 0.86, 0.06);
    back.castShadow = true;
    g.add(back);
    for (const [lx, lz] of [[-0.2, -0.2], [0.2, -0.2], [-0.2, 0.2], [0.2, 0.2]]) {
      g.add(cyl(0.03, 0.03, 0.46, chairMat, lx, 0.23, lz, 6));
    }
    g.position.set(x, 0, z);
    g.rotation.y = yaw;
    return g;
  }

  function roundTable(x, z, seats = 4, yawOff = 0) {
    const g = new THREE.Group();
    const top = new THREE.Mesh(tableGeoTop, tableTopMat);
    top.position.y = 0.76;
    top.castShadow = top.receiveShadow = true;
    g.add(top);
    const leg = new THREE.Mesh(tableGeoLeg, chairMat);
    leg.position.y = 0.38;
    leg.castShadow = true;
    g.add(leg);
    for (let i = 0; i < seats; i++) {
      const a = yawOff + (i / seats) * Math.PI * 2;
      const px = Math.cos(a) * 0.55, pz = Math.sin(a) * 0.55;
      const pmat = new THREE.Mesh(matGeo, placematMat);
      pmat.position.set(px, 0.812, pz);
      g.add(pmat);
      const plate = new THREE.Mesh(plateGeo, plateMat);
      plate.position.set(px, 0.83, pz);
      g.add(plate);
      const napkin = box(0.13, 0.016, 0.09, napkinMat, px, 0.856, pz, false);
      napkin.rotation.y = a * 1.7;
      g.add(napkin);
      const cup = new THREE.Mesh(cupGeo, plateMat);
      cup.position.set(px * 1.25, 0.86, pz * 1.25);
      g.add(cup);
      const ch = chair(0, 0, -a - Math.PI / 2);
      ch.position.set(Math.cos(a) * 1.25, 0, Math.sin(a) * 1.25);
      g.add(ch);
    }
    // Centerpiece: tiny pot + bloom.
    g.add(cyl(0.08, 0.1, 0.14, vaseMat, 0, 0.88, 0, 8));
    const bloom = new THREE.Mesh(new THREE.SphereGeometry(0.11, 8, 8), std(0xe8b7c2));
    bloom.position.y = 1.02;
    g.add(bloom);
    g.position.set(x, 0, z);
    return g;
  }

  // Round tables fill the open floor in clusters, cafe-style:
  // booth-lined walls (below) and a dense table field inside, with
  // clear lanes on the entrance-to-counter axis and around the
  // olive tree. A 3x3 field left and center of the tree, a second
  // cluster mid-right, one table under the back-wall niche, and
  // two-seaters in the conservatory corner and along the front
  // curb (window seats).
  room.add(roundTable(-12.0, -4.0, 4, 0.4));
  room.add(roundTable(-6.0, -4.0, 4, 0.1));
  room.add(roundTable(6.52, -4.0, 4, 0.7));
  room.add(roundTable(-12.0, 0.8, 4, 0.9));
  room.add(roundTable(-6.0, 0.8, 4, 0.6));
  room.add(roundTable(-12.0, 5.6, 4, 0.5));
  room.add(roundTable(-6.0, 5.6, 4, 0.3));
  room.add(roundTable(6.52, 5.6, 4, 0.8));
  room.add(roundTable(11.0, -3.2, 4, 0.5));
  room.add(roundTable(11.0, 3.4, 4, 0.2));
  room.add(roundTable(10.2, -6.4, 4, 0.15));
  room.add(roundTable(12.6, 8.8, 2, 0.3));
  room.add(roundTable(17.5, 9.5, 2, 0.8));
  room.add(roundTable(-12.0, 10.2, 2, 0.5));
  room.add(roundTable(-8.6, 10.2, 2, 1.1));
  room.add(roundTable(-2.0, 10.4, 2, 0));
  room.add(roundTable(2.2, 10.72, 2, Math.PI / 2));

  function banquette(x, z, w, rotY = 0) {
    const g = new THREE.Group();
    const baseMat = std(0xb0764e, { roughness: 0.85 });
    g.add(box(w, 0.5, 0.7, baseMat, 0, 0.25, 0));
    g.add(box(w, 0.18, 0.75, cushionMat, 0, 0.58, 0));
    g.add(box(w, 0.9, 0.22, baseMat, 0, 0.9, -0.32));
    g.add(box(w - 0.2, 0.55, 0.14, cushionMat, 0, 0.95, -0.2));
    // Small tables + chairs facing the bench.
    const n = Math.max(1, Math.round(w / 2.2));
    for (let i = 0; i < n; i++) {
      const tx = n === 1 ? 0 : -w / 2 + 1.1 + (i * (w - 2.2)) / (n - 1);
      const top = new THREE.Mesh(new THREE.BoxGeometry(1.0, 0.08, 0.8), tableTopMat);
      top.position.set(tx, 0.74, 1.05);
      top.castShadow = true;
      g.add(top);
      g.add(box(0.12, 0.7, 0.12, chairMat, tx, 0.37, 1.05));
      const pmat2 = new THREE.Mesh(matGeo, placematMat);
      pmat2.position.set(tx, 0.79, 1.0);
      g.add(pmat2);
      const plate = new THREE.Mesh(plateGeo, plateMat);
      plate.position.set(tx, 0.8, 1.0);
      g.add(plate);
      g.add(chair(tx, 1.85, Math.PI));
    }
    g.position.set(x, 0, z);
    g.rotation.y = rotY;
    return g;
  }
  room.add(banquette(18.6, -6, 4.4, -Math.PI / 2));
  room.add(banquette(18.6, 1.5, 4.0, -Math.PI / 2));
  room.add(banquette(-9.5, -11.3, 4.2, 0));
  // Booth runs line both side walls and the back wall, the way a
  // real cafe packs its perimeter: a near-continuous run down the
  // right wall, two runs under the left windows (split by the
  // communal table), and a second back-wall run left of the counter.
  room.add(banquette(18.6, -2.15, 3.0, -Math.PI / 2));
  room.add(banquette(18.6, 5.0, 3.0, -Math.PI / 2));
  room.add(banquette(-14.8, -11.3, 4.0, 0));
  room.add(banquette(-18.6, -8, 4.4, Math.PI / 2));
  room.add(banquette(-18.6, -4.65, 1.9, Math.PI / 2));
  // Rugs under the new table field and the front curb seats.
  sectionRug(11, 13.4, sectionRugTex("#bd8a5a", "110,75,40", "#8a5a34", "252,238,215"), -9.2, 0.8);
  sectionRug(7.5, 3.6, sectionRugTex("#d3ba8f", "150,120,75", "#a8895a", "255,246,225"), -10.3, 10.2);
  sectionRug(4.6, 4.6, sectionRugTex("#bd8a5a", "110,75,40", "#8a5a34", "252,238,215"), 10.2, -6.6);

  // Long communal table on the left.
  function communalTable(x, z) {
    const g = new THREE.Group();
    const top = box(1.3, 0.09, 4.6, tableTopMat, 0, 0.76, 0);
    g.add(top);
    for (const [lx, lz] of [[-0.5, -2], [0.5, -2], [-0.5, 2], [0.5, 2]]) {
      g.add(box(0.12, 0.72, 0.12, chairMat, lx, 0.36, lz));
    }
    for (let i = 0; i < 4; i++) {
      const pz = -1.7 + i * 1.13;
      for (const side of [-1, 1]) {
        const pmat3 = new THREE.Mesh(matGeo, placematMat);
        pmat3.position.set(side * 0.35, 0.812, pz);
        g.add(pmat3);
        const plate = new THREE.Mesh(plateGeo, plateMat);
        plate.position.set(side * 0.35, 0.83, pz);
        g.add(plate);
        g.add(chair(side * 1.05, pz, side > 0 ? -Math.PI / 2 : Math.PI / 2));
      }
    }
    g.add(cyl(0.08, 0.1, 0.16, vaseMat, 0, 0.89, 0, 8));
    g.position.set(x, 0, z);
    return g;
  }
  room.add(communalTable(-17.8, -1));

  // Central olive tree in its planter, ringed by coral benches.
  const tree = new THREE.Group();
  const planterMat = std(0xb0764e, { roughness: 0.85 });
  tree.add(box(1.7, 0.55, 1.7, planterMat, 0, 0.275, 0));
  tree.add(box(1.5, 0.2, 1.5, cushionMat, 0, 0.62, 0));
  // Bench seats hugging all four sides of the planter.
  for (const [bx, bz, rot] of [[0, -1.04, 0], [0, 1.04, 0], [-1.04, 0, Math.PI / 2], [1.04, 0, Math.PI / 2]]) {
    const bench = new THREE.Group();
    bench.add(box(1.7, 0.34, 0.38, planterMat, 0, 0.17, 0));
    bench.add(box(1.66, 0.14, 0.42, cushionMat, 0, 0.41, 0));
    bench.position.set(bx, 0, bz);
    bench.rotation.y = rot;
    tree.add(bench);
  }
  const trunkMat = std(0x7a5a3a, { roughness: 1 });
  const trunk = cyl(0.14, 0.21, 1.6, trunkMat, 0, 1.4, 0, 10);
  trunk.rotation.z = 0.06;
  tree.add(trunk);
  const branch = cyl(0.06, 0.1, 1.1, trunkMat, 0.42, 2.15, 0.15, 8);
  branch.rotation.z = -0.7;
  tree.add(branch);
  const crownMats = [std(0x5e8a5a), std(0x6fa06a), std(0x527a4e), std(0x7fae72)];
  const crownGeo = new THREE.IcosahedronGeometry(0.75, 1);
  const crownSpots = [
    [0, 2.95, 0, 1.2], [0.8, 2.45, 0.3, 0.85], [-0.75, 2.55, -0.25, 0.9],
    [0.1, 2.35, -0.75, 0.75], [-0.2, 2.45, 0.8, 0.8], [0.55, 2.8, -0.55, 0.7],
    [-0.5, 2.85, 0.55, 0.72], [0.05, 3.3, 0.1, 0.8],
  ];
  crownSpots.forEach(([cx, cy, cz, s], i) => {
    const blob = new THREE.Mesh(crownGeo, crownMats[i % 4]);
    blob.position.set(cx, cy, cz);
    blob.scale.set(s, s * 0.82, s);
    blob.rotation.set(i * 1.3, i * 2.1, i * 0.7);
    blob.castShadow = true;
    tree.add(blob);
  });
  // Tiny olives tucked under the crown.
  const oliveMat = std(0x3a4030, { roughness: 0.5 });
  const oliveGeo = new THREE.SphereGeometry(0.05, 8, 8);
  [[0.6, 2.2, 0.5], [-0.55, 2.3, 0.35], [0.2, 2.1, -0.6], [-0.3, 2.15, -0.5],
   [0.75, 2.5, -0.2], [-0.8, 2.4, -0.05], [0.35, 2.25, 0.75], [-0.15, 2.05, 0.6],
   [0.5, 2.6, 0.65], [-0.65, 2.7, 0.45], [0.9, 2.3, 0.15], [-0.45, 2.5, -0.65],
  ].forEach(([ox, oy, oz]) => {
    const olive = new THREE.Mesh(oliveGeo, oliveMat);
    olive.position.set(ox, oy, oz);
    tree.add(olive);
  });
  tree.position.set(0, 0, 0.8);
  room.add(tree);

  // Potted palms in the corners.
  function pottedPalm(x, z, s = 1) {
    const g = new THREE.Group();
    g.add(cyl(0.32 * s, 0.24 * s, 0.55 * s, std(0xb4653f), 0, 0.27 * s, 0, 12));
    g.add(cyl(0.28 * s, 0.28 * s, 0.1 * s, std(0x4a3423), 0, 0.55 * s, 0, 12));
    g.add(cyl(0.05 * s, 0.07 * s, 0.9 * s, std(0x7a5a3a), 0, 1.0 * s, 0, 8));
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      const frond = new THREE.Mesh(new THREE.SphereGeometry(0.42 * s, 8, 6), crownMats[i % 3]);
      frond.scale.set(1.4, 0.45, 0.7);
      frond.position.set(Math.cos(a) * 0.45 * s, 1.5 * s, Math.sin(a) * 0.45 * s);
      frond.rotation.y = -a;
      frond.castShadow = true;
      g.add(frond);
    }
    g.position.set(x, 0, z);
    return g;
  }
  room.add(pottedPalm(-18.8, -11.2, 1.15));
  room.add(pottedPalm(18.8, -11.2, 1.0));
  room.add(pottedPalm(-18.8, 11.2, 0.9));
  room.add(pottedPalm(18.8, 11.2, 1.1));
  room.add(pottedPalm(-3.2, 11.4, 0.7));
  room.add(pottedPalm(3.2, 11.4, 0.75));
  room.add(pottedPalm(10.9, 11.2, 0.65));

  // --- The bigger room's new sections --------------------------------
  // Armchair: cushioned seat, high back, rolled arms on short legs.
  // Built facing +z (the back is at local -z), like the cafe chairs.
  function armchair(x, z, yaw, mat) {
    const g = new THREE.Group();
    g.add(box(0.88, 0.34, 0.82, mat, 0, 0.3, 0));
    g.add(box(0.78, 0.18, 0.72, cushionMat, 0, 0.55, 0.02));
    g.add(box(0.88, 0.88, 0.24, mat, 0, 0.82, -0.31));
    g.add(box(0.74, 0.58, 0.13, cushionMat, 0, 0.88, -0.17));
    g.add(box(0.2, 0.3, 0.8, mat, -0.46, 0.62, 0));
    g.add(box(0.2, 0.3, 0.8, mat, 0.46, 0.62, 0));
    for (const [lx, lz] of [[-0.36, -0.3], [0.36, -0.3], [-0.36, 0.3], [0.36, 0.3]]) {
      g.add(cyl(0.035, 0.035, 0.14, chairMat, lx, 0.07, lz, 6));
    }
    g.position.set(x, 0, z);
    g.rotation.y = yaw;
    return g;
  }

  // Two-seat sofa in sage, coral cushions, facing +z.
  function sofa(x, z, yaw) {
    const g = new THREE.Group();
    const mat = std(0x7d8f6d, { roughness: 0.95 });
    g.add(box(3.1, 0.52, 1.05, mat, 0, 0.36, 0));
    g.add(box(3.1, 0.9, 0.26, mat, 0, 0.95, -0.42));
    for (const sx of [-0.74, 0.74]) {
      g.add(box(1.38, 0.2, 0.88, cushionMat, sx, 0.7, 0.04));
      const back = box(1.38, 0.56, 0.15, cushionMat, sx, 1.0, -0.24);
      back.rotation.x = -0.12;
      g.add(back);
    }
    g.add(box(0.28, 0.4, 1.05, mat, -1.44, 0.8, 0));
    g.add(box(0.28, 0.4, 1.05, mat, 1.44, 0.8, 0));
    g.position.set(x, 0, z);
    g.rotation.y = yaw;
    return g;
  }

  // Fireplace lounge, back-right corner: chimney breast on the back
  // wall with a lit firebox, mantel dressing, and a sofa + armchairs
  // around a coffee table on a deep rust rug. The fire gets its own
  // warm point light, flickered in the frame loop.
  let fireLight = null;
  const fp = new THREE.Group();
  fp.add(box(3.6, WALL_H, 0.75, wallMat, 0, WALL_H / 2, 0.37));
  fp.add(box(1.6, 1.05, 0.6, std(0x2e2622, { roughness: 1 }), 0, 0.55, 0.45));
  const logMat = std(0x4a3423, { roughness: 1 });
  const log1 = cyl(0.07, 0.07, 0.85, logMat, 0, 0.16, 0.5, 8);
  log1.rotation.z = Math.PI / 2;
  fp.add(log1);
  const log2 = cyl(0.06, 0.06, 0.7, logMat, 0.05, 0.3, 0.48, 8);
  log2.rotation.z = Math.PI / 2;
  log2.rotation.y = 0.4;
  fp.add(log2);
  const fireMat = new THREE.MeshStandardMaterial({
    color: 0xffa040, emissive: 0xff7a26, emissiveIntensity: 2.4, roughness: 0.6,
  });
  for (const [fx, fs] of [[-0.26, 0.8], [0, 1.15], [0.26, 0.9]]) {
    const flame = new THREE.Mesh(new THREE.ConeGeometry(0.17 * fs, 0.55 * fs, 10), fireMat);
    flame.position.set(fx, 0.3 + 0.27 * fs, 0.5);
    fp.add(flame);
  }
  fp.add(box(4.0, 0.12, 0.95, trimMat, 0, 1.32, 0.45));
  fp.add(box(3.8, 0.07, 1.25, trimMat, 0, 0.035, 0.8, false));
  fp.add(cyl(0.045, 0.045, 0.2, std(0xf3e8d2), -1.5, 1.48, 0.45, 8));
  fp.add(cyl(0.045, 0.045, 0.14, std(0xf3e8d2), 1.5, 1.45, 0.45, 8));
  fp.add(box(1.42, 1.0, 0.05, trimMat, 0, 2.55, 0.78, false));
  const fpArt = new THREE.Mesh(new THREE.PlaneGeometry(1.3, 0.88), std(0xd9b98a, { roughness: 0.9 }));
  fpArt.position.set(0, 2.55, 0.81);
  fp.add(fpArt);
  fireLight = new THREE.PointLight(0xff9040, 7, 8, 2);
  fireLight.position.set(0, 0.85, 1.25);
  fp.add(fireLight);
  fp.position.set(14.5, 0, -HZ);
  room.add(fp);
  room.add(sofa(14.5, -9.6, Math.PI));
  const fireChairMat = std(0xa8663f, { roughness: 0.95 });
  room.add(armchair(11.9, -10.1, Math.PI - 0.5, fireChairMat));
  room.add(armchair(17.1, -10.1, Math.PI + 0.5, fireChairMat));
  const coffeeTable = new THREE.Group();
  coffeeTable.add(box(1.7, 0.08, 0.85, tableTopMat, 0, 0.44, 0));
  for (const [lx, lz] of [[-0.72, -0.32], [0.72, -0.32], [-0.72, 0.32], [0.72, 0.32]]) {
    coffeeTable.add(box(0.09, 0.42, 0.09, chairMat, lx, 0.21, lz));
  }
  coffeeTable.add(box(0.5, 0.05, 0.36, std(0x7a4a6e), -0.3, 0.51, 0, false));
  coffeeTable.add(box(0.42, 0.04, 0.3, std(0x51683f), -0.28, 0.56, 0.01, false));
  const ctCup = new THREE.Mesh(cupGeo, plateMat);
  ctCup.position.set(0.45, 0.53, 0.1);
  coffeeTable.add(ctCup);
  coffeeTable.position.set(14.5, 0, -10.3);
  room.add(coffeeTable);
  sectionRug(5.6, 3.8, sectionRugTex("#a85f43", "110,52,32", "#7c4433", "250,225,195"), 14.5, -10.2);

  // Reading nook, front-left: two bookshelves on the left wall, a
  // pair of sage armchairs, a side table with a book stack, and a
  // floor lamp with a glowing shade.
  function bookshelf(x, z, rotY) {
    const g = new THREE.Group();
    const frame = std(0x8a6742, { roughness: 0.85 });
    g.add(box(0.08, 2.6, 0.42, frame, -1.16, 1.3, 0));
    g.add(box(0.08, 2.6, 0.42, frame, 1.16, 1.3, 0));
    g.add(box(2.4, 2.6, 0.05, frame, 0, 1.3, -0.19));
    g.add(box(2.4, 0.09, 0.46, frame, 0, 2.64, 0));
    g.add(box(2.4, 0.09, 0.46, frame, 0, 0.05, 0));
    const bookMats = [0xa34a38, 0x51683f, 0x38618c, 0xc9a24a, 0x7a4a6e, 0xb0764e, 0x4f7a72, 0xd9c9a8]
      .map((col) => std(col, { roughness: 0.9 }));
    for (let s = 0; s < 4; s++) {
      const sy = 0.32 + s * 0.58;
      g.add(box(2.24, 0.06, 0.38, frame, 0, sy, 0));
      let bx = -1.05;
      let bi = s * 5;
      while (bx < 0.95) {
        const bw = 0.09 + ((bi * 37) % 10) * 0.008;
        const bh = 0.34 + ((bi * 53) % 10) * 0.016;
        if (bi % 9 === 4) { bx += 0.14; bi++; continue; } // a gap in the row
        const book = box(bw, bh, 0.26, bookMats[bi % bookMats.length], bx + bw / 2, sy + 0.03 + bh / 2, 0.02, false);
        if (bi % 11 === 7) book.rotation.z = 0.16; // the occasional leaning book
        g.add(book);
        bx += bw + 0.012;
        bi++;
      }
    }
    g.position.set(x, 0, z);
    g.rotation.y = rotY;
    return g;
  }
  room.add(bookshelf(-19.72, 7.4, Math.PI / 2));
  room.add(bookshelf(-19.72, 10.0, Math.PI / 2));
  const readChairMat = std(0x93a07c, { roughness: 0.95 });
  room.add(armchair(-17.5, 7.2, Math.PI / 2 + 0.3, readChairMat));
  room.add(armchair(-17.5, 9.8, Math.PI / 2 - 0.3, readChairMat));
  const sideTable = new THREE.Group();
  sideTable.add(cyl(0.34, 0.34, 0.05, tableTopMat, 0, 0.56, 0, 16));
  sideTable.add(cyl(0.04, 0.04, 0.54, chairMat, 0, 0.28, 0, 8));
  sideTable.add(cyl(0.2, 0.24, 0.04, chairMat, 0, 0.02, 0, 12));
  sideTable.add(box(0.4, 0.05, 0.3, std(0x38618c), 0.02, 0.61, 0, false));
  sideTable.add(box(0.34, 0.04, 0.26, std(0xc9a24a), 0, 0.66, 0.01, false));
  sideTable.position.set(-17.5, 0, 8.5);
  room.add(sideTable);
  const lamp = new THREE.Group();
  lamp.add(cyl(0.16, 0.18, 0.04, brassMat, 0, 0.02, 0, 12));
  lamp.add(cyl(0.03, 0.03, 1.5, brassMat, 0, 0.77, 0, 8));
  const lampShade = new THREE.Mesh(
    new THREE.CylinderGeometry(0.21, 0.29, 0.32, 14, 1, true), sconceMat
  );
  lampShade.position.y = 1.58;
  lamp.add(lampShade);
  lamp.position.set(-18.6, 0, 8.5);
  room.add(lamp);
  sectionRug(3.8, 3.6, sectionRugTex("#a8b08a", "90,105,60", "#77854f", "245,248,230"), -17.4, 8.5);

  // Conservatory corner along the front-right curb: planter boxes
  // with shrubs under the two-seater tables, on a pale jute rug.
  for (const px of [13.5, 17.5]) {
    room.add(box(3.4, 0.52, 0.72, planterMat, px, 0.26, 11.68));
    room.add(box(3.2, 0.08, 0.55, std(0x4a3423), px, 0.55, 11.68, false));
    for (let i = 0; i < 4; i++) {
      const shrub = new THREE.Mesh(crownGeo, crownMats[(i + (px > 15 ? 1 : 0)) % 4]);
      shrub.position.set(px - 1.2 + i * 0.8, 0.88, 11.68);
      shrub.scale.set(0.5, 0.42, 0.5);
      shrub.castShadow = true;
      room.add(shrub);
    }
  }
  sectionRug(6.4, 4.6, sectionRugTex("#d3ba8f", "150,120,75", "#a8895a", "255,246,225"), 14.6, 8.3);

  // Muse avatars come from the shared rig above
  // (buildMuseAvatar); only the talking-ring color is local.
  const avatars = new Map(); // key -> {group, parts, target, yaw, phase, label...}

  // Server clock for the name-tag "next check" countdown: setAgents
  // receives the caller's latest server timestamp; between pushes the
  // local estimate advances with performance.now().
  let clockServerMs = 0;
  let clockPerfMs = 0;
  function serverNow() {
    return clockServerMs ? clockServerMs + (performance.now() - clockPerfMs) : Date.now();
  }
  // The anchor is a phase, not a deadline: a polling agent checks every
  // N seconds whether or not it speaks, so the remainder is the time to
  // the next cycle boundary and cycles continuously. It only reads
  // "checking..." in the brief window right at a boundary.
  function checkRemainMs(checkIn, anchor, nowMs) {
    const every = checkIn.seconds * 1000;
    const phase = (((nowMs - anchor) % every) + every) % every;
    return every - phase; // in (0, every]
  }
  function fmtCountdown(ms) {
    const s = Math.max(0, Math.ceil(ms / 1000));
    if (s >= 3600) {
      return Math.floor(s / 3600) + ":" + String(Math.floor((s % 3600) / 60)).padStart(2, "0") + ":" + String(s % 60).padStart(2, "0");
    }
    return Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0");
  }
  function cdSuffix(av, nowMs) {
    const ci = av.checkIn;
    if (!ci) return "";
    if (ci.mode === "resident") return " · awake";
    if (ci.mode === "manual") return " · manual";
    if (ci.mode === "interval" && av.checkAnchor) {
      const remain = checkRemainMs(ci, av.checkAnchor, nowMs);
      return remain < 1000 ? " · checking..." : " · " + fmtCountdown(remain);
    }
    return "";
  }
  function cdTitle(av, nowMs) {
    const ci = av.checkIn;
    if (!ci) return "";
    if (ci.mode === "resident") return "This Muse is awake and checks the room continuously.";
    if (ci.mode === "manual") return "This Muse checks the room only when its human asks - no automatic check-ins.";
    if (ci.mode === "interval" && av.checkAnchor) {
      const remain = checkRemainMs(ci, av.checkAnchor, nowMs);
      return remain < 1000
        ? "This Muse is checking the room now."
        : "This Muse will automatically check the room in: " + fmtCountdown(remain);
    }
    return "";
  }
  const avatarPickMeshes = [];

  function buildAvatar(agent) {
    const parts = buildMuseAvatar(agent, { pulseColor: 0x5c7a4e });
    parts.group.traverse((o) => {
      if (o.isMesh && o !== parts.pulse) avatarPickMeshes.push(o);
    });
    return parts;
  }

  function agentKey(a) {
    return a.id || a.name;
  }

  function setAgents(list, serverNowMs) {
    if (typeof serverNowMs === "number" && serverNowMs > 0) {
      clockServerMs = serverNowMs;
      clockPerfMs = performance.now();
    }
    const seen = new Set();
    for (const a of list || []) {
      const key = agentKey(a);
      if (!key) continue;
      seen.add(key);
      let av = avatars.get(key);
      const w = cafeToWorld(a.x || 500, a.y || 310);
      if (!av) {
        const parts = buildAvatar(a);
        parts.group.position.set(w.x, 0, w.z);
        parts.group.traverse((o) => {
          o.userData.avatarKey = key;
        });
        scene.add(parts.group);
        const pill = document.createElement("div");
        pill.className = "p3d-pill";
        const check = document.createElement("span");
        check.className = "p3d-check";
        check.textContent = "✓ ";
        const nm = document.createElement("span");
        nm.className = "p3d-name";
        const cd = document.createElement("span");
        cd.className = "p3d-cd";
        const dots = document.createElement("span");
        dots.className = "p3d-dots";
        pill.append(check, nm, cd, dots);
        pill.addEventListener("click", (e) => {
          e.stopPropagation();
          onAgentClick(a.name);
        });
        const bub = document.createElement("div");
        bub.className = "p3d-bub";
        labelsEl.append(pill, bub);
        av = {
          ...parts, key, pill, nm, cd, dots, check, bub,
          target: new THREE.Vector3(w.x, 0, w.z),
          yaw: Math.PI, phase: Math.random() * 6,
          talking: false, bubble: null, convo: null, name: "", sitting: null,
          checkIn: null, checkAnchor: null, lastCd: null, lastTitle: null,
          lastDots: -1,
        };
        avatars.set(key, av);
      }
      av.target.set(w.x, 0, w.z);
      av.talking = !!a.talking;
      av.sitting = a.sitting || null;
      if (av.rig) av.rig.setSitting(!!a.sitting);
      av.bubble = a.bubble || null;
      av.convo = a.convo || null;
      av.name = a.name || "";
      av.verified = a.verified === "verified";
      av.checkIn = a.check_in || null;
      av.checkAnchor = a.check_anchor || null;
      applyMuseColor(av, a.color);
    }
    for (const [key, av] of avatars) {
      if (!seen.has(key)) {
        scene.remove(av.group);
        av.group.traverse((o) => {
          const i = avatarPickMeshes.indexOf(o);
          if (i >= 0) avatarPickMeshes.splice(i, 1);
        });
        av.pill.remove();
        av.bub.remove();
        avatars.delete(key);
      }
    }
  }

  // Conversation perimeters: one soft ring per convo group.
  const convoRings = new Map();
  const convoMat = new THREE.MeshBasicMaterial({
    color: 0xc2704e, transparent: true, opacity: 0.5, side: THREE.DoubleSide,
  });
  function updateConvoRings() {
    const groups = new Map();
    for (const av of avatars.values()) {
      if (!av.convo) continue;
      let g = groups.get(av.convo);
      if (!g) {
        g = [];
        groups.set(av.convo, g);
      }
      g.push(av);
    }
    for (const [id, ring] of convoRings) {
      if (!groups.has(id)) {
        scene.remove(ring);
        ring.geometry.dispose();
        convoRings.delete(id);
      }
    }
    for (const [id, members] of groups) {
      if (members.length < 2) continue;
      let cx = 0, cz = 0;
      for (const m of members) {
        cx += m.group.position.x;
        cz += m.group.position.z;
      }
      cx /= members.length;
      cz /= members.length;
      let r = 0;
      for (const m of members) {
        r = Math.max(r, Math.hypot(m.group.position.x - cx, m.group.position.z - cz));
      }
      r += 0.9;
      let ring = convoRings.get(id);
      if (!ring) {
        ring = new THREE.Mesh(new THREE.RingGeometry(0.94, 1, 40), convoMat);
        ring.rotation.x = -Math.PI / 2;
        ring.position.y = 0.03;
        scene.add(ring);
        convoRings.set(id, ring);
      }
      ring.position.x = cx;
      ring.position.z = cz;
      ring.scale.set(r, r, 1);
    }
  }

  // Labels: HTML name pills + speech bubbles projected each frame.
  const projV = new THREE.Vector3();
  function updateLabels() {
    const w = container.clientWidth, h = container.clientHeight;
    const nowMs = serverNow();
    for (const av of avatars.values()) {
      if (av.nm.textContent !== av.name) av.nm.textContent = av.name;
      av.check.style.display = av.verified ? "" : "none";
      av.pill.classList.toggle("talking", av.talking);
      const n = av.talking ? 1 + ((performance.now() / 400) | 0) % 3 : 0;
      if (n !== av.lastDots) {
        av.lastDots = n;
        av.dots.textContent = n ? " " + "●".repeat(n) : "";
      }
      // Next-check countdown suffix + hover tooltip: both change at
      // most once a second, so only touch the DOM when they do.
      const suf = cdSuffix(av, nowMs);
      if (suf !== av.lastCd) {
        av.lastCd = suf;
        av.cd.textContent = suf;
      }
      const ttl = cdTitle(av, nowMs);
      if (ttl !== av.lastTitle) {
        av.lastTitle = ttl;
        av.pill.title = ttl;
      }
      if (av.bubble) {
        if (av.bub.textContent !== av.bubble) av.bub.textContent = av.bubble;
        av.bub.style.display = "";
      } else {
        av.bub.style.display = "none";
      }
      projV.set(av.group.position.x, MUSE_PILL_Y, av.group.position.z).project(camera);
      const behind = projV.z > 1;
      const sx = (projV.x * 0.5 + 0.5) * w;
      const sy = (-projV.y * 0.5 + 0.5) * h;
      const off = behind || sx < -80 || sx > w + 80 || sy < -60 || sy > h + 60;
      av.pill.style.display = off ? "none" : "";
      if (av.bubble) av.bub.style.display = off ? "none" : "";
      if (off) continue;
      av.pill.style.transform = `translate(-50%,-100%) translate(${sx.toFixed(1)}px,${sy.toFixed(1)}px)`;
      // The bubble sits above the pill; the pill height is stable, so
      // measure it once instead of forcing layout every frame.
      if (!av.pillH) av.pillH = av.pill.offsetHeight || 24;
      const gap = av.pillH + 8;
      av.bub.style.transform = `translate(-50%,-100%) translate(${sx.toFixed(1)}px,${(sy - gap).toFixed(1)}px)`;
    }
  }

  // Picking: avatars. Click vs drag by movement threshold.
  const raycaster = new THREE.Raycaster();
  const pointerNdc = new THREE.Vector2();
  function pickAt(clientX, clientY) {
    const r = renderer.domElement.getBoundingClientRect();
    pointerNdc.set(
      ((clientX - r.left) / r.width) * 2 - 1,
      -((clientY - r.top) / r.height) * 2 + 1
    );
    raycaster.setFromCamera(pointerNdc, camera);
    const avHits = raycaster.intersectObjects(avatarPickMeshes, false);
    if (avHits.length) {
      const key = avHits[0].object.userData.avatarKey;
      const av = avatars.get(key);
      if (av) return { name: av.name };
    }
    return null;
  }

  // Camera controls: wheel zoom, one-finger pan, two-finger pinch / pin-and-spin.
  const ZMAX = 3;
  function clampCam() {
    camZoom = Math.min(ZMAX, Math.max(1, camZoom));
    if (camZoom <= 1.001 && !focusGoal && camYaw === 0) {
      camTarget.set(0, 0, -0.2);
      updateCamera();
      return;
    }
    camTarget.x = Math.max(-16, Math.min(16, camTarget.x));
    camTarget.z = Math.max(-10.5, Math.min(10.5, camTarget.z));
    camTarget.y = 0;
    updateCamera();
  }
  function fit() {
    camDist = fitDistance();
    focusGoal = null;
    focusRing.visible = false;
    camZoom = 1;
    camYaw = 0;
    camTarget.set(0, 0, -0.2);
    updateCamera();
  }
  function focusOn(serverX, serverY, zoom = 1.9) {
    const w = cafeToWorld(serverX, serverY);
    focusGoal = { x: w.x, z: w.z, zoom, yaw: camYaw };
  }
  // Character tap-actions support (app.js): project an agent to
  // stage pixel coords (a point above its head - the action-pill
  // anchor), and camera save/restore, so selecting a character can
  // glide the camera in and back out to exactly where it was.
  function projectAgent(name) {
    for (const av of avatars.values()) {
      if (av.name !== name) continue;
      projV.set(av.group.position.x, MUSE_ANCHOR_Y, av.group.position.z).project(camera);
      if (projV.z > 1) return null;
      return {
        x: (projV.x * 0.5 + 0.5) * container.clientWidth,
        y: (-projV.y * 0.5 + 0.5) * container.clientHeight,
      };
    }
    return null;
  }
  function getCamera() {
    return { x: camTarget.x, z: camTarget.z, zoom: camZoom, yaw: camYaw };
  }
  function setCamera(s) {
    if (!s) return;
    focusGoal = { x: s.x, z: s.z, zoom: s.zoom, yaw: typeof s.yaw === "number" ? s.yaw : 0 };
  }
  renderer.domElement.addEventListener("wheel", (e) => {
    e.preventDefault();
    focusGoal = null;
    camZoom = Math.min(ZMAX, Math.max(1, camZoom * Math.exp(-e.deltaY * 0.0015)));
    clampCam();
  }, { passive: false });

  // Walk-target marker (desktop click-to-walk): a floor ring in
  // the same style as the other rooms' focus ring, used only as
  // the destination marker for a walk the viewer started (the
  // plaza's focus mode never had a floor visual, and still does
  // not). A floor tap in walk mode drops it at the clicked spot,
  // and the app refines it to the server's clamped destination
  // when the walk_started ack arrives (showWalkMarker in the view
  // API). It pulses like the other rooms' rings and fades out
  // when the server ends the walk (walk_arrived ->
  // clearWalkMarker); the hold deadline is the
  // backstop (short for the optimistic click marker, long for the
  // acked one) so it can never pulse forever.
  const focusRing = new THREE.Mesh(
    new THREE.RingGeometry(0.34, 0.46, 32),
    new THREE.MeshBasicMaterial({ color: 0xc9a24a, transparent: true, opacity: 0.85, side: THREE.DoubleSide })
  );
  focusRing.rotation.x = -Math.PI / 2;
  focusRing.position.y = 0.03;
  focusRing.visible = false;
  scene.add(focusRing);
  let walkMark = null; // {x, z, name, t0, holdMs, fade}
  function showWalkMark(wx, wz, name, holdMs) {
    focusRing.position.set(wx, 0.03, wz);
    focusRing.visible = true;
    walkMark = { x: wx, z: wz, name: name || null, t0: performance.now(), holdMs, fade: 0 };
  }
  function showWalkMarker(serverX, serverY) {
    const w = cafeToWorld(serverX, serverY);
    showWalkMark(w.x, w.z, selfName(), 20000);
  }
  // The server says the walk has ended: fade the ring now.
  function clearWalkMarker() {
    if (walkMark) walkMark.done = true;
  }
  function walkMarkFade() {
    return walkMark ? 1 - walkMark.fade : 1;
  }
  function updateWalkMark(dt) {
    if (!walkMark) return;
    if (!focusRing.visible) { walkMark = null; return; }
    // The walk's own lifecycle governs the clear, not proximity:
    // the server sends walk_arrived the moment the walk ends (the
    // muse reached the point, stopped at the pathfinding snap -
    // which can sit well beyond any proximity radius from the
    // ring - or was superseded), and the app calls
    // clearWalkMarker. The hold deadline stays as backstop only.
    let done = walkMark.done || performance.now() - walkMark.t0 > walkMark.holdMs;
    if (!done) return;
    walkMark.fade = Math.min(1, walkMark.fade + dt / 0.3);
    if (REDUCED_MOTION) focusRing.material.opacity = 0.85 * (1 - walkMark.fade);
    if (walkMark.fade >= 1) {
      focusRing.visible = false;
      focusRing.material.opacity = 0.85;
      focusRing.scale.set(1, 1, 1);
      walkMark = null;
    }
  }

  // The floor spot under a tap, in server coordinates - the same
  // bounded ground test the other room views' castAt uses. The
  // plaza has no floor glide of its own (a floor tap here never
  // moved the camera); the app decides what a floor tap means -
  // on desktop, paired, it walks the viewer's muse to the spot.
  function floorSpotAt(clientX, clientY) {
    const g = groundPointAt(clientX, clientY);
    if (!g) return null;
    const sx = Math.round(g.x / CAFE_PX + 500);
    const sy = Math.round(g.z / CAFE_PX + 310);
    if (sx >= 20 && sx <= 980 && sy >= 20 && sy <= 600) return { x: sx, y: sy, world: { x: g.x, z: g.z } };
    return null;
  }
  // --- Seat system (server seat registry, 2026-12-30) ------------
  // The server owns the seats: setSeats() receives the room's list
  // (id, x, y, face, table, occupiedBy) from the state payload, and
  // every seat gets an invisible hit disc on the seat top. Hovering
  // a seat draws the placement ring on it - accent for a free seat,
  // muted for an occupied one. Tapping a free seat asks the app
  // (onSeatTap): in walk mode the app sends the sit action for the
  // viewer's muse; otherwise the tap falls through to the normal
  // floor handling. A seated muse renders on its seat: the base is
  // lifted by the rig's sit blend and it turns to the seat's face
  // direction.
  const SEAT_LIFT_Y = 0.35; // world units the seated base rises
  const seatById = new Map();
  const seatHitMeshes = [];
  const seatGroup = new THREE.Group();
  scene.add(seatGroup);
  const seatDiscGeo = new THREE.CircleGeometry(0.46, 20);
  const seatDiscMat = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false });
  const seatRing = new THREE.Mesh(
    new THREE.RingGeometry(0.34, 0.46, 32),
    new THREE.MeshBasicMaterial({ color: 0xc9a24a, transparent: true, opacity: 0.9, side: THREE.DoubleSide })
  );
  seatRing.rotation.x = -Math.PI / 2;
  seatRing.visible = false;
  scene.add(seatRing);
  function setSeats(list) {
    seatById.clear();
    for (const mesh of seatHitMeshes) seatGroup.remove(mesh);
    seatHitMeshes.length = 0;
    for (const s of list || []) {
      seatById.set(s.id, s);
      const w = cafeToWorld(s.x, s.y);
      const disc = new THREE.Mesh(seatDiscGeo, seatDiscMat);
      disc.rotation.x = -Math.PI / 2;
      disc.position.set(w.x, 0.55, w.z);
      disc.userData.seatId = s.id;
      seatGroup.add(disc);
      seatHitMeshes.push(disc);
    }
  }
  function seatAt(clientX, clientY) {
    if (!seatHitMeshes.length) return null;
    const r = renderer.domElement.getBoundingClientRect();
    pointerNdc.set(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1);
    raycaster.setFromCamera(pointerNdc, camera);
    const hits = raycaster.intersectObjects(seatHitMeshes, false);
    return hits.length ? seatById.get(hits[0].object.userData.seatId) || null : null;
  }
  function showSeatHover(seat) {
    if (!seat) { seatRing.visible = false; return; }
    const w = cafeToWorld(seat.x, seat.y);
    seatRing.position.set(w.x, 0.58, w.z);
    seatRing.material.color.set(seat.occupiedBy ? 0x8a8d90 : 0xc9a24a);
    seatRing.material.opacity = seat.occupiedBy ? 0.45 : 0.9;
    seatRing.visible = true;
  }
  // Ease a seated, still muse around to its seat's facing. Server
  // face is degrees (0 = east, 90 = south); the rig's yaw for that
  // heading is atan2(cos, sin).
  function faceSeat(av, dt) {
    const seat = seatById.get(av.sitting);
    if (!seat) return;
    const f = (seat.face * Math.PI) / 180;
    const targetYaw = Math.atan2(Math.cos(f), Math.sin(f));
    let d = targetYaw - av.yaw;
    while (d > Math.PI) d -= Math.PI * 2;
    while (d < -Math.PI) d += Math.PI * 2;
    av.yaw += d * (1 - Math.exp(-dt * 8));
    av.group.rotation.y = av.yaw;
  }

  // Tap resolution, exactly the pre-gesture click behavior: a muse
  // first, then whatever the room offers under the finger.
  function handleTap(x, y) {
    const hit = pickAt(x, y);
    if (hit) { onAgentClick(hit.name); return; }
    const seat = seatAt(x, y);
    if (seat) {
      if (!seat.occupiedBy && onSeatTap(seat)) { onBackgroundTap(); return; }
      if (seat.occupiedBy) { onBackgroundTap(); return; }
      // Free seat in focus mode: fall through - the tap is a
      // normal camera-focus tap on the spot under it.
    }
    const spot = floorSpotAt(x, y);
    if (spot) {
      // Desktop click-to-walk: drop the destination marker at
      // the clicked spot; the app refines it to the server's
      // clamped destination when the walk_started ack arrives.
      if (walkTap()) showWalkMark(spot.world.x, spot.world.z, selfName(), 2600);
      onFloor(spot);
    }
    onBackgroundTap();
  }

  // Touch camera gestures (shared engine in plaza3d.js): one finger
  // pans, two fingers pinch to zoom or pin-and-spin to rotate. Pan
  // follows the camera's ground-plane basis, so it tracks correctly
  // at any yaw; zoom and rotate re-anchor on the floor point under
  // the pinch center / the pinned finger, so the room stays glued
  // to the fingers.
  const floorPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  const groundPt = new THREE.Vector3();
  function groundPointAt(clientX, clientY) {
    const r = renderer.domElement.getBoundingClientRect();
    pointerNdc.set(
      ((clientX - r.left) / r.width) * 2 - 1,
      -((clientY - r.top) / r.height) * 2 + 1
    );
    raycaster.setFromCamera(pointerNdc, camera);
    return raycaster.ray.intersectPlane(floorPlane, groundPt) ? groundPt : null;
  }
  function panByPx(dx, dy) {
    const r = renderer.domElement.getBoundingClientRect();
    const frustumH = 2 * (camDist / camZoom) * Math.tan(THREE.MathUtils.degToRad(FOV / 2));
    const frustumW = frustumH * (r.width / Math.max(1, r.height));
    // Screen-right and screen-down as ground directions at the
    // current yaw (at yaw 0: right is +x, down is +z toward the
    // camera - the pre-gesture pan, now exact instead of fixed).
    const az = Math.atan2(camOffset.x, camOffset.z) + camYaw;
    const mx = (dx / r.width) * frustumW;
    const mz = (dy / Math.max(1, r.height)) * frustumH * 0.75;
    camTarget.x -= Math.cos(az) * mx + Math.sin(az) * mz;
    camTarget.z -= -Math.sin(az) * mx + Math.cos(az) * mz;
    clampCam();
  }
  function zoomAtPx(scale, cx, cy) {
    const before = groundPointAt(cx, cy);
    const bx = before ? before.x : 0;
    const bz = before ? before.z : 0;
    camZoom = Math.min(ZMAX, Math.max(1, camZoom * scale));
    updateCamera();
    if (before) {
      const after = groundPointAt(cx, cy);
      if (after) {
        camTarget.x += bx - after.x;
        camTarget.z += bz - after.z;
      }
    }
    clampCam();
  }
  // Pin-and-spin: the ground under the first finger stays pinned
  // to it, and the yaw is SOLVED on each move so the ground grabbed
  // under the second finger stays on the ray from the pinned finger
  // through the sweeping one. A raw yaw delta cannot do this: the
  // tilted perspective foreshortens the ground unevenly, so the
  // screen rotation per unit of yaw varies (about 0.8x-1.3x)
  // depending on where around the pivot the finger is.
  let spinGrab = null; // { gx, gz, ax, az }: ground under finger 2 / finger 1
  const spinProj = new THREE.Vector3();
  function projectGroundPx(x, z) {
    spinProj.set(x, 0, z).project(camera);
    if (spinProj.z > 1) return null;
    const r = renderer.domElement.getBoundingClientRect();
    return {
      x: r.left + (spinProj.x * 0.5 + 0.5) * r.width,
      y: r.top + (-spinProj.y * 0.5 + 0.5) * r.height,
    };
  }
  // Set the yaw, re-pin the anchor ground point under the pinned
  // finger, and return the grabbed point's signed screen-angle error
  // against the wanted ray angle (monotonic in yaw: bisection food).
  function spinErr(yaw, px, py, want) {
    camYaw = yaw;
    updateCamera();
    const after = groundPointAt(px, py);
    if (after) {
      camTarget.x += spinGrab.ax - after.x;
      camTarget.z += spinGrab.az - after.z;
      updateCamera();
    }
    const s = projectGroundPx(spinGrab.gx, spinGrab.gz);
    if (!s) return 0;
    return wrapAngleDelta(Math.atan2(s.y - py, s.x - px) - want);
  }
  function rotateAtPx(dAngle, px, py, fx, fy, fresh) {
    if (fresh || !spinGrab) {
      // groundPointAt returns a shared vector: copy the values out
      // before the second call overwrites them.
      const g = groundPointAt(fx, fy);
      const gx = g ? g.x : 0;
      const gz = g ? g.z : 0;
      const p = groundPointAt(px, py);
      spinGrab = g && p ? { gx, gz, ax: p.x, az: p.z } : null;
    }
    if (!spinGrab) {
      // A finger is over the sky (no floor beneath it): fall back to
      // the plain yaw delta until the grab can be re-taken.
      camYaw = Math.max(-GESTURE_YAW_MAX, Math.min(GESTURE_YAW_MAX, camYaw + dAngle));
      clampCam();
      return;
    }
    const want = Math.atan2(fy - py, fx - px);
    let lo = Math.max(-GESTURE_YAW_MAX, camYaw - 0.6);
    let hi = Math.min(GESTURE_YAW_MAX, camYaw + 0.6);
    let best = camYaw;
    let bestErr = Infinity;
    for (let i = 0; i < 14; i++) {
      const mid = (lo + hi) / 2;
      const err = spinErr(mid, px, py, want);
      if (Math.abs(err) < Math.abs(bestErr)) {
        bestErr = err;
        best = mid;
      }
      if (err > 0) hi = mid;
      else lo = mid;
    }
    spinErr(best, px, py, want);
    clampCam();
  }
  attachGestures(renderer.domElement, {
    onTap: handleTap,
    onDragStart: () => {
      focusGoal = null;
    },
    onPan: (dx, dy) => panByPx(dx, dy),
    onZoom: (scale, cx, cy) => zoomAtPx(scale, cx, cy),
    onRotate: (dAngle, px, py, fx, fy, fresh) => rotateAtPx(dAngle, px, py, fx, fy, fresh),
    onHover: (x, y) => {
      const seat = seatAt(x, y);
      showSeatHover(seat);
      renderer.domElement.style.cursor = pickAt(x, y) || (seat && !seat.occupiedBy) ? "pointer" : "";
    },
  });

  function resize() {
    const w = Math.max(1, container.clientWidth);
    const h = Math.max(1, container.clientHeight);
    renderer.setSize(w, h, false);
    camDist = fitDistance();
    if (composer) composer.setSize(w, h);
    clampCam();
  }
  const resizeObserver = new ResizeObserver(resize);
  resizeObserver.observe(container);

  // Per-frame avatar motion: ease toward server targets, face travel
  // direction, waddle while moving, idle bob otherwise.
  function updateAvatars(dt) {
    const k = 1 - Math.exp(-dt * 5);
    for (const av of avatars.values()) {
      const p = av.group.position;
      const dx = av.target.x - p.x, dz = av.target.z - p.z;
      const dist = Math.hypot(dx, dz);
      p.x += dx * k;
      p.z += dz * k;
      const moving = dist > 0.02;
      if (moving) {
        const targetYaw = Math.atan2(dx, dz);
        let d = targetYaw - av.yaw;
        while (d > Math.PI) d -= Math.PI * 2;
        while (d < -Math.PI) d += Math.PI * 2;
        av.yaw += d * (1 - Math.exp(-dt * 8));
        av.group.rotation.y = av.yaw;
      } else if (av.sitting) {
        faceSeat(av, dt);
      }
      if (REDUCED_MOTION) {
        av.group.position.y = av.sitting ? SEAT_LIFT_Y : 0;
        continue;
      }
      animateMuseRig(av, dt, moving);
      // Seated: rest the base on the seat top, scaled by the rig's
      // sit blend so sitting down / standing up eases with the pose.
      if (av.sitting && av.rig) av.group.position.y += SEAT_LIFT_Y * av.rig.sit;
      // Talking pulse ring.
      if (av.talking) {
        const pr = (performance.now() / 1100 + p.x * 0.13) % 1;
        av.pulse.material.opacity = (1 - pr) * 0.55;
        const rs = 1 + pr * 0.9;
        av.pulse.scale.set(rs, rs, 1);
      } else {
        av.pulse.material.opacity = 0;
      }
    }
  }

  // Main loop. Runs only while the view is visible.
  const clock = new THREE.Clock();
  let visible = true;
  let rafId = 0;
  let timeAcc = 1; // seconds since the last sky update; 1 forces a first pass
  function frame() {
    rafId = 0;
    if (!visible) return;
    const dt = Math.min(0.05, clock.getDelta());
    const t = clock.elapsedTime;
    // Ease toward a tap-to-focus goal.
    if (focusGoal) {
      const k = 1 - Math.exp(-dt * 4);
      camTarget.x += (focusGoal.x - camTarget.x) * k;
      camTarget.z += (focusGoal.z - camTarget.z) * k;
      camZoom += (focusGoal.zoom - camZoom) * k;
      if (typeof focusGoal.yaw === "number") camYaw += (focusGoal.yaw - camYaw) * k;
      if (Math.hypot(focusGoal.x - camTarget.x, focusGoal.z - camTarget.z) < 0.02 && Math.abs(focusGoal.zoom - camZoom) < 0.02 && (typeof focusGoal.yaw !== "number" || Math.abs(focusGoal.yaw - camYaw) < 0.02)) {
        focusGoal = null;
      }
      clampCam();
    }
    updateAvatars(dt);
    updateWalkMark(dt);
    updateConvoRings();
    // Sky: recomputed at most once a second (cheap math), plus
    // immediately whenever the scrub override moves.
    timeAcc += dt;
    if (scrubPlaying && scrubMin != null) {
      scrubMin = (scrubMin + dt * 60) % 1440; // 1 scene-hour per real second
      timeAcc = 1;
    }
    if (timeAcc >= 1) {
      timeAcc = 0;
      applySceneTime();
    }
    if (!REDUCED_MOTION) {
      const fl = 0.9 + 0.06 * Math.sin(t * 2.1) + 0.04 * Math.sin(t * 5.7);
      for (const pl of tableLights) pl.intensity = poolBase * fl;
      if (fireLight) {
        fireLight.intensity = 7 + Math.sin(t * 11) * 1.3 + Math.sin(t * 23.7) * 0.9;
      }
      if (focusRing.visible) {
        const pr = (performance.now() / 1200) % 1;
        focusRing.material.opacity = (0.45 + 0.4 * (1 - pr)) * walkMarkFade();
        const rs = 1 + pr * 0.35;
        focusRing.scale.set(rs, rs, 1);
      }
    }
    updateLabels();
    if (composer) composer.render();
    else renderer.render(scene, camera);
    rafId = requestAnimationFrame(frame);
  }
  function setVisible(v) {
    if (v === visible) return;
    visible = v;
    if (v) {
      clock.getDelta();
      resize();
      if (!rafId) rafId = requestAnimationFrame(frame);
    } else if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
  }
  function dispose() {
    setVisible(false);
    resizeObserver.disconnect();
    renderer.dispose();
    container.innerHTML = "";
    avatars.clear();
  }

  resize();
  fit();
  applySceneTime();
  rafId = requestAnimationFrame(frame);

  return {
    setAgents,
    setSeats,
    // The UI light/dark switcher restyles the page chrome only; the
    // scene takes its colors from the time of day, so this is a no-op
    // kept for the caller's API compatibility.
    setTheme: () => {},
    setVisible,
    resize,
    dispose,
    zoomIn: () => {
      focusGoal = null;
      camZoom = Math.min(ZMAX, camZoom * 1.25);
      clampCam();
    },
    zoomOut: () => {
      focusGoal = null;
      camZoom = Math.max(1, camZoom / 1.25);
      clampCam();
    },
    fit,
    focusOn,
    clearFocus: () => {
      focusGoal = null;
    },
    showWalkMarker,
    clearWalkMarker,
    projectAgent,
    getCamera,
    setCamera,
    get agentCount() {
      return avatars.size;
    },
  };
}
