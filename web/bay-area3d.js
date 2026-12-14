// bay-area3d.js - isometric 3D Bay Area lounge view (Three.js, vendored).
// A lounge inside the hotel: redwood and brushed steel, a coffee bar
// corner, a cable-car inspired bench, and one long window wall looking
// out over a stylized bay - water, rolling hills, a suspension-bridge
// silhouette and a soft band of fog outside the glass. Fixed dollhouse
// camera, procedural furniture, little Muse avatar characters.
// Server world (1000x620, y-down) maps to floor units: 1 unit = 50px.
import * as THREE from "./three.module.min.js";
import { serverToWorld, plazaTimeOfDay } from "./plaza3d.js";
import { attachGestures, GESTURE_YAW_MAX, wrapAngleDelta } from "./plaza3d.js";

const PX = 1 / 50; // server px -> world units
const ROOM_W = 1000 * PX; // 20
const ROOM_H = 620 * PX; // 12.4
const HX = ROOM_W / 2; // 10
const HZ = ROOM_H / 2; // 6.2
const WALL_H = 4.6;
const WALL_T = 0.6;

const REDUCED_MOTION = (() => {
  try {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  } catch {
    return false;
  }
})();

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

// A thin cylinder stretched between two points (bridge cables, bench
// straps, shelf rods). No shadows: these read as line, not mass.
function beam(x1, y1, z1, x2, y2, z2, r, mat) {
  const a = new THREE.Vector3(x1, y1, z1);
  const b = new THREE.Vector3(x2, y2, z2);
  const len = a.distanceTo(b);
  const m = new THREE.Mesh(new THREE.CylinderGeometry(r, r, len, 6), mat);
  m.position.copy(a).lerp(b, 0.5);
  m.quaternion.setFromUnitVectors(
    new THREE.Vector3(0, 1, 0),
    b.sub(a).normalize()
  );
  m.castShadow = false;
  m.receiveShadow = false;
  return m;
}

const clamp01 = (v) => Math.min(1, Math.max(0, v));
const lerpN = (a, b, t) => a + (b - a) * t;
function lerpHex(a, b, t) {
  const r = Math.round(lerpN((a >> 16) & 255, (b >> 16) & 255, t));
  const g = Math.round(lerpN((a >> 8) & 255, (b >> 8) & 255, t));
  const bl = Math.round(lerpN(a & 255, b & 255, t));
  return (r << 16) | (g << 8) | bl;
}

// Bay Area palette: fog grey, bay blue, redwood brown, brushed steel,
// and one quiet bridge-orange accent. Material colors never change on
// their own: the scene's light and dark come from the time of day (see
// plazaTimeOfDay), never from the UI theme.
const PALETTE = {
  bg: 0xdfe7ea,
  floor: 0x8a5a3c, wall: 0xe8e2d6, fogWall: 0xd8dde0,
  steel: 0x9aa4ab, steelDark: 0x5f6a70,
  redwood: 0x7c4a2e, redwoodDark: 0x5d3620,
  rug: 0x51707e, bridge: 0xc05a2e,
  waterDay: 0x6f97a8, waterNight: 0x22384c,
  hillDay: 0x8a9a7a, hillNight: 0x2c3a3a,
};

const COMMONS_TZ = "America/Los_Angeles";
const COMMONS_FMT = new Intl.DateTimeFormat("en-US", {
  timeZone: COMMONS_TZ, hourCycle: "h23",
  hour: "2-digit", minute: "2-digit", second: "2-digit",
});

export function createBayAreaView(container, opts = {}) {
  const onAgentClick = opts.onAgentClick || (() => {});
  const onBackgroundTap = opts.onBackgroundTap || (() => {});
  const onFloor = opts.onFloor || (() => {});
  // opts.theme is accepted for compatibility but deliberately unused:
  // the scene's colors come from the time of day alone.

  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.1;
  renderer.domElement.className = "p3d-canvas";
  container.appendChild(renderer.domElement);

  const labelsEl = document.createElement("div");
  labelsEl.className = "p3d-labels";
  container.appendChild(labelsEl);

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(PALETTE.bg);

  // Same dollhouse camera as the cafe and lobby views: a mild
  // perspective lens from the front, raised and nudged right of
  // center, so the side walls read in perspective.
  const FOV = 32;
  const camera = new THREE.PerspectiveCamera(FOV, 1, 0.1, 220);
  const camOffset = new THREE.Vector3(0, 20, 14.41).normalize();
  let camDist = 36; // recomputed by fitDistance() for the room + aspect
  const camTarget = new THREE.Vector3(0, 0, -0.2);
  let camZoom = 1;
  let camYaw = 0; // touch rotate: orbit offset from the home azimuth (rad)
  // Tap-to-focus: a goal the camera eases toward (null = free camera).
  let focusGoal = null;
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
    return Math.max(23.5 / 2 / tanH, 16.5 / 2 / tanV) * 1.03;
  }

  // Lights: hemisphere + ambient fill, the sun/moon directional
  // (angled to stream through the window wall), and warm interior
  // pools over the seating and the coffee bar that burn a little
  // brighter after dark.
  const hemi = new THREE.HemisphereLight(0xfff4e0, 0xb08d5f, 0.85);
  scene.add(hemi);
  const amb = new THREE.AmbientLight(0xfff2e0, 0.35);
  scene.add(amb);
  const sun = new THREE.DirectionalLight(0xffe7c4, 1.6);
  sun.position.set(-12, 16, 9);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.camera.left = -16;
  sun.shadow.camera.right = 16;
  sun.shadow.camera.top = 14;
  sun.shadow.camera.bottom = -14;
  sun.shadow.camera.near = 2;
  sun.shadow.camera.far = 60;
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.03;
  scene.add(sun);
  scene.add(sun.target);
  const pools = [];
  for (const [lx, lz] of [[-4.5, 0.8], [3.5, 0.8], [8.6, -2.6], [0, 4.2]]) {
    const pl = new THREE.PointLight(0xffc98a, 12, 13, 1.8);
    pl.position.set(lx, 3.4, lz);
    scene.add(pl);
    pools.push(pl);
  }

  // Gentle bloom, same vendored passes as the other views; any
  // failure leaves plain rendering in place.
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

  // --- Time of day ---------------------------------------------------
  // Materials whose colors the sky state steers; assigned during
  // construction below, read by applySceneTime (first called at the
  // end of construction).
  let poolBase = 12;
  let glassMat = null;
  let waterMat = null;
  let hillMat = null;
  let fogMats = [];
  let sconceGlowMat = null;
  let waterTex = null;
  function commonsMinutes() {
    const parts = COMMONS_FMT.formatToParts(new Date(serverNow()));
    let hh = 0, mm = 0, ss = 0;
    for (const p of parts) {
      if (p.type === "hour") hh = Number(p.value) % 24;
      else if (p.type === "minute") mm = Number(p.value);
      else if (p.type === "second") ss = Number(p.value);
    }
    return hh * 60 + mm + ss / 60;
  }
  function applySceneTime() {
    const st = plazaTimeOfDay(commonsMinutes() / 60);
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
      for (const pl of pools) pl.intensity = poolBase;
    }
    const df = st.dayFactor;
    if (waterMat) waterMat.color.setHex(lerpHex(PALETTE.waterNight, PALETTE.waterDay, df));
    if (hillMat) hillMat.color.setHex(lerpHex(PALETTE.hillNight, PALETTE.hillDay, df));
    if (glassMat) glassMat.opacity = 0.1 + 0.06 * (1 - df);
    for (const fm of fogMats) {
      fm.opacity = fm.userData.baseOpacity * (0.55 + 0.45 * df);
    }
    if (sconceGlowMat) sconceGlowMat.emissiveIntensity = st.sconceInt;
  }

  const room = new THREE.Group();
  scene.add(room);

  // Floor: redwood planks from a procedural canvas texture - long
  // boards, per-board tone variation, grain streaks, dark seams.
  const floorTex = makeCanvas(1024, 640, (c, w, h) => {
    c.fillStyle = "#7c4a2e";
    c.fillRect(0, 0, w, h);
    let seed = 19;
    const rnd = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    const bh = 64; // board height
    for (let by = 0; by < h / bh; by++) {
      const v = rnd() * 16 - 8;
      c.fillStyle = `rgb(${138 + v},${84 + v * 0.7},${52 + v * 0.5})`;
      c.fillRect(0, by * bh + 1, w, bh - 2);
      // Grain streaks along the board.
      for (let i = 0; i < 22; i++) {
        const gy = by * bh + rnd() * bh;
        c.strokeStyle = `rgba(70,38,18,${0.08 + rnd() * 0.13})`;
        c.lineWidth = 0.8 + rnd() * 1.6;
        c.beginPath();
        c.moveTo(0, gy);
        c.bezierCurveTo(w * 0.3, gy + rnd() * 5 - 2.5, w * 0.7, gy + rnd() * 5 - 2.5, w, gy + rnd() * 4 - 2);
        c.stroke();
      }
      // Board end joints, staggered per row.
      c.fillStyle = "rgba(50,26,12,.5)";
      const jx = ((by * 397) % w);
      c.fillRect(jx, by * bh, 2.5, bh);
      c.fillRect((jx + w / 2) % w, by * bh, 2.5, bh);
      c.fillStyle = "rgba(40,20,8,.55)";
      c.fillRect(0, by * bh, w, 2);
    }
  });
  floorTex.wrapS = floorTex.wrapT = THREE.RepeatWrapping;
  floorTex.repeat.set(2, 1.4);
  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(ROOM_W, ROOM_H),
    std(PALETTE.floor, { map: floorTex, roughness: 0.8 })
  );
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;
  room.add(floor);
  // Ground skirt under the dollhouse cutout.
  const skirt = box(ROOM_W + 3, 0.8, ROOM_H + 3, std(0x4c443c), 0, -0.42, 0, false);
  skirt.receiveShadow = true;
  room.add(skirt);
  // Brushed-steel inlay strips tracing the floor edge.
  const steelMat = std(PALETTE.steel, { roughness: 0.35, metalness: 0.7 });
  const steelDarkMat = std(PALETTE.steelDark, { roughness: 0.45, metalness: 0.6 });
  room.add(box(ROOM_W - 1.2, 0.03, 0.08, steelMat, 0, 0.015, -HZ + 0.6, false));
  room.add(box(ROOM_W - 1.2, 0.03, 0.08, steelMat, 0, 0.015, HZ - 0.6, false));
  room.add(box(0.08, 0.03, ROOM_H - 1.2, steelMat, -HX + 0.6, 0.015, 0, false));
  room.add(box(0.08, 0.03, ROOM_H - 1.2, steelMat, HX - 0.6, 0.015, 0, false));

  // Central rug: bay-blue field, fog-grey border, a quiet wave motif.
  const rugTex = makeCanvas(512, 384, (c, w, h) => {
    c.fillStyle = "#51707e";
    c.fillRect(0, 0, w, h);
    c.strokeStyle = "#c8ced0";
    c.lineWidth = 9;
    c.strokeRect(15, 15, w - 30, h - 30);
    c.strokeStyle = "rgba(230,235,238,.45)";
    c.lineWidth = 3;
    c.strokeRect(33, 33, w - 66, h - 66);
    // Rows of soft wave arcs.
    c.strokeStyle = "rgba(220,232,238,.28)";
    c.lineWidth = 3;
    for (let row = 0; row < 5; row++) {
      const y = 78 + row * 52;
      for (let x = 52; x < w - 30; x += 62) {
        c.beginPath();
        c.arc(x + (row % 2) * 28, y, 20, Math.PI * 1.08, Math.PI * 1.92);
        c.stroke();
      }
    }
    // One bridge-orange stitch line through the middle.
    c.strokeStyle = "rgba(192,90,46,.65)";
    c.lineWidth = 3;
    c.beginPath(); c.moveTo(48, h / 2); c.lineTo(w - 48, h / 2); c.stroke();
  });
  const rug = new THREE.Mesh(
    new THREE.PlaneGeometry(9.6, 7.0),
    std(PALETTE.rug, { map: rugTex, roughness: 1 })
  );
  rug.rotation.x = -Math.PI / 2;
  rug.position.set(-0.6, 0.01, 0.9);
  rug.receiveShadow = true;
  room.add(rug);

  // Walls: fog-grey plaster sides, low dollhouse curb at the front,
  // redwood baseboards and a steel cap rail. The back wall is the
  // window wall, built separately below.
  const plasterTex = makeCanvas(512, 512, (c, w, h) => {
    c.fillStyle = "#ece7dc";
    c.fillRect(0, 0, w, h);
    let seed = 53;
    const rnd = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    for (let i = 0; i < 80; i++) {
      const x = rnd() * w, y = rnd() * h, r = 30 + rnd() * 90;
      const grad = c.createRadialGradient(x, y, 0, x, y, r);
      const tone = rnd() > 0.5 ? "206,210,212" : "255,252,244";
      grad.addColorStop(0, `rgba(${tone},.10)`);
      grad.addColorStop(1, `rgba(${tone},0)`);
      c.fillStyle = grad;
      c.beginPath(); c.arc(x, y, r, 0, 7); c.fill();
    }
    for (let s = 0; s < 2200; s++) {
      c.fillStyle = rnd() > 0.5 ? "rgba(140,148,152,.05)" : "rgba(255,255,255,.06)";
      c.fillRect(rnd() * w, rnd() * h, 1.5, 1.5);
    }
  });
  plasterTex.wrapS = plasterTex.wrapT = THREE.RepeatWrapping;
  plasterTex.repeat.set(3, 1);
  const wallMat = std(PALETTE.wall, { map: plasterTex, roughness: 0.95 });
  const fogWallMat = std(PALETTE.fogWall, { map: plasterTex, roughness: 0.95 });
  const redwoodMat = std(PALETTE.redwood, { roughness: 0.85 });
  const redwoodDarkMat = std(PALETTE.redwoodDark, { roughness: 0.9 });
  room.add(box(WALL_T, WALL_H, ROOM_H, fogWallMat, -HX - WALL_T / 2, WALL_H / 2, 0));
  room.add(box(WALL_T, WALL_H, ROOM_H, fogWallMat, HX + WALL_T / 2, WALL_H / 2, 0));
  room.add(box(ROOM_W + 2 * WALL_T, 0.9, WALL_T, fogWallMat, 0, 0.45, HZ + WALL_T / 2));
  room.add(box(WALL_T + 0.15, 0.18, ROOM_H, steelMat, -HX - WALL_T / 2, WALL_H + 0.09, 0));
  room.add(box(WALL_T + 0.15, 0.18, ROOM_H, steelMat, HX + WALL_T / 2, WALL_H + 0.09, 0));
  room.add(box(ROOM_W + 2 * WALL_T, 0.22, WALL_T + 0.12, steelMat, 0, 1.0, HZ + WALL_T / 2));
  room.add(box(0.1, 0.26, ROOM_H, redwoodMat, -HX + 0.05, 0.13, 0, false));
  room.add(box(0.1, 0.26, ROOM_H, redwoodMat, HX - 0.05, 0.13, 0, false));

  // Redwood slat paneling on the left wall: vertical boards with dark
  // seams and a steel chair rail - the warm side of the room.
  const slatTex = makeCanvas(256, 256, (c, w, h) => {
    c.fillStyle = "#7c4a2e";
    c.fillRect(0, 0, w, h);
    let seed = 29;
    const rnd = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    for (let x = 0; x < w; x += 32) {
      const v = rnd() * 14 - 7;
      c.fillStyle = `rgb(${132 + v},${80 + v * 0.7},${50 + v * 0.5})`;
      c.fillRect(x + 1.5, 0, 29, h);
      for (let i = 0; i < 9; i++) {
        const gx = x + 4 + rnd() * 24;
        c.strokeStyle = `rgba(66,36,16,${0.08 + rnd() * 0.1})`;
        c.lineWidth = 1;
        c.beginPath(); c.moveTo(gx, 0); c.lineTo(gx + rnd() * 3 - 1.5, h); c.stroke();
      }
    }
  });
  slatTex.wrapS = slatTex.wrapT = THREE.RepeatWrapping;
  slatTex.repeat.set(4, 1);
  const slatPanel = new THREE.Mesh(
    new THREE.PlaneGeometry(ROOM_H - 1.4, 2.5),
    std(0xffffff, { map: slatTex, roughness: 0.85 })
  );
  slatPanel.rotation.y = Math.PI / 2;
  slatPanel.position.set(-HX + 0.06, 1.55, 0);
  slatPanel.receiveShadow = true;
  room.add(slatPanel);
  room.add(box(0.08, 0.1, ROOM_H - 1.4, steelMat, -HX + 0.08, 2.85, 0, false));
  room.add(box(0.08, 0.1, ROOM_H - 1.4, steelMat, -HX + 0.08, 0.3, 0, false));

  // --- The window wall and the bay beyond -----------------------------
  // Four tall window bays across the back wall: a low redwood sill
  // wall, a steel header, slim steel pillars between the panes, and
  // glass you can actually see the bay through.
  const WIN_TOP = 4.0;
  const WIN_BOT = 0.95;
  room.add(box(ROOM_W + 2 * WALL_T, WIN_BOT, WALL_T, redwoodMat, 0, WIN_BOT / 2, -HZ - WALL_T / 2));
  room.add(box(ROOM_W + 2 * WALL_T, WALL_H - WIN_TOP, WALL_T, fogWallMat, 0, (WALL_H + WIN_TOP) / 2, -HZ - WALL_T / 2));
  room.add(box(ROOM_W + 2 * WALL_T, 0.18, WALL_T + 0.15, steelMat, 0, WALL_H + 0.09, -HZ - WALL_T / 2));
  room.add(box(ROOM_W, 0.14, 0.16, steelMat, 0, WIN_TOP + 0.02, -HZ + 0.1, false));
  room.add(box(ROOM_W, 0.12, 0.34, redwoodDarkMat, 0, WIN_BOT + 0.02, -HZ + 0.14, false));
  glassMat = new THREE.MeshStandardMaterial({
    color: 0xdcecf2, transparent: true, opacity: 0.14,
    roughness: 0.08, metalness: 0.1, side: THREE.DoubleSide, depthWrite: false,
  });
  const bayCount = 4;
  const bayW = ROOM_W / bayCount;
  for (let i = 0; i < bayCount; i++) {
    const cx = -HX + bayW * (i + 0.5);
    const pane = new THREE.Mesh(new THREE.PlaneGeometry(bayW - 0.5, WIN_TOP - WIN_BOT), glassMat);
    pane.position.set(cx, (WIN_TOP + WIN_BOT) / 2, -HZ - 0.05);
    room.add(pane);
    // One slim horizontal muntin per pane.
    room.add(box(bayW - 0.5, 0.06, 0.06, steelDarkMat, cx, (WIN_TOP + WIN_BOT) / 2, -HZ + 0.02, false));
    if (i > 0) {
      room.add(box(0.22, WIN_TOP - WIN_BOT, 0.22, steelMat, -HX + bayW * i, (WIN_TOP + WIN_BOT) / 2, -HZ));
    }
  }
  room.add(box(0.22, WIN_TOP - WIN_BOT, 0.22, steelMat, -HX + 0.11, (WIN_TOP + WIN_BOT) / 2, -HZ));
  room.add(box(0.22, WIN_TOP - WIN_BOT, 0.22, steelMat, HX - 0.11, (WIN_TOP + WIN_BOT) / 2, -HZ));

  // Soft radial glow texture for daylight pools on the floor.
  const glowTex = makeCanvas(128, 128, (c, w, h) => {
    const g = c.createRadialGradient(64, 64, 4, 64, 64, 62);
    g.addColorStop(0, "rgba(214,232,240,0.8)");
    g.addColorStop(0.55, "rgba(214,232,240,0.3)");
    g.addColorStop(1, "rgba(214,232,240,0)");
    c.fillStyle = g;
    c.fillRect(0, 0, w, h);
  });
  for (const px of [-5, 0, 5]) {
    const patch = new THREE.Mesh(
      new THREE.PlaneGeometry(4.6, 3.0),
      new THREE.MeshBasicMaterial({ map: glowTex, transparent: true, opacity: 0.4, depthWrite: false })
    );
    patch.rotation.x = -Math.PI / 2;
    patch.rotation.z = 0.15;
    patch.position.set(px, 0.015, -HZ + 2.4);
    room.add(patch);
  }

  // The view outside: a separate group beyond the glass. Stylized,
  // flat-toned shapes - bay water below, a shoreline, rolling hills,
  // the bridge, and fog that never quite lifts.
  const outside = new THREE.Group();
  scene.add(outside);
  waterTex = makeCanvas(512, 256, (c, w, h) => {
    c.fillStyle = "#ffffff";
    c.fillRect(0, 0, w, h);
    let seed = 37;
    const rnd = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    // Short horizontal wave dashes, denser near the top (far shore).
    for (let i = 0; i < 340; i++) {
      const x = rnd() * w, y = rnd() * h;
      const len = 8 + rnd() * 26;
      c.strokeStyle = rnd() > 0.45 ? "rgba(255,255,255,.35)" : "rgba(40,70,90,.18)";
      c.lineWidth = 1.6;
      c.beginPath(); c.moveTo(x, y); c.lineTo(x + len, y); c.stroke();
    }
  });
  waterTex.wrapS = waterTex.wrapT = THREE.RepeatWrapping;
  waterTex.repeat.set(3, 2);
  waterMat = std(0xffffff, { map: waterTex, roughness: 0.55 });
  waterMat.color.setHex(PALETTE.waterDay);
  const water = new THREE.Mesh(new THREE.PlaneGeometry(72, 26), waterMat);
  water.rotation.x = -Math.PI / 2;
  water.position.set(0, -1.6, -HZ - 15);
  outside.add(water);
  // A pale shoreline strip where the water meets the hills.
  const shore = new THREE.Mesh(
    new THREE.PlaneGeometry(72, 2.2),
    std(0xcfc4a8, { roughness: 1 })
  );
  shore.rotation.x = -Math.PI / 2;
  shore.position.set(0, -1.45, -HZ - 27.5);
  outside.add(shore);
  // Rolling hills: big flattened spheres in two receding rows.
  hillMat = std(PALETTE.hillDay, { roughness: 1 });
  const hillMatFar = std(0xa8b39a, { roughness: 1 });
  const hillGeo = new THREE.SphereGeometry(1, 20, 14);
  const hillSpots = [
    [-16, -30, 9, 3.4, 0], [-4, -31, 11, 4.2, 0], [9, -30.5, 10, 3.8, 0], [20, -30, 8, 3.0, 0],
    [-11, -26.5, 7, 2.4, 1], [3, -27, 8, 2.8, 1], [15, -26.5, 6.5, 2.2, 1],
  ];
  for (const [hx2, hz2, s, sy, far] of hillSpots) {
    const hill = new THREE.Mesh(hillGeo, far ? hillMatFar : hillMat);
    hill.scale.set(s, sy, s * 0.55);
    hill.position.set(hx2, -1.7, hz2);
    outside.add(hill);
  }
  // A low, quiet skyline along the near shore - plain blocks, no signs.
  const skylineMat = std(0x8d99a0, { roughness: 1 });
  const skylineMat2 = std(0x76828a, { roughness: 1 });
  [[-13.5, 1.6], [-12.2, 2.4], [-10.6, 1.3], [11.4, 1.9], [13, 1.4], [14.4, 2.2]].forEach(([sx, sh], i) => {
    const b = new THREE.Mesh(new THREE.BoxGeometry(1.1, sh, 1), i % 2 ? skylineMat2 : skylineMat);
    b.position.set(sx, -1.5 + sh / 2, -HZ - 24.5);
    outside.add(b);
  });

  // The bridge: two towers, a deck, suspender cables - bridge-orange,
  // kept muted so it reads as an accent through the fog, not a logo.
  const bridgeMat = std(PALETTE.bridge, { roughness: 0.7 });
  const bridgeDarkMat = std(0x8a4526, { roughness: 0.8 });
  const BRZ = -HZ - 20; // bridge line, out over the water
  const deckY = 1.1;
  const deck = new THREE.Mesh(new THREE.BoxGeometry(46, 0.35, 1.1), bridgeDarkMat);
  deck.position.set(0, deckY, BRZ);
  outside.add(deck);
  for (const tx of [-7.5, 7.5]) {
    for (const side of [-0.42, 0.42]) {
      const leg = new THREE.Mesh(new THREE.BoxGeometry(0.55, 7.6, 0.4), bridgeMat);
      leg.position.set(tx + side * 0.9, deckY + 2.4, BRZ);
      outside.add(leg);
    }
    const cross = new THREE.Mesh(new THREE.BoxGeometry(2.3, 0.4, 0.4), bridgeMat);
    cross.position.set(tx, deckY + 4.6, BRZ);
    outside.add(cross);
    const cross2 = new THREE.Mesh(new THREE.BoxGeometry(2.3, 0.35, 0.4), bridgeMat);
    cross2.position.set(tx, deckY + 1.6, BRZ);
    outside.add(cross2);
  }
  // Main cables: a sagging run tower to tower, rising to the anchors.
  const cableMat = std(0x6e3a24, { roughness: 0.6 });
  const cableSegs = 18;
  let prev = null;
  for (let i = 0; i <= cableSegs; i++) {
    const t = i / cableSegs;
    const x = -23 + t * 46;
    // Parabola between the two tower tops, dipping near deck level
    // mid-span; outside the towers it eases down to the anchorages.
    let cy;
    if (Math.abs(x) <= 7.5) {
      const k = x / 7.5;
      cy = deckY + 0.7 + 4.7 * k * k;
    } else {
      const k = Math.min(1, (Math.abs(x) - 7.5) / 15.5);
      cy = deckY + 5.4 - k * 2.6;
    }
    const pt = [x, cy, BRZ];
    if (prev) outside.add(beam(prev[0], prev[1], prev[2], pt[0], pt[1], pt[2], 0.05, cableMat));
    // Suspenders from the main cable down to the deck, mid-span only.
    if (Math.abs(x) < 7.4 && i % 2 === 0 && cy > deckY + 0.5) {
      outside.add(beam(x, cy, BRZ, x, deckY + 0.2, BRZ, 0.025, cableMat));
    }
    prev = pt;
  }

  // Fog: three soft translucent bands at different depths, plus one
  // thin sheet right against the glass. They drift very slowly.
  const fogDefs = [
    { y: 2.6, z: -HZ - 9, h: 2.4, o: 0.32 },
    { y: 1.4, z: -HZ - 16, h: 1.7, o: 0.42 },
    { y: 3.4, z: -HZ - 24, h: 2.8, o: 0.3 },
    { y: 2.2, z: -HZ - 1.6, h: 1.5, o: 0.16 },
  ];
  const fogPlanes = [];
  for (const fd of fogDefs) {
    const fm = new THREE.MeshBasicMaterial({
      color: 0xf2f5f5, transparent: true, opacity: fd.o, depthWrite: false, side: THREE.DoubleSide,
    });
    fm.userData.baseOpacity = fd.o;
    const fp = new THREE.Mesh(new THREE.PlaneGeometry(64, fd.h), fm);
    fp.position.set(0, fd.y, fd.z);
    outside.add(fp);
    fogMats.push(fm);
    fogPlanes.push(fp);
  }

  // Sconce glows on the side walls (emissive orbs - the light itself
  // comes from the point lights above; no hanging fixtures).
  sconceGlowMat = new THREE.MeshStandardMaterial({
    color: 0xffe9c4, emissive: 0xffc98a, emissiveIntensity: 1.2, roughness: 0.5,
  });
  for (const [sx, sz] of [[-HX + 0.18, -3.2], [-HX + 0.18, 3.2], [HX - 0.18, 2.8]]) {
    const orb = new THREE.Mesh(new THREE.SphereGeometry(0.11, 12, 12), sconceGlowMat);
    orb.position.set(sx, 3.1, sz);
    room.add(orb);
    room.add(box(sx < 0 ? 0.1 : 0.1, 0.3, 0.08, steelDarkMat, sx, 2.92, sz, false));
  }

  // Room sign on the left wall: a steel plaque, plain lettering.
  const signTex = makeCanvas(512, 128, (c, w, h) => {
    c.fillStyle = "#39434a";
    c.fillRect(0, 0, w, h);
    c.strokeStyle = "#c8ced0";
    c.lineWidth = 4;
    c.strokeRect(8, 8, w - 16, h - 16);
    c.fillStyle = "#eef1f2";
    c.font = "600 52px Georgia, 'Times New Roman', serif";
    c.textAlign = "center";
    c.textBaseline = "middle";
    c.fillText("BAY AREA", w / 2, h / 2 + 2);
  });
  const sign = new THREE.Mesh(
    new THREE.PlaneGeometry(2.6, 0.65),
    new THREE.MeshStandardMaterial({ map: signTex, roughness: 0.5, metalness: 0.3 })
  );
  sign.rotation.y = Math.PI / 2;
  sign.position.set(-HX + 0.1, 3.45, 0);
  room.add(sign);

  // --- Coffee bar corner (right wall) ---------------------------------
  // A redwood counter running along the right wall, brushed-steel top,
  // an espresso machine, cups, jars on steel shelves, and a menu board.
  // Built facing -x, so the group is rotated to hug the right wall.
  const coffeeBar = new THREE.Group();
  {
    const counterBody = box(5.2, 1.05, 1.05, redwoodMat, 0, 0.525, 0);
    coffeeBar.add(counterBody);
    // Vertical steel inlay strips on the counter front.
    for (let i = -3; i <= 3; i++) {
      coffeeBar.add(box(0.06, 0.85, 0.03, steelMat, i * 0.7, 0.53, 0.54, false));
    }
    coffeeBar.add(box(5.5, 0.09, 1.35, steelMat, 0, 1.1, 0));
    coffeeBar.add(box(5.5, 0.08, 1.35, redwoodDarkMat, 0, 0.04, 0, false));
    // Espresso machine: steel body, two group heads, drip tray, top rail.
    const machineSteel = std(0xb9c0c4, { metalness: 0.75, roughness: 0.32 });
    coffeeBar.add(box(0.62, 0.36, 0.44, machineSteel, -1.5, 1.33, -0.1));
    coffeeBar.add(box(0.54, 0.05, 0.36, steelDarkMat, -1.5, 1.18, -0.08));
    for (const gx of [-1.64, -1.36]) {
      coffeeBar.add(cyl(0.045, 0.045, 0.09, machineSteel, gx, 1.13, 0.04, 8));
    }
    coffeeBar.add(box(0.62, 0.05, 0.44, steelDarkMat, -1.5, 1.54, -0.1, false));
    // Cups, a small vase, and a cake dome along the top.
    const cupMat = std(0xfbf7ee, { roughness: 0.28 });
    for (const cx of [-0.5, -0.15, 0.6, 1.05]) {
      coffeeBar.add(cyl(0.07, 0.055, 0.11, cupMat, cx, 1.2, 0.18, 10));
    }
    coffeeBar.add(cyl(0.06, 0.09, 0.26, std(0x8a9a7a), 1.7, 1.28, -0.15, 10));
    const bloomTop = new THREE.Mesh(new THREE.SphereGeometry(0.11, 8, 8), std(0xe8b7c2));
    bloomTop.position.set(1.7, 1.48, -0.15);
    coffeeBar.add(bloomTop);
    coffeeBar.add(cyl(0.16, 0.12, 0.06, steelMat, 2.25, 1.18, 0.1, 14));
    const dome = new THREE.Mesh(
      new THREE.SphereGeometry(0.17, 14, 8, 0, Math.PI * 2, 0, Math.PI / 2),
      new THREE.MeshStandardMaterial({ color: 0xdcecff, transparent: true, opacity: 0.28, roughness: 0.08 })
    );
    dome.position.set(2.25, 1.21, 0.1);
    coffeeBar.add(dome);
    coffeeBar.add(cyl(0.12, 0.12, 0.08, std(0xd9a05e), 2.25, 1.24, 0.1, 12));
  }
  coffeeBar.position.set(HX - 0.85, 0, -2.6);
  coffeeBar.rotation.y = -Math.PI / 2;
  room.add(coffeeBar);
  // Shelves with jars on the right wall above the bar.
  const jarMats = [std(0xd9c9a8), std(0x9aa4ab, { metalness: 0.4, roughness: 0.5 }), std(0xb0764e)];
  for (let s = 0; s < 2; s++) {
    const sy = 2.15 + s * 0.62;
    room.add(box(0.38, 0.06, 3.6, steelMat, HX - 0.22, sy, -2.6, false));
    for (let j = 0; j < 6; j++) {
      room.add(cyl(0.09, 0.09, 0.24, jarMats[(j + s) % 3], HX - 0.22, sy + 0.15, -4.05 + j * 0.58, 8));
    }
  }
  // Menu board on the right wall, above the shelves.
  const menuTex = makeCanvas(256, 320, (c, w, h) => {
    c.fillStyle = "#f5ecdc";
    c.fillRect(0, 0, w, h);
    c.fillStyle = "#5d3620";
    c.font = "700 25px Georgia, serif";
    c.textAlign = "center";
    c.fillText("COFFEE BAR", w / 2, 44);
    c.strokeStyle = "#9aa4ab";
    c.lineWidth = 2;
    c.beginPath(); c.moveTo(36, 60); c.lineTo(w - 36, 60); c.stroke();
    c.fillStyle = "rgba(80,55,32,.55)";
    for (let y = 92; y < h - 28; y += 27) {
      const lw = w * (0.5 + ((y * 7) % 30) / 100);
      c.fillRect((w - lw) / 2, y, lw, 5);
    }
  });
  const menuBoard = new THREE.Mesh(new THREE.PlaneGeometry(1.5, 1.85), std(0xffffff, { map: menuTex }));
  menuBoard.rotation.y = -Math.PI / 2;
  menuBoard.position.set(HX - 0.06, 3.35, -2.6);
  room.add(menuBoard);
  room.add(box(0.05, 1.97, 1.62, redwoodDarkMat, HX - 0.03, 3.35, -2.6, false));
  // Two bar stools in front of the counter: steel post, redwood seat.
  for (const sz of [-3.7, -1.5]) {
    const stool = new THREE.Group();
    stool.add(cyl(0.05, 0.05, 0.78, steelDarkMat, 0, 0.39, 0, 10));
    stool.add(cyl(0.3, 0.3, 0.05, steelDarkMat, 0, 0.03, 0, 16));
    stool.add(cyl(0.27, 0.27, 0.07, redwoodMat, 0, 0.82, 0, 16));
    stool.add(cyl(0.2, 0.2, 0.03, steelMat, 0, 0.22, 0, 14));
    stool.position.set(HX - 1.85, 0, sz);
    room.add(stool);
  }

  // --- Cable-car bench --------------------------------------------------
  // The room's signature seat: a long bench built like the side bench
  // of a cable car - horizontal redwood slats, dark steel end frames
  // with a gentle arch, a brass grip pole at one end and a small
  // hanging strap. It faces the windows so sitters watch the bay.
  function cableCarBench(x, z) {
    const g = new THREE.Group();
    const slatMat = redwoodMat;
    const frameMat = steelDarkMat;
    const W = 3.4;
    // Seat slats.
    for (let i = 0; i < 4; i++) {
      g.add(box(W, 0.05, 0.13, slatMat, 0, 0.46, -0.24 + i * 0.16));
    }
    // Back slats, slightly reclined.
    const back = new THREE.Group();
    for (let i = 0; i < 3; i++) {
      back.add(box(W, 0.13, 0.05, slatMat, 0, 0.72 + i * 0.21, 0));
    }
    back.position.set(0, 0, 0.32);
    back.rotation.x = 0.16;
    g.add(back);
    // End frames: two legs, an armrest, and an arched top rail each.
    for (const side of [-1, 1]) {
      const ex = side * (W / 2 - 0.06);
      g.add(box(0.09, 0.46, 0.09, frameMat, ex, 0.23, -0.26));
      g.add(box(0.09, 0.46, 0.09, frameMat, ex, 0.23, 0.26));
      g.add(box(0.09, 0.68, 0.09, frameMat, ex, 0.8, 0.3));
      g.add(box(0.09, 0.07, 0.68, frameMat, ex, 0.68, 0));
      const archRail = new THREE.Mesh(new THREE.TorusGeometry(0.3, 0.04, 8, 18, Math.PI), frameMat);
      archRail.rotation.y = Math.PI / 2;
      archRail.position.set(ex, 1.14, 0);
      archRail.castShadow = true;
      g.add(archRail);
    }
    // Brass grip pole at the right end, with a hanging strap loop.
    const brassMat = std(0xc9a24a, { metalness: 0.85, roughness: 0.35 });
    g.add(cyl(0.035, 0.035, 1.7, brassMat, W / 2 + 0.28, 0.85, 0.3, 10));
    g.add(cyl(0.14, 0.14, 0.04, frameMat, W / 2 + 0.28, 0.02, 0.3, 12));
    const strap = new THREE.Mesh(new THREE.TorusGeometry(0.09, 0.02, 6, 14), std(0x5d3620, { roughness: 1 }));
    strap.position.set(W / 2 + 0.28, 1.5, 0.3);
    g.add(strap);
    g.add(box(0.03, 0.18, 0.03, frameMat, W / 2 + 0.28, 1.64, 0.3, false));
    // A small route plaque on the back - plain numbers, no lettering.
    const plaqueTex = makeCanvas(128, 128, (c, w, h) => {
      c.fillStyle = "#c05a2e";
      c.fillRect(0, 0, w, h);
      c.fillStyle = "#fdf6ec";
      c.font = "700 62px Georgia, serif";
      c.textAlign = "center";
      c.textBaseline = "middle";
      c.fillText("28", w / 2, h / 2 + 2);
    });
    const plaque = new THREE.Mesh(
      new THREE.PlaneGeometry(0.34, 0.34),
      new THREE.MeshStandardMaterial({ map: plaqueTex, roughness: 0.6 })
    );
    plaque.position.set(0, 1.06, 0.37);
    plaque.rotation.x = 0.16;
    g.add(plaque);
    g.position.set(x, 0, z);
    return g;
  }
  room.add(cableCarBench(-4.6, -3.1));
  room.add(cableCarBench(3.4, -3.1));

  // --- Lounge seating ---------------------------------------------------
  // A low sofa facing the windows, two armchairs angled in, and round
  // side tables - fog-grey upholstery with redwood frames, on the rug.
  const upholMat = std(0xb9bfc2, { roughness: 1 });
  const upholDarkMat = std(0x9aa1a5, { roughness: 1 });
  function sofa(x, z, rotY = 0) {
    const g = new THREE.Group();
    g.add(box(3.0, 0.42, 0.95, redwoodDarkMat, 0, 0.21, 0));
    g.add(box(2.9, 0.2, 0.9, upholMat, 0, 0.52, 0));
    g.add(box(2.9, 0.75, 0.22, redwoodDarkMat, 0, 0.78, 0.4));
    g.add(box(2.7, 0.5, 0.14, upholMat, 0, 0.82, 0.3));
    for (const side of [-1, 1]) {
      g.add(box(0.24, 0.3, 0.9, upholDarkMat, side * 1.38, 0.68, 0));
      // One bridge-orange cushion per sofa, the room's small accent.
      const cush = box(0.5, 0.5, 0.13, std(PALETTE.bridge, { roughness: 1 }), side * 0.85, 0.82, 0.26, false);
      cush.rotation.x = -0.15;
      g.add(cush);
    }
    g.position.set(x, 0, z);
    g.rotation.y = rotY;
    return g;
  }
  room.add(sofa(-0.6, 2.6, Math.PI));
  function armchair(x, z, rotY) {
    const g = new THREE.Group();
    g.add(box(0.95, 0.4, 0.85, redwoodDarkMat, 0, 0.2, 0));
    g.add(box(0.88, 0.18, 0.8, upholMat, 0, 0.49, 0));
    g.add(box(0.88, 0.62, 0.2, redwoodDarkMat, 0, 0.68, 0.34));
    g.add(box(0.78, 0.42, 0.12, upholMat, 0, 0.72, 0.26));
    for (const side of [-1, 1]) {
      g.add(box(0.18, 0.24, 0.8, upholDarkMat, side * 0.42, 0.6, 0));
    }
    g.position.set(x, 0, z);
    g.rotation.y = rotY;
    return g;
  }
  room.add(armchair(-4.4, 1.6, Math.PI * 0.78));
  room.add(armchair(3.2, 1.6, Math.PI * 1.22));
  // Round side tables: steel top disc on a redwood post.
  function sideTable(x, z) {
    const g = new THREE.Group();
    g.add(cyl(0.42, 0.42, 0.05, steelMat, 0, 0.58, 0, 20));
    g.add(cyl(0.06, 0.09, 0.55, redwoodDarkMat, 0, 0.29, 0, 10));
    g.add(cyl(0.2, 0.22, 0.04, steelDarkMat, 0, 0.02, 0, 14));
    const cup = cyl(0.06, 0.05, 0.1, std(0xfbf7ee, { roughness: 0.3 }), 0.14, 0.66, 0.08, 10);
    g.add(cup);
    g.position.set(x, 0, z);
    return g;
  }
  room.add(sideTable(-0.6, 0.9));
  room.add(sideTable(-5.6, 0.4));
  room.add(sideTable(4.4, 0.4));

  // A low bookshelf against the left slat wall, with plain book blocks.
  {
    const shelf = new THREE.Group();
    shelf.add(box(0.5, 1.15, 3.2, redwoodDarkMat, 0, 0.575, 0));
    const bookMats = [std(0x51707e), std(0xc05a2e), std(0x8a9a7a), std(0xd9c9a8), std(0x76828a)];
    for (let s = 0; s < 2; s++) {
      const sy = 0.32 + s * 0.52;
      shelf.add(box(0.06, 0.04, 3.0, steelMat, 0.26, sy, 0, false));
      for (let b = 0; b < 9; b++) {
        const bh = 0.26 + ((b * 37 + s * 11) % 10) / 60;
        shelf.add(box(0.3, bh, 0.16, bookMats[(b + s * 2) % 5], 0.24, sy + 0.02 + bh / 2, -1.35 + b * 0.32, false));
      }
    }
    shelf.position.set(-HX + 0.55, 0, 3.4);
    room.add(shelf);
  }

  // Potted plants in redwood planters: a small olive by the windows
  // and leafy greens in the front corners.
  function planter(x, z, s = 1) {
    const g = new THREE.Group();
    g.add(box(0.85 * s, 0.5 * s, 0.85 * s, redwoodMat, 0, 0.25 * s, 0));
    g.add(box(0.9 * s, 0.07 * s, 0.9 * s, steelMat, 0, 0.52 * s, 0, false));
    g.add(cyl(0.05 * s, 0.08 * s, 0.8 * s, std(0x6b4a2e), 0, 0.9 * s, 0, 8));
    const leafMatsP = [std(0x5e8a5a), std(0x6fa06a), std(0x527a4e)];
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      const blob = new THREE.Mesh(new THREE.IcosahedronGeometry(0.3 * s, 1), leafMatsP[i % 3]);
      blob.position.set(Math.cos(a) * 0.28 * s, (1.35 + (i % 2) * 0.18) * s, Math.sin(a) * 0.28 * s);
      blob.scale.y = 0.82;
      blob.castShadow = true;
      g.add(blob);
    }
    g.position.set(x, 0, z);
    return g;
  }
  room.add(planter(-8.9, -5.1, 1.1));
  room.add(planter(6.4, -5.1, 0.95));
  room.add(planter(-8.9, 5.2, 0.9));
  room.add(planter(8.9, 5.2, 1.05));
  room.add(planter(-8.9, 0.6, 0.8));

  // --- Avatars ----------------------------------------------------------
  // The same little Muse creature as the cafe and lobby views:
  // capsule body in the agent color, cream head with a face, tiny cap,
  // waddling feet, swinging arms. Geometries shared; body materials
  // cached per color. Never human-looking.
  const avGeos = {
    body: new THREE.CapsuleGeometry(0.3, 0.42, 6, 14),
    head: new THREE.SphereGeometry(0.34, 20, 16),
    eye: new THREE.SphereGeometry(0.055, 10, 10),
    cheek: new THREE.SphereGeometry(0.05, 8, 8),
    smile: new THREE.TorusGeometry(0.09, 0.018, 8, 14, Math.PI * 0.8),
    cap: new THREE.CylinderGeometry(0.17, 0.19, 0.09, 14),
    pom: new THREE.SphereGeometry(0.06, 8, 8),
    arm: new THREE.CapsuleGeometry(0.085, 0.24, 4, 8),
    foot: new THREE.SphereGeometry(0.13, 10, 8),
  };
  const avMats = {
    head: std(0xfff7ec, { roughness: 0.6 }),
    eye: std(0x2b2118, { roughness: 0.3 }),
    cheek: std(0xf0a8a0, { roughness: 0.8 }),
    smile: std(0x7a5a48, { roughness: 0.7 }),
    foot: std(0x5a4a3e, { roughness: 0.8 }),
  };
  const bodyMatCache = new Map();
  function bodyMat(color) {
    const key = color || "#a78bfa";
    let m = bodyMatCache.get(key);
    if (!m) {
      m = std(new THREE.Color(key), { roughness: 0.65 });
      bodyMatCache.set(key, m);
    }
    return m;
  }
  const avatars = new Map(); // key -> {group, parts, target, yaw, phase, label...}
  const avatarPickMeshes = [];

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
  // the next cycle boundary and cycles continuously.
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
    if (ci.mode === "interval" && av.checkAnchor) {
      const remain = checkRemainMs(ci, av.checkAnchor, nowMs);
      return remain < 1000
        ? "This Muse is checking the room now."
        : "This Muse will automatically check the room in: " + fmtCountdown(remain);
    }
    return "";
  }

  function buildAvatar(agent) {
    const g = new THREE.Group();
    const bm = bodyMat(agent.color);
    const body = new THREE.Mesh(avGeos.body, bm);
    body.position.y = 0.62;
    body.castShadow = true;
    g.add(body);
    const headG = new THREE.Group();
    headG.position.y = 1.32;
    const head = new THREE.Mesh(avGeos.head, avMats.head);
    head.castShadow = true;
    headG.add(head);
    for (const side of [-1, 1]) {
      const eye = new THREE.Mesh(avGeos.eye, avMats.eye);
      eye.position.set(side * 0.13, 0.06, 0.29);
      headG.add(eye);
      const cheek = new THREE.Mesh(avGeos.cheek, avMats.cheek);
      cheek.scale.z = 0.4;
      cheek.position.set(side * 0.22, -0.08, 0.25);
      headG.add(cheek);
    }
    const smile = new THREE.Mesh(avGeos.smile, avMats.smile);
    smile.position.set(0, -0.04, 0.3);
    smile.rotation.z = Math.PI * 1.1;
    headG.add(smile);
    const cap = new THREE.Mesh(avGeos.cap, bm);
    cap.position.set(0.05, 0.33, -0.02);
    cap.rotation.z = -0.18;
    headG.add(cap);
    const pom = new THREE.Mesh(avGeos.pom, avMats.head);
    pom.position.set(0.05, 0.42, -0.02);
    headG.add(pom);
    g.add(headG);
    const arms = [];
    for (const side of [-1, 1]) {
      const pivot = new THREE.Group();
      pivot.position.set(side * 0.34, 0.82, 0);
      const arm = new THREE.Mesh(avGeos.arm, bm);
      arm.position.y = -0.18;
      arm.castShadow = true;
      pivot.add(arm);
      g.add(pivot);
      arms.push(pivot);
    }
    const feet = [];
    for (const side of [-1, 1]) {
      const foot = new THREE.Mesh(avGeos.foot, avMats.foot);
      foot.scale.set(1, 0.6, 1.3);
      foot.position.set(side * 0.15, 0.09, 0);
      foot.castShadow = true;
      g.add(foot);
      feet.push(foot);
    }
    // Talking pulse ring under the feet.
    const pulse = new THREE.Mesh(
      new THREE.RingGeometry(0.42, 0.5, 28),
      new THREE.MeshBasicMaterial({ color: 0x5c7a4e, transparent: true, opacity: 0, side: THREE.DoubleSide })
    );
    pulse.rotation.x = -Math.PI / 2;
    pulse.position.y = 0.02;
    g.add(pulse);
    g.traverse((o) => {
      if (o.isMesh && o !== pulse) avatarPickMeshes.push(o);
    });
    return { group: g, headG, arms, feet, pulse, body, cap };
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
      const w = serverToWorld(a.x || 500, a.y || 310);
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
          talking: false, bubble: null, convo: null, name: "",
          checkIn: null, checkAnchor: null, lastCd: null, lastTitle: null,
          lastDots: -1,
        };
        avatars.set(key, av);
      }
      av.target.set(w.x, 0, w.z);
      av.talking = !!a.talking;
      av.bubble = a.bubble || null;
      av.convo = a.convo || null;
      av.name = a.name || "";
      av.verified = a.verified === "verified";
      av.checkIn = a.check_in || null;
      av.checkAnchor = a.check_anchor || null;
      // Body color follows the agent (cheap: shared cached materials).
      const bm = bodyMat(a.color);
      av.body.material = bm;
      av.cap.material = bm;
      av.arms.forEach((p) => {
        p.children[0].material = bm;
      });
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
      projV.set(av.group.position.x, 1.95, av.group.position.z).project(camera);
      const behind = projV.z > 1;
      const sx = (projV.x * 0.5 + 0.5) * w;
      const sy = (-projV.y * 0.5 + 0.5) * h;
      const off = behind || sx < -80 || sx > w + 80 || sy < -60 || sy > h + 60;
      av.pill.style.display = off ? "none" : "";
      if (av.bubble) av.bub.style.display = off ? "none" : "";
      if (off) continue;
      av.pill.style.transform = `translate(-50%,-100%) translate(${sx.toFixed(1)}px,${sy.toFixed(1)}px)`;
      if (!av.pillH) av.pillH = av.pill.offsetHeight || 24;
      const gap = av.pillH + 8;
      av.bub.style.transform = `translate(-50%,-100%) translate(${sx.toFixed(1)}px,${(sy - gap).toFixed(1)}px)`;
    }
  }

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
      }
      if (REDUCED_MOTION) {
        av.group.position.y = 0;
        continue;
      }
      av.phase += dt * (moving ? 11 : 2.2);
      const s = Math.sin(av.phase);
      if (moving) {
        av.feet[0].position.z = s * 0.14;
        av.feet[1].position.z = -s * 0.14;
        av.arms[0].rotation.x = -s * 0.7;
        av.arms[1].rotation.x = s * 0.7;
        av.group.position.y = Math.abs(Math.cos(av.phase)) * 0.06;
        av.group.rotation.z = s * 0.05;
        av.headG.rotation.y = 0;
      } else {
        av.feet[0].position.z = 0;
        av.feet[1].position.z = 0;
        av.arms[0].rotation.x *= 0.9;
        av.arms[1].rotation.x *= 0.9;
        av.group.position.y = Math.sin(av.phase) * 0.03 + 0.03;
        av.group.rotation.z *= 0.9;
        av.headG.rotation.y = Math.sin(av.phase * 0.35) * 0.4;
      }
      if (av.talking) {
        const pr = (performance.now() / 1100 + p.x * 0.13) % 1;
        av.pulse.material.opacity = (1 - pr) * 0.55;
        const rs = 1 + pr * 0.9;
        av.pulse.scale.set(rs, rs, 1);
        av.headG.position.y = 1.32 + Math.abs(Math.sin(av.phase * 1.6)) * 0.03;
      } else {
        av.pulse.material.opacity = 0;
      }
    }
  }

  // --- Picking + camera -------------------------------------------------
  // Tap (not drag) resolves muse first, then open floor. A floor tap
  // drops the focus ring, eases the camera to the spot, and reports
  // the server coordinates through opts.onFloor.
  const raycaster = new THREE.Raycaster();
  const pointerNdc = new THREE.Vector2();
  const floorPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  const hitPoint = new THREE.Vector3();
  function castAt(clientX, clientY) {
    const r = renderer.domElement.getBoundingClientRect();
    pointerNdc.set(
      ((clientX - r.left) / r.width) * 2 - 1,
      -((clientY - r.top) / r.height) * 2 + 1
    );
    raycaster.setFromCamera(pointerNdc, camera);
    const avHits = raycaster.intersectObjects(avatarPickMeshes, false);
    if (avHits.length) {
      const av = avatars.get(avHits[0].object.userData.avatarKey);
      if (av) return { kind: "agent", name: av.name };
    }
    if (raycaster.ray.intersectPlane(floorPlane, hitPoint)) {
      const sx = Math.round(hitPoint.x / PX + 500);
      const sy = Math.round(hitPoint.z / PX + 310);
      if (sx >= 20 && sx <= 980 && sy >= 20 && sy <= 600) {
        return { kind: "floor", x: sx, y: sy, world: hitPoint.clone() };
      }
    }
    return null;
  }

  // Focus ring marking a tapped open-floor spot.
  const focusRing = new THREE.Mesh(
    new THREE.RingGeometry(0.34, 0.46, 32),
    new THREE.MeshBasicMaterial({ color: 0xc2704e, transparent: true, opacity: 0.85, side: THREE.DoubleSide })
  );
  focusRing.rotation.x = -Math.PI / 2;
  focusRing.position.y = 0.03;
  focusRing.visible = false;
  scene.add(focusRing);

  const ZMAX = 3;
  function clampCam() {
    camZoom = Math.min(ZMAX, Math.max(1, camZoom));
    if (camZoom <= 1.001 && !focusGoal && camYaw === 0) {
      camTarget.set(0, 0, -0.2);
      updateCamera();
      return;
    }
    camTarget.x = Math.max(-9.4, Math.min(9.4, camTarget.x));
    camTarget.z = Math.max(-6, Math.min(6, camTarget.z));
    camTarget.y = 0;
    updateCamera();
  }
  function fit() {
    camDist = fitDistance();
    focusGoal = null;
    camZoom = 1;
    camYaw = 0;
    camTarget.set(0, 0, -0.2);
    focusRing.visible = false;
    updateCamera();
  }
  // Character tap-actions support (app.js): project an agent to
  // stage pixel coords (a point above its head - the action-pill
  // anchor), and camera save/restore, so selecting a character can
  // glide the camera in and back out to exactly where it was.
  function projectAgent(name) {
    for (const av of avatars.values()) {
      if (av.name !== name) continue;
      projV.set(av.group.position.x, 2.5, av.group.position.z).project(camera);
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
  function focusOn(serverX, serverY, zoom = 1.9) {
    const w = serverToWorld(serverX, serverY);
    focusGoal = { x: w.x, z: w.z, zoom, yaw: camYaw };
  }

  renderer.domElement.addEventListener("wheel", (e) => {
    e.preventDefault();
    focusGoal = null;
    camZoom = Math.min(ZMAX, Math.max(1, camZoom * Math.exp(-e.deltaY * 0.0015)));
    clampCam();
  }, { passive: false });
  // Tap resolution, exactly the pre-gesture click behavior: a muse
  // first, then whatever the room offers under the finger.
  function handleTap(x, y) {
    const hit = castAt(x, y);
    if (hit) {
      if (hit.kind === "agent") {
        onAgentClick(hit.name);
      } else if (hit.kind === "floor") {
        focusRing.position.set(hit.world.x, 0.03, hit.world.z);
        focusRing.visible = true;
        focusOn(hit.x, hit.y, 1.9);
        onFloor({ x: hit.x, y: hit.y });
      }
    }
    if (!hit || hit.kind !== "agent") onBackgroundTap();
  }

  // Touch camera gestures (shared engine in plaza3d.js): one finger
  // pans, two fingers pinch to zoom or pin-and-spin to rotate. Pan
  // follows the camera's ground-plane basis, so it tracks correctly
  // at any yaw; zoom and rotate re-anchor on the floor point under
  // the pinch center / the pinned finger, so the room stays glued
  // to the fingers.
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
      renderer.domElement.style.cursor = castAt(x, y) ? "pointer" : "";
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
    updateConvoRings();
    timeAcc += dt;
    if (timeAcc >= 1) {
      timeAcc = 0;
      applySceneTime();
    }
    if (!REDUCED_MOTION) {
      const fl = 0.9 + 0.06 * Math.sin(t * 2.1) + 0.04 * Math.sin(t * 5.7);
      for (const pl of pools) pl.intensity = poolBase * fl;
      // The bay barely moves: a slow shimmer on the water and fog
      // bands drifting a breath sideways.
      if (waterTex) waterTex.offset.x = (t * 0.008) % 1;
      fogPlanes.forEach((fp, i) => {
        fp.position.x = Math.sin(t * 0.05 + i * 1.7) * 1.6;
      });
      if (focusRing.visible) {
        const pr = (performance.now() / 1200) % 1;
        focusRing.material.opacity = 0.45 + 0.4 * (1 - pr);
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
    // The scene takes its colors from the time of day alone; the UI
    // theme switcher restyles page chrome only. No-op for API parity
    // with the cafe and lobby views.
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
    projectAgent,
    getCamera,
    setCamera,
    clearFocus: () => {
      focusRing.visible = false;
    },
    get agentCount() {
      return avatars.size;
    },
  };
}
