// tokyo3d.js - isometric 3D Tokyo lounge view (room "tokyo").
// A lounge inside the hotel: tatami-toned floor, shoji-screen
// dividers, low tea tables, a long ramen-counter bar, paper lantern
// pendants, a sakura tree, a manga reading corner, and a koi pond,
// all in front of wide windows looking onto a stylized neon skyline
// at dusk. Fixed dollhouse camera, procedural furniture, little Muse
// avatar characters - the same construction as plaza3d.js (the Cafe)
// and lobby3d.js (the Lobby), which this module mirrors on purpose.
// Server world (1000x620, y-down) maps to floor units at this room's
// own scale: 1 unit = 25px (PX below, with tokyoToWorld inside
// createTokyoView) - the same 4x-floor treatment as the Cafe, so the
// shared serverToWorld mapping stays in force for the other rooms.
// Furniture footprints are mirrored in TOKYO_RECTS / TOKYO_CIRCLES in
// server/lobby.js (world size x 25) - keep them in sync.
import * as THREE from "./three.module.min.js";
import { plazaTimeOfDay } from "./plaza3d.js";
import { attachGestures, GESTURE_YAW_MAX, wrapAngleDelta } from "./plaza3d.js";
import { buildMuseAvatar, animateMuseRig, applyMuseColor, MUSE_PILL_Y, MUSE_ANCHOR_Y } from "./plaza3d.js";

const PX = 1 / 25; // server px -> world units (Tokyo's own scale)
const ROOM_W = 1000 * PX; // 40
const ROOM_H = 620 * PX; // 24.8
const HX = ROOM_W / 2; // 20
const HZ = ROOM_H / 2; // 12.4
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

// Tokyo lounge palette: indigo, warm paper white, dark stained wood,
// cherry pink, and neon cyan / magenta used sparingly (window signs,
// one counter strip, one wall ring). Material colors never change:
// light and dark come from the time of day (plazaTimeOfDay), and the
// neon and lantern emissives burn harder after dark.
const PALETTE = {
  bg: 0xe9dcc4,
  floor: 0xd9c69a, wall: 0xf6efe0, trim: 0x3d2c1e,
  indigo: 0x2b3566, indigoDeep: 0x1f2749,
  cherry: 0xe8a0b4, cherryDeep: 0xdf7f9f,
  rug: 0x2b3566, curb: 0x4a3a28,
};

const COMMONS_TZ = "America/Los_Angeles";
const COMMONS_FMT = new Intl.DateTimeFormat("en-US", {
  timeZone: COMMONS_TZ, hourCycle: "h23",
  hour: "2-digit", minute: "2-digit", second: "2-digit",
});

export function createTokyoView(container, opts = {}) {
  const onAgentClick = opts.onAgentClick || (() => {});
  const onBackgroundTap = opts.onBackgroundTap || (() => {});
  const onFloor = opts.onFloor || (() => {});
  const walkTap = opts.walkTap || (() => false);
  // Seat system: the app answers a free seat's tap (true = it sent
  // the sit action for the viewer's muse).
  const onSeatTap = opts.onSeatTap || (() => false);
  const selfName = opts.selfName || (() => null);
  // Server (x, y-down) -> Tokyo world (x, z) at this room's own
  // render scale (PX): the room is 4x the floor area of the shared
  // 50px/unit mapping, which stays in force for every other room view.
  function tokyoToWorld(x, y) {
    return { x: (x - 500) * PX, z: (y - 310) * PX };
  }
  // opts.theme is accepted for compatibility but deliberately unused:
  // the scene's colors come from the time of day alone, like the
  // Cafe and the Lobby.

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

  // Perspective dollhouse camera, same as the Cafe and Lobby views:
  // a mild lens from the front, raised and nudged right of center,
  // so the side walls read in perspective.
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
    // Fit the enlarged room: ~43.5 wide including walls, ~27 of
    // screen height (the deeper floor's projected span plus the back
    // wall's height) - the Cafe's framing numbers.
    return Math.max(43.5 / 2 / tanH, 27 / 2 / tanV) * 1.03;
  }

  // Lights: hemisphere + ambient fill, the sun/moon directional from
  // plazaTimeOfDay, warm point pools under the paper lanterns, and
  // one faint magenta pool by the ramen counter that only really
  // reads at night.
  const hemi = new THREE.HemisphereLight(0xfff4e0, 0xb08d5f, 0.85);
  scene.add(hemi);
  const amb = new THREE.AmbientLight(0xfff2e0, 0.35);
  scene.add(amb);
  const sun = new THREE.DirectionalLight(0xffe7c4, 1.6);
  sun.position.set(-12, 16, 9);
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
  const lanternLights = [];
  for (const [lx, lz] of [[-16, -9.6], [-9, 1], [1.8, -2.2], [8.8, -1.2],
    [17.6, -0.4], [-14.4, 10.1], [15.6, -9.4], [0, 10.6]]) {
    const pl = new THREE.PointLight(0xffc98a, 12, 14, 1.8);
    pl.position.set(lx, 2.9, lz);
    scene.add(pl);
    lanternLights.push(pl);
  }
  const neonLight = new THREE.PointLight(0xff5fa8, 0, 9, 1.8);
  neonLight.position.set(18.2, 1.6, -0.4);
  scene.add(neonLight);

  // Gentle bloom, same vendored passes as the Cafe and Lobby views;
  // any failure leaves plain rendering in place.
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
  // Sky and glow follow Commons time (Pacific) through the pure
  // plazaTimeOfDay() function. Day: the room is paper-bright and the
  // skyline sits at a quiet dusk. Night: the room dims, the lanterns
  // and shoji paper warm up, and the neon comes on.
  let poolBase = 12; // lantern pool intensity from the current sky state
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
      for (const pl of lanternLights) pl.intensity = poolBase;
    }
    const night = 1 - st.dayFactor;
    // Materials built further down; they exist by the time this is
    // first called (end of construction), as in plaza3d.js.
    skylineMat.emissiveIntensity = 0.45 + 0.85 * night;
    lanternMat.emissiveIntensity = 0.75 + 0.85 * night;
    shojiMat.emissiveIntensity = 0.08 + 0.3 * night;
    neonCyanMat.emissiveIntensity = 0.35 + 2.1 * night;
    neonMagentaMat.emissiveIntensity = 0.35 + 2.1 * night;
    neonLight.intensity = 5 * night;
  }

  const room = new THREE.Group();
  scene.add(room);

  // Floor: tatami-style mats from a procedural canvas texture - straw
  // tone per mat, fine weave lines, dark indigo cloth borders.
  const floorTex = makeCanvas(1024, 640, (c, w, h) => {
    c.fillStyle = "#2b3566";
    c.fillRect(0, 0, w, h);
    const mw = 256, mh = 320;
    let seed = 13;
    const rnd = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    for (let my = 0; my < h / mh; my++) {
      for (let mx = 0; mx < w / mw; mx++) {
        const v = rnd() * 12 - 6;
        c.fillStyle = `rgb(${219 + v},${200 + v},${156 + v})`;
        c.fillRect(mx * mw + 7, my * mh + 7, mw - 14, mh - 14);
        // Weave: fine horizontal lines plus speckle.
        c.strokeStyle = "rgba(150,128,84,.18)";
        c.lineWidth = 1;
        for (let y = my * mh + 12; y < (my + 1) * mh - 10; y += 5) {
          c.beginPath(); c.moveTo(mx * mw + 9, y); c.lineTo((mx + 1) * mw - 9, y); c.stroke();
        }
        for (let s = 0; s < 200; s++) {
          c.fillStyle = rnd() > 0.5 ? "rgba(140,118,74,.12)" : "rgba(255,248,225,.12)";
          c.fillRect(mx * mw + rnd() * mw, my * mh + rnd() * mh, 1.6, 1.6);
        }
      }
    }
  });
  floorTex.wrapS = floorTex.wrapT = THREE.RepeatWrapping;
  floorTex.repeat.set(4, 2);
  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(ROOM_W, ROOM_H),
    std(PALETTE.floor, { map: floorTex, roughness: 0.95 })
  );
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;
  room.add(floor);
  // Ground skirt under the dollhouse cutout.
  const skirt = box(ROOM_W + 3, 0.8, ROOM_H + 3, std(0x4a3a28), 0, -0.42, 0, false);
  skirt.receiveShadow = true;
  room.add(skirt);

  // Indigo rug with a cherry border under the tea table.
  const rugTex = makeCanvas(512, 384, (c, w, h) => {
    c.fillStyle = "#2b3566";
    c.fillRect(0, 0, w, h);
    c.strokeStyle = "#df7f9f";
    c.lineWidth = 7;
    c.strokeRect(15, 15, w - 30, h - 30);
    c.strokeStyle = "rgba(246,239,224,.45)";
    c.lineWidth = 3;
    c.strokeRect(34, 34, w - 68, h - 68);
    c.strokeStyle = "rgba(246,239,224,.16)";
    c.lineWidth = 2;
    const step = 46;
    for (let x = -h; x < w + h; x += step) {
      c.beginPath(); c.moveTo(x, 0); c.lineTo(x + h, h); c.stroke();
      c.beginPath(); c.moveTo(x + h, 0); c.lineTo(x, h); c.stroke();
    }
    // Small cherry dots in a ring, abstract motif only.
    c.fillStyle = "rgba(232,160,180,.75)";
    for (let i = 0; i < 10; i++) {
      const a = (i / 10) * Math.PI * 2;
      c.beginPath();
      c.arc(w / 2 + Math.cos(a) * 120, h / 2 + Math.sin(a) * 82, 6, 0, 7);
      c.fill();
    }
  });
  const rug = new THREE.Mesh(
    new THREE.PlaneGeometry(5.6, 4.2),
    std(PALETTE.rug, { map: rugTex, roughness: 1 })
  );
  rug.rotation.x = -Math.PI / 2;
  rug.position.set(-5.2, 0.01, 1.2);
  rug.receiveShadow = true;
  room.add(rug);

  // Walls: warm paper-white plaster, dark wood trim. The back wall is
  // built in segments around three wide window openings; the skyline
  // backdrop plane sits just behind it, outside the room.
  const plasterTex = makeCanvas(512, 512, (c, w, h) => {
    c.fillStyle = "#f8f3e6";
    c.fillRect(0, 0, w, h);
    let seed = 37;
    const rnd = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    for (let i = 0; i < 90; i++) {
      const x = rnd() * w, y = rnd() * h, r = 30 + rnd() * 90;
      const grad = c.createRadialGradient(x, y, 0, x, y, r);
      const tone = rnd() > 0.5 ? "216,202,172" : "255,252,244";
      grad.addColorStop(0, `rgba(${tone},.10)`);
      grad.addColorStop(1, `rgba(${tone},0)`);
      c.fillStyle = grad;
      c.beginPath(); c.arc(x, y, r, 0, 7); c.fill();
    }
    for (let s = 0; s < 2400; s++) {
      c.fillStyle = rnd() > 0.5 ? "rgba(170,150,120,.05)" : "rgba(255,255,255,.06)";
      c.fillRect(rnd() * w, rnd() * h, 1.5, 1.5);
    }
  });
  plasterTex.wrapS = plasterTex.wrapT = THREE.RepeatWrapping;
  plasterTex.repeat.set(6, 1);
  const wallMat = std(PALETTE.wall, { map: plasterTex, roughness: 0.95 });
  const trimMat = std(PALETTE.trim, { roughness: 0.75 });
  const indigoMat = std(PALETTE.indigo, { roughness: 0.85 });

  // Stylized skyline at dusk: gradient sky, a pale moon, layered
  // tower silhouettes with lit windows, and a few neon sign strips
  // drawn as plain color bars - no letters, no logos, no fake text.
  function skylineTexture(seedStart) {
    return makeCanvas(1024, 320, (c, w, h) => {
      const grad = c.createLinearGradient(0, 0, 0, h);
      grad.addColorStop(0, "#171d3d");
      grad.addColorStop(0.45, "#33234f");
      grad.addColorStop(0.78, "#8a4460");
      grad.addColorStop(1, "#e2707a");
      c.fillStyle = grad;
      c.fillRect(0, 0, w, h);
      // Pale moon, high right.
      c.fillStyle = "rgba(246,239,224,.92)";
      c.beginPath(); c.arc(w * 0.8, h * 0.2, 17, 0, 7); c.fill();
      c.fillStyle = "rgba(246,239,224,.18)";
      c.beginPath(); c.arc(w * 0.8, h * 0.2, 30, 0, 7); c.fill();
      let seed = seedStart;
      const rnd = () => {
        seed = (seed * 16807) % 2147483647;
        return seed / 2147483647;
      };
      // Stars in the upper sky.
      c.fillStyle = "rgba(255,252,240,.7)";
      for (let s = 0; s < 60; s++) c.fillRect(rnd() * w, rnd() * h * 0.4, 1.6, 1.6);
      // Two silhouette layers: far towers, then near towers.
      for (const layer of [{ base: 0.98, min: 0.42, max: 0.72, col: "#232a52" },
                           { base: 1.0, min: 0.3, max: 0.6, col: "#141a33" }]) {
        let x = -10;
        while (x < w + 10) {
          const bw = 34 + rnd() * 58;
          const bh = h * (layer.min + rnd() * (layer.max - layer.min));
          c.fillStyle = layer.col;
          c.fillRect(x, h * layer.base - bh, bw, bh);
          // Lit windows.
          for (let wy = h * layer.base - bh + 8; wy < h * layer.base - 10; wy += 11) {
            for (let wx = x + 5; wx < x + bw - 6; wx += 10) {
              if (rnd() > 0.55) continue;
              const warm = rnd();
              c.fillStyle = warm > 0.82 ? "rgba(83,230,224,.9)"
                : warm > 0.64 ? "rgba(255,95,168,.85)"
                : "rgba(255,205,130,.9)";
              c.fillRect(wx, wy, 4.5, 6);
            }
          }
          // One neon strip per few towers: a plain glowing bar.
          if (rnd() > 0.62) {
            c.fillStyle = rnd() > 0.5 ? "rgba(83,230,224,.95)" : "rgba(255,95,168,.95)";
            c.fillRect(x + bw * 0.3, h * layer.base - bh + 12, 5, 34 + rnd() * 30);
          }
          x += bw + 4 + rnd() * 14;
        }
      }
    });
  }
  const skylineMat = new THREE.MeshStandardMaterial({
    color: 0x11131f, emissive: 0xffffff, roughness: 1,
    emissiveMap: skylineTexture(53), emissiveIntensity: 0.9,
  });
  const skyline = new THREE.Mesh(new THREE.PlaneGeometry(46, 6.4), skylineMat);
  skyline.position.set(0, 2.6, -HZ - 1.15);
  room.add(skyline);

  // Back wall segments around the windows: sill strip, header strip,
  // and the pillars between openings. Window openings run y 1.0 to
  // 3.6, centered at x -16, -8, 0, 8, 16, each 4.4 wide.
  room.add(box(ROOM_W + 2 * WALL_T, 1.0, WALL_T, wallMat, 0, 0.5, -HZ - WALL_T / 2));
  room.add(box(ROOM_W + 2 * WALL_T, WALL_H - 3.6, WALL_T, wallMat, 0, (WALL_H + 3.6) / 2, -HZ - WALL_T / 2));
  for (const [px, pw] of [[-19.1, 1.8], [-12, 3.6], [-4, 3.6], [4, 3.6], [12, 3.6], [19.1, 1.8]]) {
    room.add(box(pw, 2.6, WALL_T, wallMat, px, 2.3, -HZ - WALL_T / 2));
  }
  // Side walls, front curb, cap trim and baseboards.
  room.add(box(WALL_T, WALL_H, ROOM_H, wallMat, -HX - WALL_T / 2, WALL_H / 2, 0));
  room.add(box(WALL_T, WALL_H, ROOM_H, wallMat, HX + WALL_T / 2, WALL_H / 2, 0));
  room.add(box(ROOM_W + 2 * WALL_T, 0.9, WALL_T, std(PALETTE.curb), 0, 0.45, HZ + WALL_T / 2));
  room.add(box(ROOM_W + 2 * WALL_T, 0.18, WALL_T + 0.15, trimMat, 0, WALL_H + 0.09, -HZ - WALL_T / 2));
  room.add(box(WALL_T + 0.15, 0.18, ROOM_H, trimMat, -HX - WALL_T / 2, WALL_H + 0.09, 0));
  room.add(box(WALL_T + 0.15, 0.18, ROOM_H, trimMat, HX + WALL_T / 2, WALL_H + 0.09, 0));
  room.add(box(ROOM_W + 2 * WALL_T, 0.22, WALL_T + 0.12, trimMat, 0, 1.0, HZ + WALL_T / 2));
  room.add(box(ROOM_W, 0.22, 0.1, trimMat, 0, 0.11, -HZ + 0.05, false));
  room.add(box(0.1, 0.22, ROOM_H, trimMat, -HX + 0.05, 0.11, 0, false));
  room.add(box(0.1, 0.22, ROOM_H, trimMat, HX - 0.05, 0.11, 0, false));

  // Window frames: dark wood mullions in a shoji-like grid over each
  // opening, plus a faint glass sheen.
  const glassMat = new THREE.MeshStandardMaterial({
    color: 0xdcecff, transparent: true, opacity: 0.1, roughness: 0.08,
  });
  for (const wx of [-16, -8, 0, 8, 16]) {
    const g = new THREE.Group();
    g.add(box(4.6, 0.14, 0.14, trimMat, 0, 1.0, 0));
    g.add(box(4.6, 0.14, 0.14, trimMat, 0, 3.6, 0));
    g.add(box(0.14, 2.74, 0.14, trimMat, -2.2, 2.3, 0));
    g.add(box(0.14, 2.74, 0.14, trimMat, 2.2, 2.3, 0));
    for (const mx of [-1.1, 0, 1.1]) g.add(box(0.07, 2.6, 0.08, trimMat, mx, 2.3, 0, false));
    for (const my of [1.87, 2.73]) g.add(box(4.4, 0.07, 0.08, trimMat, 0, my, 0, false));
    // Deep sill guests can almost sit on.
    g.add(box(4.7, 0.09, 0.5, trimMat, 0, 0.97, 0.18));
    const glass = new THREE.Mesh(new THREE.PlaneGeometry(4.4, 2.6), glassMat);
    glass.position.set(0, 2.3, -0.06);
    g.add(glass);
    g.position.set(wx, 0, -HZ + 0.05);
    room.add(g);
  }
  // One thin magenta neon strip along the window header, inside the
  // room: the sparing in-room neon accent, lit by applySceneTime.
  const neonMagentaMat = new THREE.MeshStandardMaterial({
    color: 0xff5fa8, emissive: 0xff5fa8, emissiveIntensity: 0.6, roughness: 0.5,
  });
  const neonCyanMat = new THREE.MeshStandardMaterial({
    color: 0x53e6e0, emissive: 0x53e6e0, emissiveIntensity: 0.6, roughness: 0.5,
  });
  const headerStrip = box(37, 0.05, 0.05, neonMagentaMat, 0, 3.78, -HZ + 0.14, false);
  room.add(headerStrip);

  // --- Shoji screens ---------------------------------------------------
  // Freestanding room dividers: dark wood lattice over warm paper.
  // The paper is faintly emissive so the lantern light seems to come
  // through it after dark (applySceneTime drives the intensity).
  const shojiMat = new THREE.MeshStandardMaterial({
    color: 0xf8efdb, emissive: 0xffd9a0, emissiveIntensity: 0.12, roughness: 0.95,
    side: THREE.DoubleSide,
  });
  function shojiScreen(w, h) {
    const g = new THREE.Group();
    const paper = new THREE.Mesh(new THREE.PlaneGeometry(w, h), shojiMat);
    paper.position.y = h / 2 + 0.06;
    paper.receiveShadow = true;
    g.add(paper);
    g.add(box(w + 0.12, 0.1, 0.09, trimMat, 0, h + 0.1, 0));
    g.add(box(w + 0.12, 0.12, 0.09, trimMat, 0, 0.06, 0));
    g.add(box(0.1, h + 0.12, 0.09, trimMat, -w / 2, h / 2 + 0.06, 0));
    g.add(box(0.1, h + 0.12, 0.09, trimMat, w / 2, h / 2 + 0.06, 0));
    const cols = Math.max(2, Math.round(w / 0.55));
    for (let i = 1; i < cols; i++) {
      g.add(box(0.045, h, 0.05, trimMat, -w / 2 + (i * w) / cols, h / 2 + 0.06, 0.01, false));
    }
    const rows = Math.max(2, Math.round(h / 0.55));
    for (let i = 1; i < rows; i++) {
      g.add(box(w, 0.045, 0.05, trimMat, 0, 0.06 + (i * h) / rows, 0.01, false));
    }
    // Small feet so the screen stands like furniture, not a wall.
    g.add(box(0.34, 0.07, 0.3, trimMat, -w / 2 + 0.2, 0.035, 0, false));
    g.add(box(0.34, 0.07, 0.3, trimMat, w / 2 - 0.2, 0.035, 0, false));
    return g;
  }
  // Five screens divide the enlarged room into its sections: the
  // tea-ceremony nook, the tatami area's back and front edges, the
  // sakura planter's west side, and the manga nook's entry.
  const screenNook = shojiScreen(3.2, 2.5);
  screenNook.position.set(-12.4, 0, -9.7);
  screenNook.rotation.y = Math.PI / 2;
  room.add(screenNook);
  const screenSakura = shojiScreen(3.5, 2.5);
  screenSakura.position.set(-0.9, 0, -3.75);
  screenSakura.rotation.y = Math.PI / 2;
  room.add(screenSakura);
  const screenTatamiBack = shojiScreen(2.6, 2.5);
  screenTatamiBack.position.set(-9.0, 0, -4.0);
  screenTatamiBack.rotation.y = 0.15;
  room.add(screenTatamiBack);
  const screenTatamiFront = shojiScreen(2.6, 2.5);
  screenTatamiFront.position.set(-6.3, 0, 6.9);
  room.add(screenTatamiFront);
  const screenManga = shojiScreen(2.4, 2.5);
  screenManga.position.set(16.6, 0, -8.3);
  room.add(screenManga);

  // --- Low tea table with floor cushions -------------------------------
  const woodTex = makeCanvas(256, 256, (c, w, h) => {
    c.fillStyle = "#6b4a2e";
    c.fillRect(0, 0, w, h);
    let seed = 29;
    const rnd = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    for (let i = 0; i < 30; i++) {
      const y0 = rnd() * h;
      c.strokeStyle = `rgba(30,18,8,${0.1 + rnd() * 0.16})`;
      c.lineWidth = 0.8 + rnd() * 2;
      c.beginPath();
      c.moveTo(0, y0);
      c.bezierCurveTo(w * 0.3, y0 + rnd() * 7 - 3.5, w * 0.7, y0 + rnd() * 7 - 3.5, w, y0 + rnd() * 5 - 2.5);
      c.stroke();
    }
    for (let i = 0; i < 4; i++) {
      const x = rnd() * w, y = rnd() * h;
      c.strokeStyle = "rgba(24,14,6,.3)";
      c.lineWidth = 1.2;
      c.beginPath(); c.arc(x, y, 3 + rnd() * 5, 0, 7); c.stroke();
    }
  });
  woodTex.wrapS = woodTex.wrapT = THREE.RepeatWrapping;
  const darkWoodMat = std(0xffffff, { map: woodTex, roughness: 0.7 });
  const ceramicMat = std(0xf3ead8, { roughness: 0.35 });
  const cushionMats = [indigoMat, std(PALETTE.cherryDeep, { roughness: 1 }), std(0x51608f, { roughness: 1 })];

  function floorCushion(x, z, mat, rotY = 0) {
    const g = new THREE.Group();
    g.add(box(0.78, 0.16, 0.78, mat, 0, 0.08, 0));
    g.add(box(0.6, 0.05, 0.6, mat, 0, 0.18, 0, false));
    g.position.set(x, 0, z);
    g.rotation.y = rotY;
    room.add(g);
    return g;
  }

  {
    const tea = new THREE.Group();
    // Low table: top at knee height, chunky legs, a lower shelf.
    tea.add(box(2.2, 0.09, 1.2, darkWoodMat, 0, 0.36, 0));
    tea.add(box(1.9, 0.05, 0.95, darkWoodMat, 0, 0.12, 0, false));
    for (const [lx, lz] of [[-0.95, -0.45], [0.95, -0.45], [-0.95, 0.45], [0.95, 0.45]]) {
      tea.add(box(0.14, 0.32, 0.14, trimMat, lx, 0.16, lz));
    }
    // Tea set: a squat pot, four small cups, a bamboo tray.
    tea.add(box(0.9, 0.03, 0.55, std(0xa8845c, { roughness: 0.9 }), -0.35, 0.42, 0, false));
    const pot = new THREE.Mesh(new THREE.SphereGeometry(0.16, 14, 10), std(0x37415f, { roughness: 0.4 }));
    pot.scale.y = 0.78;
    pot.position.set(-0.35, 0.53, 0);
    pot.castShadow = true;
    tea.add(pot);
    tea.add(cyl(0.05, 0.05, 0.04, trimMat, -0.35, 0.64, 0, 10));
    const spout = cyl(0.018, 0.032, 0.16, std(0x37415f, { roughness: 0.4 }), -0.16, 0.56, 0, 8);
    spout.rotation.z = -0.9;
    tea.add(spout);
    for (const [cx, cz] of [[-0.62, -0.14], [-0.62, 0.14], [-0.08, -0.14], [-0.08, 0.14]]) {
      tea.add(cyl(0.05, 0.04, 0.07, ceramicMat, cx, 0.47, cz, 10));
    }
    // A small ikebana bowl at the other end: three stems, two blooms.
    tea.add(cyl(0.13, 0.09, 0.07, ceramicMat, 0.72, 0.44, 0.1, 12));
    const stemMat = std(0x4a6a3d, { roughness: 1 });
    for (let i = 0; i < 3; i++) {
      const stem = cyl(0.012, 0.012, 0.34, stemMat, 0.72 + (i - 1) * 0.03, 0.62, 0.1 + (i % 2) * 0.03, 6);
      stem.rotation.z = (i - 1) * 0.28;
      tea.add(stem);
    }
    const bloomMat = std(PALETTE.cherry, { roughness: 0.8 });
    for (const [bx, by] of [[0.6, 0.8], [0.86, 0.76]]) {
      const b = new THREE.Mesh(new THREE.SphereGeometry(0.05, 8, 8), bloomMat);
      b.position.set(bx, by, 0.12);
      tea.add(b);
    }
    tea.position.set(-5.2, 0, 1.2);
    room.add(tea);
    floorCushion(-5.75, 0.32, cushionMats[0], 0.1);
    floorCushion(-4.65, 0.32, cushionMats[1], -0.08);
    floorCushion(-5.75, 2.12, cushionMats[2], 0.05);
    floorCushion(-4.65, 2.12, cushionMats[0], -0.12);
    // Two spare cushions stacked by the tatami mat's south-west.
    floorCushion(-7.6, 3.3, cushionMats[1], 0.4);
    const spare = box(0.78, 0.15, 0.78, cushionMats[2], -7.6, 0.28, 3.3);
    spare.rotation.y = 0.25;
    room.add(spare);
  }

  // --- Ramen-counter bar along the right wall --------------------------
  // Dark wood counter with a stone top, round stools, bowls waiting,
  // an indigo noren curtain behind it, and one thin cyan neon strip
  // under the counter lip - the second sparing neon accent.
  {
    const bar = new THREE.Group();
    bar.add(box(1.05, 1.02, 11.4, darkWoodMat, 0, 0.51, 0));
    bar.add(box(1.35, 0.09, 11.7, std(0x2e2a26, { roughness: 0.3 }), 0, 1.06, 0));
    bar.add(box(1.1, 0.07, 11.45, trimMat, 0, 0.04, 0, false));
    const strip = box(0.04, 0.04, 11.3, neonCyanMat, -0.62, 0.94, 0, false);
    bar.add(strip);
    // Bowls and chopstick rests along the top.
    for (let i = 0; i < 8; i++) {
      const bz = -4.9 + i * 1.4;
      bar.add(cyl(0.17, 0.09, 0.11, ceramicMat, -0.18, 1.16, bz, 14));
      const soup = new THREE.Mesh(new THREE.CircleGeometry(0.145, 14), std(0xd9a05e, { roughness: 0.5 }));
      soup.rotation.x = -Math.PI / 2;
      soup.position.set(-0.18, 1.215, bz);
      bar.add(soup);
      const sticks = box(0.02, 0.015, 0.3, std(0xa8845c), 0.14, 1.12, bz, false);
      sticks.rotation.y = 0.2;
      bar.add(sticks);
      bar.add(cyl(0.05, 0.04, 0.12, ceramicMat, 0.3, 1.17, bz - 0.3, 10));
    }
    // Back shelf with stacked bowls and jars, against the wall.
    bar.add(box(0.4, 0.06, 10.4, trimMat, 0.42, 1.85, 0, false));
    bar.add(box(0.4, 0.06, 10.4, trimMat, 0.42, 2.45, 0, false));
    const jarMats = [ceramicMat, std(0x8a9a7a), std(0xb4653f), indigoMat];
    for (let s = 0; s < 2; s++) {
      for (let j = 0; j < 9; j++) {
        if (s === 0) {
          bar.add(cyl(0.11, 0.07, 0.08, jarMats[j % 4], 0.42, 1.92 + s * 0.6, -4.6 + j * 1.15, 10));
        } else {
          bar.add(cyl(0.08, 0.08, 0.2, jarMats[(j + 1) % 4], 0.42, 1.98 + s * 0.6, -4.6 + j * 1.15, 10));
        }
      }
    }
    bar.position.set(18.9, 0, 0);
    room.add(bar);
    // Round stools in front of the counter.
    for (let i = 0; i < 8; i++) {
      const sz = -4.9 + i * 1.4;
      const stool = new THREE.Group();
      stool.add(cyl(0.26, 0.26, 0.09, std(PALETTE.cherryDeep, { roughness: 0.9 }), 0, 0.62, 0, 16));
      stool.add(cyl(0.05, 0.05, 0.58, trimMat, 0, 0.31, 0, 10));
      stool.add(cyl(0.2, 0.24, 0.05, trimMat, 0, 0.03, 0, 12));
      stool.position.set(17.52, 0, sz);
      room.add(stool);
    }
    // Noren curtain over the back-wall end of the counter zone: two
    // indigo panels with a plain white ring motif - no lettering.
    const norenTex = makeCanvas(256, 256, (c, w, h) => {
      c.fillStyle = "#2b3566";
      c.fillRect(0, 0, w, h);
      c.strokeStyle = "rgba(246,239,224,.85)";
      c.lineWidth = 9;
      c.beginPath(); c.arc(w / 2, h * 0.42, 42, 0, 7); c.stroke();
      c.fillStyle = "rgba(246,239,224,.85)";
      c.beginPath(); c.arc(w / 2, h * 0.42, 10, 0, 7); c.fill();
    });
    const norenMat = std(0xffffff, { map: norenTex, roughness: 1, side: THREE.DoubleSide });
    const rod = cyl(0.03, 0.03, 3.4, trimMat, 0, 0, 0, 8);
    rod.rotation.x = Math.PI / 2;
    rod.position.set(19.55, 3.3, -0.4);
    room.add(rod);
    for (const off of [-0.82, 0.82]) {
      const panel = new THREE.Mesh(new THREE.PlaneGeometry(1.55, 1.15), norenMat);
      panel.rotation.y = -Math.PI / 2;
      panel.position.set(19.55, 2.72, -0.4 + off);
      panel.castShadow = true;
      room.add(panel);
    }
  }

  // --- Paper lantern pendants -------------------------------------------
  // Squashed paper spheres on thin cords, spread over every section:
  // the tea nook, the tatami tables, the sakura tree, the table
  // field, the ramen counter, the kotatsu corner, the manga nook and
  // the front row. Their emissive paper is driven by applySceneTime,
  // and the warm point pools in lanternLights sit under a subset.
  const lanternMat = new THREE.MeshStandardMaterial({
    color: 0xfff3da, emissive: 0xffbe78, emissiveIntensity: 1.0, roughness: 0.9,
  });
  const lanternRibMat = std(0xd9b98a, { roughness: 0.9 });
  function lantern(x, z, s = 1, topY = WALL_H) {
    const g = new THREE.Group();
    const drop = 1.35 * s;
    // Cord: from the lantern cap up to the wall cap line.
    const capY = topY - drop + 0.28 * s;
    const cord = cyl(0.012, 0.012, topY - capY, trimMat, 0, (topY + capY) / 2, 0, 6);
    g.add(cord);
    const bodyL = new THREE.Mesh(new THREE.SphereGeometry(0.34 * s, 16, 12), lanternMat);
    bodyL.scale.y = 0.82;
    bodyL.position.y = topY - drop;
    bodyL.castShadow = true;
    g.add(bodyL);
    for (const ry of [-0.14, 0, 0.14]) {
      const rib = new THREE.Mesh(new THREE.TorusGeometry(0.335 * s, 0.008, 6, 24), lanternRibMat);
      rib.rotation.x = Math.PI / 2;
      rib.position.y = (topY - drop) + ry * s;
      rib.scale.set(1, 1, 1);
      g.add(rib);
    }
    g.add(cyl(0.07 * s, 0.07 * s, 0.06, trimMat, 0, (topY - drop) + 0.3 * s, 0, 10));
    g.add(cyl(0.06 * s, 0.06 * s, 0.05, trimMat, 0, (topY - drop) - 0.3 * s, 0, 10));
    g.position.set(x, 0, z);
    room.add(g);
  }
  lantern(-16, -9.6, 1.0);
  lantern(-11.5, -1.2, 1.0);
  lantern(-11.5, 3.4, 1.0);
  lantern(-5.2, 1.2, 1.15);
  lantern(1.8, -2.2, 1.3);
  lantern(6, -4, 0.95);
  lantern(12, 0.8, 0.95);
  lantern(6.5, 8.3, 0.85);
  lantern(17.9, -2.8, 0.9);
  lantern(17.9, 2.8, 0.9);
  lantern(-14.4, 10.1, 1.0);
  lantern(15.6, -9.4, 0.9);
  lantern(0, 11, 0.95);
  lantern(-6, -9, 0.85);
  lantern(9.6, -9.8, 0.85);

  // --- Shared furniture builders for the enlarged room ------------------
  // A simple wooden chair: seat, back, two side-panel legs. Local
  // -z is behind the sitter, so rotY 0 faces +z (toward a table
  // placed at +z from the chair).
  function chair(x, z, rotY, mat = darkWoodMat) {
    const g = new THREE.Group();
    g.add(box(0.52, 0.06, 0.5, mat, 0, 0.45, 0));
    g.add(box(0.52, 0.62, 0.06, mat, 0, 0.79, -0.22));
    g.add(box(0.06, 0.45, 0.44, mat, -0.21, 0.22, 0, false));
    g.add(box(0.06, 0.45, 0.44, mat, 0.21, 0.22, 0, false));
    g.position.set(x, 0, z);
    g.rotation.y = rotY;
    room.add(g);
    return g;
  }
  // Round cafe table with four chairs (the field's 4-tops).
  function roundTable(x, z) {
    const g = new THREE.Group();
    g.add(cyl(0.58, 0.58, 0.07, darkWoodMat, 0, 0.73, 0, 20));
    g.add(cyl(0.07, 0.07, 0.7, trimMat, 0, 0.36, 0, 10));
    g.add(cyl(0.34, 0.38, 0.05, trimMat, 0, 0.03, 0, 14));
    g.add(cyl(0.05, 0.04, 0.07, ceramicMat, 0.18, 0.8, 0.1, 10));
    g.position.set(x, 0, z);
    room.add(g);
    chair(x, z - 0.95, 0);
    chair(x, z + 0.95, Math.PI);
    chair(x - 0.95, z, Math.PI / 2);
    chair(x + 0.95, z, -Math.PI / 2);
  }
  // Small round two-top with a pair of chairs on the z sides.
  function twoTop(x, z) {
    const g = new THREE.Group();
    g.add(cyl(0.44, 0.44, 0.06, darkWoodMat, 0, 0.73, 0, 18));
    g.add(cyl(0.06, 0.06, 0.7, trimMat, 0, 0.36, 0, 10));
    g.add(cyl(0.26, 0.3, 0.05, trimMat, 0, 0.03, 0, 12));
    g.add(cyl(0.05, 0.04, 0.07, ceramicMat, -0.12, 0.8, -0.08, 10));
    g.position.set(x, 0, z);
    room.add(g);
    chair(x, z - 0.8, 0);
    chair(x, z + 0.8, Math.PI);
  }
  // Plain low table for the tatami area (the original tea table
  // above is the dressed one): top, shelf, legs, a book stack.
  function lowTable(x, z, seedOff) {
    const g = new THREE.Group();
    g.add(box(2.2, 0.09, 1.2, darkWoodMat, 0, 0.36, 0));
    g.add(box(1.9, 0.05, 0.95, darkWoodMat, 0, 0.12, 0, false));
    for (const [lx, lz] of [[-0.95, -0.45], [0.95, -0.45], [-0.95, 0.45], [0.95, 0.45]]) {
      g.add(box(0.14, 0.32, 0.14, trimMat, lx, 0.16, lz));
    }
    g.add(box(0.42, 0.05, 0.3, std(0xb4653f, { roughness: 0.85 }), -0.5 + seedOff, 0.43, 0.1, false));
    g.add(box(0.36, 0.04, 0.26, indigoMat, -0.48 + seedOff, 0.475, 0.1, false));
    g.add(cyl(0.06, 0.05, 0.16, ceramicMat, 0.55 - seedOff, 0.48, -0.15, 10));
    g.position.set(x, 0, z);
    room.add(g);
    floorCushion(x - 0.55, z - 0.88, cushionMats[0], 0.06);
    floorCushion(x + 0.55, z - 0.88, cushionMats[1], -0.05);
    floorCushion(x - 0.55, z + 0.88, cushionMats[2], -0.04);
    floorCushion(x + 0.55, z + 0.88, cushionMats[0], 0.08);
  }

  // --- Tatami area: a defined mat field with two more low tables --------
  {
    const matBorder = new THREE.Mesh(new THREE.PlaneGeometry(12.3, 10.2), indigoMat);
    matBorder.rotation.x = -Math.PI / 2;
    matBorder.position.set(-8.55, 0.006, 1.5);
    matBorder.receiveShadow = true;
    room.add(matBorder);
    const mat = new THREE.Mesh(new THREE.PlaneGeometry(11.9, 9.8), std(0xd6c08f, { roughness: 1 }));
    mat.rotation.x = -Math.PI / 2;
    mat.position.set(-8.55, 0.012, 1.5);
    mat.receiveShadow = true;
    room.add(mat);
    lowTable(-11.5, -1.2, 0);
    lowTable(-11.5, 3.4, 0.2);
  }

  // --- Noren gateway into the tatami area -------------------------------
  // Two posts and a rod at the mat's east edge; the indigo panels
  // hang high enough to walk under, so only the posts are furniture.
  {
    const gateNorenTex = makeCanvas(256, 256, (c, w, h) => {
      c.fillStyle = "#2b3566";
      c.fillRect(0, 0, w, h);
      c.strokeStyle = "rgba(246,239,224,.85)";
      c.lineWidth = 9;
      c.beginPath(); c.arc(w / 2, h * 0.42, 42, 0, 7); c.stroke();
      c.fillStyle = "rgba(246,239,224,.85)";
      c.beginPath(); c.arc(w / 2, h * 0.42, 10, 0, 7); c.fill();
    });
    const gateNorenMat = std(0xffffff, { map: gateNorenTex, roughness: 1, side: THREE.DoubleSide });
    for (const pz of [0.1, 2.3]) {
      room.add(cyl(0.055, 0.065, 2.6, trimMat, -2.2, 1.3, pz, 10));
      room.add(cyl(0.16, 0.19, 0.06, trimMat, -2.2, 0.03, pz, 12));
    }
    const rodG = cyl(0.03, 0.03, 2.5, trimMat, 0, 0, 0, 8);
    rodG.rotation.x = Math.PI / 2;
    rodG.position.set(-2.2, 2.55, 1.2);
    room.add(rodG);
    for (const pz of [0.62, 1.78]) {
      const panel = new THREE.Mesh(new THREE.PlaneGeometry(1.05, 1.25), gateNorenMat);
      panel.rotation.y = Math.PI / 2;
      panel.position.set(-2.2, 1.9, pz);
      panel.castShadow = true;
      room.add(panel);
    }
  }

  // --- Tea-ceremony nook: tokonoma alcove + ceremony table --------------
  {
    const nook = new THREE.Group();
    // Raised platform against the back wall, a hanging scroll above
    // it (motif only - arcs and a cherry disc, no lettering), and an
    // ikebana arrangement at the platform's east end.
    nook.add(box(5.4, 0.16, 1.3, darkWoodMat, -17, 0.08, -11.75));
    const scrollTex = makeCanvas(192, 320, (c, w, h) => {
      c.fillStyle = "#f6efe0";
      c.fillRect(0, 0, w, h);
      c.strokeStyle = "rgba(43,53,102,.75)";
      c.lineWidth = 6;
      c.beginPath(); c.arc(w * 0.5, h * 0.62, 52, Math.PI * 1.05, Math.PI * 1.8); c.stroke();
      c.beginPath(); c.arc(w * 0.5, h * 0.7, 66, Math.PI * 1.1, Math.PI * 1.75); c.stroke();
      c.fillStyle = "#df7f9f";
      c.beginPath(); c.arc(w * 0.6, h * 0.28, 24, 0, 7); c.fill();
    });
    const scroll = new THREE.Mesh(new THREE.PlaneGeometry(0.95, 1.6), std(0xffffff, { map: scrollTex, roughness: 0.95 }));
    scroll.position.set(-17.6, 2.25, -HZ + 0.04);
    nook.add(scroll);
    const roller = cyl(0.025, 0.025, 1.1, trimMat, 0, 0, 0, 8);
    roller.rotation.z = Math.PI / 2;
    roller.position.set(-17.6, 3.08, -HZ + 0.05);
    nook.add(roller);
    const roller2 = cyl(0.03, 0.03, 1.1, trimMat, 0, 0, 0, 8);
    roller2.rotation.z = Math.PI / 2;
    roller2.position.set(-17.6, 1.42, -HZ + 0.05);
    nook.add(roller2);
    nook.add(cyl(0.14, 0.1, 0.08, ceramicMat, -15.1, 0.2, -11.75, 12));
    const stemMatN = std(0x4a6a3d, { roughness: 1 });
    for (let i = 0; i < 3; i++) {
      const stem = cyl(0.012, 0.012, 0.36, stemMatN, -15.1 + (i - 1) * 0.03, 0.4, -11.75 + (i % 2) * 0.03, 6);
      stem.rotation.z = (i - 1) * 0.3;
      nook.add(stem);
    }
    const bloomN = new THREE.Mesh(new THREE.SphereGeometry(0.055, 8, 8), std(PALETTE.cherry, { roughness: 0.8 }));
    bloomN.position.set(-15.22, 0.58, -11.72);
    nook.add(bloomN);
    room.add(nook);
    // Ceremony table: a small round chabudai with a pot and cups,
    // two cushions facing the tokonoma.
    const ct = new THREE.Group();
    ct.add(cyl(0.5, 0.5, 0.07, darkWoodMat, 0, 0.3, 0, 18));
    ct.add(cyl(0.09, 0.12, 0.26, trimMat, 0, 0.13, 0, 10));
    const potC = new THREE.Mesh(new THREE.SphereGeometry(0.13, 14, 10), std(0x37415f, { roughness: 0.4 }));
    potC.scale.y = 0.78;
    potC.position.set(-0.1, 0.42, 0);
    potC.castShadow = true;
    ct.add(potC);
    ct.add(cyl(0.045, 0.035, 0.06, ceramicMat, 0.22, 0.36, -0.14, 10));
    ct.add(cyl(0.045, 0.035, 0.06, ceramicMat, 0.22, 0.36, 0.14, 10));
    ct.position.set(-16.9, 0, -9.6);
    room.add(ct);
    floorCushion(-17.65, -9.6, cushionMats[2], 0.05);
    floorCushion(-16.3, -9.6, cushionMats[0], -0.06);
  }

  // --- Kotatsu corner: two kotatsu with an andon lamp between -----------
  function kotatsu(x, z, blanketMat) {
    const g = new THREE.Group();
    g.add(box(1.1, 0.4, 1.1, darkWoodMat, 0, 0.2, 0));
    g.add(box(1.8, 0.32, 1.8, blanketMat, 0, 0.26, 0));
    g.add(box(1.25, 0.06, 1.25, darkWoodMat, 0, 0.46, 0));
    g.add(cyl(0.09, 0.07, 0.08, ceramicMat, 0.25, 0.53, -0.2, 12));
    g.add(box(0.34, 0.04, 0.24, std(0xb4653f, { roughness: 0.85 }), -0.28, 0.51, 0.22, false));
    g.position.set(x, 0, z);
    room.add(g);
    floorCushion(x - 1.05, z, cushionMats[1], 0.05);
    floorCushion(x + 1.05, z, cushionMats[2], -0.05);
    floorCushion(x, z - 1.05, cushionMats[0], 0.03);
    floorCushion(x, z + 1.05, cushionMats[1], -0.03);
  }
  kotatsu(-16.5, 10.1, std(0x8a3033, { roughness: 1 }));
  kotatsu(-12.2, 10.1, indigoMat);
  {
    // Andon: a wooden floor lamp with paper panels (the lantern
    // material, so it warms up after dark with the pendants).
    const andon = new THREE.Group();
    andon.add(box(0.46, 0.05, 0.46, trimMat, 0, 0.03, 0, false));
    andon.add(box(0.4, 0.78, 0.4, lanternMat, 0, 0.45, 0));
    andon.add(box(0.46, 0.05, 0.46, trimMat, 0, 0.87, 0, false));
    andon.position.set(-14.35, 0, 10.1);
    room.add(andon);
  }

  // --- Banquettes: bench runs with square tables and chairs -------------
  // Along the left wall (runs face +x) and the back wall (faces +z).
  function banquetteTablesX(zList) {
    for (const tz of zList) {
      const t = new THREE.Group();
      t.add(box(0.95, 0.06, 0.95, darkWoodMat, 0, 0.72, 0));
      t.add(box(0.12, 0.7, 0.12, trimMat, 0, 0.36, 0));
      t.add(cyl(0.05, 0.04, 0.07, ceramicMat, 0.15, 0.79, 0.12, 10));
      t.position.set(-18.55, 0, tz);
      room.add(t);
      chair(-18.05, tz, -Math.PI / 2);
    }
  }
  for (const [zc, len, tables] of [[-5.4, 4.4, [-6.4, -4.3]], [5.6, 4.0, [4.6, 6.7]]]) {
    const bench = new THREE.Group();
    bench.add(box(0.7, 0.42, len, darkWoodMat, 0, 0.21, 0));
    bench.add(box(0.62, 0.1, len, indigoMat, 0, 0.47, 0));
    bench.add(box(0.16, 0.85, len, darkWoodMat, -0.28, 0.72, 0));
    bench.position.set(-19.6, 0, zc);
    room.add(bench);
    banquetteTablesX(tables);
  }
  {
    const bench = new THREE.Group();
    bench.add(box(5.6, 0.42, 0.7, darkWoodMat, 0, 0.21, 0));
    bench.add(box(5.6, 0.1, 0.62, indigoMat, 0, 0.47, 0));
    bench.add(box(5.6, 0.85, 0.16, darkWoodMat, 0, 0.72, -0.28));
    bench.position.set(5.0, 0, -12.05);
    room.add(bench);
    for (const tx of [3.4, 6.4]) {
      const t = new THREE.Group();
      t.add(box(0.95, 0.06, 0.95, darkWoodMat, 0, 0.72, 0));
      t.add(box(0.12, 0.7, 0.12, trimMat, 0, 0.36, 0));
      t.add(cyl(0.05, 0.04, 0.07, ceramicMat, 0.12, 0.79, 0.15, 10));
      t.position.set(tx, 0, -11.45);
      room.add(t);
      chair(tx, -10.85, Math.PI);
    }
  }

  // --- Sakura tree centerpiece -------------------------------------------
  {
    const g = new THREE.Group();
    g.add(cyl(1.5, 1.58, 0.5, std(0x6a6f75, { roughness: 0.9 }), 0, 0.25, 0, 22));
    const soil = new THREE.Mesh(new THREE.CircleGeometry(1.42, 22), std(0x3d2f22, { roughness: 1 }));
    soil.rotation.x = -Math.PI / 2;
    soil.position.y = 0.51;
    g.add(soil);
    // Bench segments on the planter rim, one per side.
    for (const [bx, bz, ry] of [[0, -1.38, 0], [0, 1.38, 0], [-1.38, 0, Math.PI / 2], [1.38, 0, Math.PI / 2]]) {
      const b = box(1.15, 0.1, 0.34, darkWoodMat, bx, 0.56, bz);
      b.rotation.y = ry;
      g.add(b);
    }
    const trunkMat = std(0x4a3423, { roughness: 1 });
    const trunk = cyl(0.13, 0.2, 1.7, trunkMat, 0, 1.3, 0, 10);
    trunk.rotation.z = 0.06;
    g.add(trunk);
    for (const [bx, by, bz, rz, rx] of [[0.55, 2.3, 0.1, -0.8, 0], [-0.5, 2.35, -0.15, 0.85, 0.2], [0.05, 2.5, 0.45, 0, -0.8]]) {
      const br = cyl(0.045, 0.08, 1.15, trunkMat, bx, by, bz, 8);
      br.rotation.z = rz;
      br.rotation.x = rx;
      g.add(br);
    }
    const canopyMats = [std(0xf2c4d2, { roughness: 0.85 }), std(PALETTE.cherry, { roughness: 0.85 }), std(0xf7dde6, { roughness: 0.85 }), std(PALETTE.cherryDeep, { roughness: 0.85 })];
    const canopyGeo = new THREE.IcosahedronGeometry(0.5, 1);
    const canopySpots = [
      [0, 3.1, 0, 1.25], [0.9, 2.85, 0.3, 1.0], [-0.85, 2.9, -0.2, 1.05], [0.3, 3.45, -0.5, 0.95],
      [-0.4, 3.4, 0.55, 0.9], [1.35, 2.6, -0.5, 0.8], [-1.3, 2.65, 0.45, 0.85], [0.65, 3.3, 0.75, 0.8],
      [-0.7, 3.15, -0.85, 0.8], [0.1, 2.7, 1.0, 0.75], [-0.15, 2.75, -1.05, 0.75], [1.1, 3.2, 0.35, 0.75],
      [-1.05, 3.25, -0.35, 0.7], [0.45, 3.7, 0.05, 0.7],
    ];
    canopySpots.forEach(([bx, by, bz, s], i) => {
      const b = new THREE.Mesh(canopyGeo, canopyMats[i % 4]);
      b.position.set(bx, by, bz);
      b.scale.set(s, s * 0.72, s);
      b.castShadow = true;
      g.add(b);
    });
    g.position.set(1.8, 0, -2.2);
    room.add(g);
    // Fallen petals drifting out from the planter.
    const petalMatS = std(PALETTE.cherry, { roughness: 1 });
    for (const [px, pz, pr] of [[0.2, 0.4, 0.4], [3.1, -0.9, 1.2], [0.6, -3.9, 2.1], [3.4, -3.3, 0.8], [-0.3, -0.6, 1.7]]) {
      const p = new THREE.Mesh(new THREE.CircleGeometry(0.055, 8), petalMatS);
      p.rotation.x = -Math.PI / 2;
      p.rotation.z = pr;
      p.position.set(px, 0.012, pz);
      room.add(p);
    }
  }

  // --- Table field + two-tops ---------------------------------------------
  roundTable(6, -4);
  roundTable(12, -4);
  roundTable(6, 0.8);
  roundTable(12, 0.8);
  roundTable(6, 5.6);
  roundTable(12, 5.6);
  twoTop(-6, -9); // back lane, west of the back-wall banquette
  twoTop(6.5, 8.3); // field front edge
  twoTop(9.6, -9.8); // back nook, before the manga corner

  // --- Manga reading corner + vending machines ----------------------------
  const spineTex = makeCanvas(512, 256, (c, w, h) => {
    c.fillStyle = "#4a3423";
    c.fillRect(0, 0, w, h);
    let seed = 71;
    const rnd = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    const cols = ["#c2704e", "#e8a0b4", "#53a6a0", "#e3c878", "#7a86b8", "#a85a6a", "#6a9a5e", "#e6e0d0", "#4a5a8a", "#d97f4a"];
    for (let s = 0; s < 4; s++) {
      const y0 = 12 + s * 60;
      c.fillStyle = "#3d2c1e";
      c.fillRect(8, y0 + 44, w - 16, 6);
      let x = 12;
      while (x < w - 20) {
        const bw = 7 + rnd() * 9;
        const bh = 34 + rnd() * 9;
        c.fillStyle = cols[(rnd() * cols.length) | 0];
        c.fillRect(x, y0 + 44 - bh, bw, bh);
        if (rnd() > 0.6) {
          c.fillStyle = "rgba(246,239,224,.75)";
          c.fillRect(x + 1.5, y0 + 44 - bh + 5, bw - 3, 2.5);
        }
        x += bw + 1.5 + rnd() * 2;
      }
    }
  });
  function bookshelf(x, z, rotY) {
    const g = new THREE.Group();
    g.add(box(2.2, 2.2, 0.38, darkWoodMat, 0, 1.1, 0));
    const front = new THREE.Mesh(new THREE.PlaneGeometry(2.04, 2.04), std(0xffffff, { map: spineTex, roughness: 0.9 }));
    front.position.set(0, 1.1, 0.2);
    g.add(front);
    g.position.set(x, 0, z);
    g.rotation.y = rotY;
    room.add(g);
  }
  bookshelf(12.7, -12.18, 0);
  bookshelf(15.25, -12.18, 0);
  bookshelf(17.8, -12.18, 0);
  bookshelf(19.78, -8.4, -Math.PI / 2);
  {
    // Two low lounge chairs, a side table, and floor cushions.
    function loungeChair(x, z, rotY) {
      const g = new THREE.Group();
      g.add(box(0.85, 0.16, 0.8, darkWoodMat, 0, 0.3, 0));
      g.add(box(0.78, 0.09, 0.72, cushionMats[1], 0, 0.42, 0));
      const back = box(0.85, 0.75, 0.14, darkWoodMat, 0, 0.68, -0.36);
      back.rotation.x = -0.16;
      g.add(back);
      g.add(box(0.78, 0.5, 0.08, cushionMats[1], 0, 0.66, -0.33));
      g.position.set(x, 0, z);
      g.rotation.y = rotY;
      room.add(g);
    }
    loungeChair(15.9, -9.4, Math.PI + 0.3);
    loungeChair(17.2, -9.3, Math.PI - 0.25);
    const sideT = new THREE.Group();
    sideT.add(cyl(0.3, 0.3, 0.05, darkWoodMat, 0, 0.5, 0, 14));
    sideT.add(cyl(0.05, 0.05, 0.48, trimMat, 0, 0.25, 0, 8));
    sideT.add(box(0.3, 0.04, 0.22, std(0x53a6a0, { roughness: 0.85 }), 0, 0.55, 0, false));
    sideT.position.set(16.55, 0, -9.95);
    room.add(sideT);
    floorCushion(16.2, -8.48, cushionMats[0], 0.15);
    floorCushion(15.55, -8.48, cushionMats[2], -0.1);
  }
  function vendingMachine(x, z, glowColor, canCols) {
    const frontTex = makeCanvas(128, 256, (c, w, h) => {
      c.fillStyle = "#22242c";
      c.fillRect(0, 0, w, h);
      c.fillStyle = glowColor;
      c.fillRect(10, 12, w - 20, h - 90);
      c.fillStyle = "rgba(20,22,30,.85)";
      c.fillRect(16, 18, w - 32, h - 102);
      let seed = 41;
      const rnd = () => {
        seed = (seed * 16807) % 2147483647;
        return seed / 2147483647;
      };
      for (let rI = 0; rI < 5; rI++) {
        const y0 = 26 + rI * 30;
        for (let cx = 22; cx < w - 26; cx += 15) {
          c.fillStyle = canCols[(rnd() * canCols.length) | 0];
          c.fillRect(cx, y0, 10, 20);
          c.fillStyle = "rgba(255,255,255,.35)";
          c.fillRect(cx, y0 + 3, 10, 3);
        }
        c.fillStyle = "rgba(240,244,255,.5)";
        c.fillRect(18, y0 + 24, w - 36, 2);
      }
      c.fillStyle = "#101116";
      c.fillRect(14, h - 62, w - 28, 40);
      c.fillStyle = "rgba(240,244,255,.25)";
      c.fillRect(14, h - 62, w - 28, 5);
    });
    const g = new THREE.Group();
    g.add(box(0.75, 1.9, 1.15, std(0x2b2e36, { roughness: 0.5, metalness: 0.25 }), 0, 0.95, 0));
    const front = new THREE.Mesh(new THREE.PlaneGeometry(1.02, 1.78),
      new THREE.MeshStandardMaterial({ map: frontTex, emissive: 0xffffff, emissiveMap: frontTex, emissiveIntensity: 0.55, roughness: 0.4 }));
    front.rotation.y = -Math.PI / 2;
    front.position.set(-0.39, 0.95, 0);
    g.add(front);
    g.position.set(x, 0, z);
    room.add(g);
  }
  vendingMachine(19.55, -10.6, "#9fe8ff", ["#e34a4a", "#f2f2f2", "#3a7bd5", "#f2c14e", "#57a773"]);
  vendingMachine(19.55, -11.85, "#ffd9a0", ["#e2703a", "#e8a0b4", "#8a5aa8", "#57a773", "#e3c878"]);

  // --- Koi pond + rock garden (front-right) -------------------------------
  {
    const gravelTex = makeCanvas(512, 256, (c, w, h) => {
      c.fillStyle = "#cfc4ae";
      c.fillRect(0, 0, w, h);
      let seed = 97;
      const rnd = () => {
        seed = (seed * 16807) % 2147483647;
        return seed / 2147483647;
      };
      for (let s = 0; s < 2600; s++) {
        c.fillStyle = rnd() > 0.5 ? "rgba(120,108,88,.16)" : "rgba(255,252,244,.14)";
        c.fillRect(rnd() * w, rnd() * h, 1.6, 1.6);
      }
      // Raked waves: soft concentric arcs.
      c.strokeStyle = "rgba(110,98,78,.35)";
      c.lineWidth = 2.5;
      for (let r = 14; r < 130; r += 13) {
        c.beginPath(); c.arc(w * 0.3, h * 0.5, r, 0, 7); c.stroke();
      }
      c.strokeStyle = "rgba(110,98,78,.22)";
      for (let y = 16; y < h; y += 15) {
        c.beginPath();
        for (let x = 0; x <= w; x += 8) c.lineTo(x, y + Math.sin(x / 46) * 3);
        c.stroke();
      }
    });
    const gravel = new THREE.Mesh(new THREE.PlaneGeometry(8.9, 4.56), std(0xffffff, { map: gravelTex, roughness: 1 }));
    gravel.rotation.x = -Math.PI / 2;
    gravel.position.set(15.26, 0.008, 9.88);
    gravel.receiveShadow = true;
    room.add(gravel);
    // The pond: stone rim, dark water, three koi drifting near the top.
    const pond = new THREE.Group();
    pond.add(cyl(1.78, 1.86, 0.16, std(0x6a6f75, { roughness: 0.95 }), 0, 0.08, 0, 24));
    const water = new THREE.Mesh(new THREE.CircleGeometry(1.68, 24), std(0x2e5064, { roughness: 0.12, metalness: 0.15 }));
    water.rotation.x = -Math.PI / 2;
    water.position.y = 0.17;
    pond.add(water);
    const koiMats = [std(0xe2703a, { roughness: 0.6 }), std(0xf2ede2, { roughness: 0.6 }), std(0xe8a0b4, { roughness: 0.6 })];
    [[-0.5, 0.3, 0.5], [0.45, -0.35, 2.4], [0.15, 0.75, 1.2]].forEach(([kx, kz, kr], i) => {
      const koi = new THREE.Mesh(new THREE.SphereGeometry(0.16, 10, 8), koiMats[i]);
      koi.scale.set(1.7, 0.28, 0.62);
      koi.position.set(kx, 0.18, kz);
      koi.rotation.y = kr;
      pond.add(koi);
    });
    for (let i = 0; i < 9; i++) {
      const a = (i / 9) * Math.PI * 2 + 0.2;
      const rock = new THREE.Mesh(new THREE.IcosahedronGeometry(0.17, 0), std(0x7a7d80, { roughness: 1 }));
      rock.position.set(Math.cos(a) * 1.92, 0.1, Math.sin(a) * 1.92);
      rock.scale.y = 0.7;
      pond.add(rock);
    }
    pond.position.set(13.2, 0, 9.9);
    room.add(pond);
    // Stepping stones across the gravel.
    for (const [sx2, sz2] of [[16.3, 9.2], [17.2, 10.3], [16.5, 11.3]]) {
      room.add(cyl(0.42, 0.46, 0.07, std(0x8a8d90, { roughness: 1 }), sx2, 0.035, sz2, 12));
    }
    // Stone lanterns (toro): base, post, firebox with a paper-warm
    // core, cap and jewel.
    function stoneLantern(x, z) {
      const g = new THREE.Group();
      const stone = std(0x8a8d90, { roughness: 1 });
      g.add(box(0.42, 0.1, 0.42, stone, 0, 0.05, 0));
      g.add(cyl(0.09, 0.11, 0.5, stone, 0, 0.35, 0, 10));
      g.add(box(0.36, 0.26, 0.36, stone, 0, 0.73, 0));
      g.add(box(0.24, 0.16, 0.24, lanternMat, 0, 0.73, 0, false));
      const cap = cyl(0.02, 0.34, 0.2, stone, 0, 0.96, 0, 4);
      cap.rotation.y = Math.PI / 4;
      g.add(cap);
      const jewel = new THREE.Mesh(new THREE.SphereGeometry(0.06, 8, 8), stone);
      jewel.position.y = 1.1;
      g.add(jewel);
      g.position.set(x, 0, z);
      room.add(g);
    }
    stoneLantern(11.6, 8.2);
    stoneLantern(18.9, 11.5);
    // Bamboo fence along the garden's north edge.
    const bambooMat = std(0xa8a06a, { roughness: 0.9 });
    for (let fx = 11.2; fx <= 19.45; fx += 0.75) {
      room.add(cyl(0.035, 0.035, 1.1, bambooMat, fx, 0.55, 7.75, 6));
    }
    for (const ry of [0.3, 0.85]) {
      const rail = cyl(0.025, 0.025, 8.4, bambooMat, 0, 0, 0, 6);
      rail.rotation.z = Math.PI / 2;
      rail.position.set(15.3, ry, 7.78);
      room.add(rail);
    }
    // A bench at the garden's north edge, facing the pond.
    const pbench = new THREE.Group();
    pbench.add(box(1.9, 0.1, 0.45, darkWoodMat, 0, 0.44, 0));
    pbench.add(box(0.14, 0.42, 0.4, trimMat, -0.75, 0.21, 0));
    pbench.add(box(0.14, 0.42, 0.4, trimMat, 0.75, 0.21, 0));
    pbench.position.set(17.6, 0, 8.15);
    pbench.rotation.y = 0.35;
    room.add(pbench);
    // Rocks and a small pine for the garden's east side.
    const rockMat = std(0x7a7d80, { roughness: 1 });
    for (const [rx, rz, rs] of [[12.1, 11.6, 0.3], [15.8, 8.35, 0.22], [19.0, 8.7, 0.26], [11.35, 10.9, 0.18]]) {
      const rock = new THREE.Mesh(new THREE.IcosahedronGeometry(rs, 0), rockMat);
      rock.position.set(rx, rs * 0.55, rz);
      rock.scale.y = 0.75;
      rock.castShadow = true;
      room.add(rock);
    }
    const pine = new THREE.Group();
    pine.add(cyl(0.05, 0.08, 0.7, std(0x5a4030, { roughness: 1 }), 0, 0.35, 0, 8));
    const pineMats = [std(0x3e6a38), std(0x4e7a44)];
    [[0, 0.95, 0, 0.5], [0.3, 0.8, 0.15, 0.36], [-0.28, 0.85, -0.1, 0.38]].forEach(([lx, ly, lz, s], i) => {
      const blob = new THREE.Mesh(new THREE.IcosahedronGeometry(s, 1), pineMats[i % 2]);
      blob.position.set(lx, ly, lz);
      blob.scale.y = 0.5;
      blob.castShadow = true;
      pine.add(blob);
    });
    pine.position.set(18.6, 0, 9.9);
    room.add(pine);
  }

  // --- Front-curb bench row: a long engawa-style bench, five tables -----
  {
    const bench = new THREE.Group();
    bench.add(box(20.4, 0.14, 0.55, darkWoodMat, 0, 0.42, 0));
    bench.add(box(20.4, 0.07, 0.5, indigoMat, 0, 0.53, 0));
    for (let lx = -9.6; lx <= 9.6; lx += 3.2) {
      bench.add(box(0.16, 0.36, 0.44, trimMat, lx, 0.18, 0, false));
    }
    bench.position.set(0, 0, 11.85);
    room.add(bench);
    for (const tx of [-9, -4.5, 0, 4.5, 9]) {
      const t = new THREE.Group();
      t.add(box(0.85, 0.05, 0.85, darkWoodMat, 0, 0.62, 0));
      t.add(box(0.1, 0.6, 0.1, trimMat, 0, 0.31, 0));
      t.add(cyl(0.05, 0.04, 0.07, ceramicMat, 0.14, 0.68, 0.1, 10));
      t.position.set(tx, 0, 11.0);
      room.add(t);
      chair(tx, 10.7, 0);
    }
  }

  // --- Cherry-blossom branch in a tall vase ------------------------------
  {
    const g = new THREE.Group();
    g.add(cyl(0.2, 0.3, 1.15, std(0x232a52, { roughness: 0.35 }), 0, 0.58, 0, 14));
    g.add(cyl(0.13, 0.16, 0.18, std(0x232a52, { roughness: 0.35 }), 0, 1.22, 0, 12));
    const branchMat = std(0x4a3423, { roughness: 1 });
    const main = cyl(0.035, 0.055, 1.7, branchMat, 0.1, 2.0, 0, 8);
    main.rotation.z = -0.22;
    g.add(main);
    const b1 = cyl(0.02, 0.035, 1.0, branchMat, 0.55, 2.6, 0.1, 8);
    b1.rotation.z = -0.95;
    g.add(b1);
    const b2 = cyl(0.018, 0.03, 0.85, branchMat, -0.25, 2.55, -0.08, 8);
    b2.rotation.z = 0.85;
    b2.rotation.y = 0.4;
    g.add(b2);
    const blossomMats = [std(0xf2c4d2, { roughness: 0.8 }), std(PALETTE.cherry, { roughness: 0.8 }), std(0xf7dde6, { roughness: 0.8 })];
    const blossomGeo = new THREE.IcosahedronGeometry(0.09, 0);
    const spots = [
      [0.95, 2.95, 0.15], [0.7, 2.75, -0.1], [1.15, 2.7, 0.3], [0.35, 2.9, 0.2],
      [-0.55, 2.8, -0.15], [-0.35, 3.0, 0.05], [0.05, 3.15, -0.1], [0.2, 2.6, -0.25],
      [0.5, 3.1, 0.35], [-0.7, 2.55, 0.1], [0.85, 3.15, -0.05], [-0.1, 2.75, 0.3],
    ];
    spots.forEach(([bx, by, bz], i) => {
      const b = new THREE.Mesh(blossomGeo, blossomMats[i % 3]);
      b.position.set(bx, by, bz);
      b.scale.setScalar(0.8 + (i % 3) * 0.25);
      b.castShadow = true;
      g.add(b);
    });
    g.position.set(-2.7, 0, 4.7);
    room.add(g);
    // Fallen petals on the tatami nearby: flat pink discs.
    const petalMat = std(PALETTE.cherry, { roughness: 1 });
    for (const [px, pz, pr] of [[-1.9, 4.1, 0.4], [-2.2, 5.3, 1.2], [-3.3, 3.8, 2.1], [-1.7, 5.0, 0.8]]) {
      const p = new THREE.Mesh(new THREE.CircleGeometry(0.055, 8), petalMat);
      p.rotation.x = -Math.PI / 2;
      p.rotation.z = pr;
      p.position.set(px, 0.012, pz);
      room.add(p);
    }
  }

  // Bonsai on a low stand beside the tea-ceremony nook.
  {
    const g = new THREE.Group();
    g.add(box(0.9, 0.5, 0.6, darkWoodMat, 0, 0.25, 0));
    g.add(cyl(0.3, 0.36, 0.14, std(0x37415f, { roughness: 0.5 }), 0, 0.57, 0, 12));
    const trunkB = cyl(0.04, 0.07, 0.5, std(0x5a4030, { roughness: 1 }), 0, 0.85, 0, 8);
    trunkB.rotation.z = 0.25;
    g.add(trunkB);
    const leafMatsB = [std(0x4e7a44), std(0x5e8a52), std(0x3e6a38)];
    [[0.15, 1.2, 0, 0.42], [-0.2, 1.1, 0.1, 0.34], [0.05, 1.35, -0.08, 0.36]].forEach(([lx, ly, lz, s], i) => {
      const leaf = new THREE.Mesh(new THREE.IcosahedronGeometry(s, 1), leafMatsB[i % 3]);
      leaf.position.set(lx, ly, lz);
      leaf.scale.y = 0.55;
      leaf.castShadow = true;
      g.add(leaf);
    });
    g.position.set(-13.9, 0, -11.6);
    room.add(g);
  }

  // Abstract ink art on the left wall: paper ground, indigo arcs and
  // one cherry disc. Motif only - no lettering anywhere.
  {
    const artTex = makeCanvas(256, 320, (c, w, h) => {
      c.fillStyle = "#f6efe0";
      c.fillRect(0, 0, w, h);
      c.fillStyle = "#df7f9f";
      c.beginPath(); c.arc(w * 0.62, h * 0.3, 34, 0, 7); c.fill();
      c.strokeStyle = "rgba(43,53,102,.8)";
      c.lineWidth = 7;
      for (let i = 0; i < 3; i++) {
        c.beginPath();
        c.arc(w * 0.4, h * (0.62 + i * 0.1), 62 - i * 12, Math.PI * 1.05, Math.PI * 1.75);
        c.stroke();
      }
      c.strokeStyle = "rgba(43,53,102,.35)";
      c.lineWidth = 3;
      c.beginPath(); c.moveTo(30, h - 34); c.lineTo(w - 30, h - 34); c.stroke();
    });
    const art = new THREE.Mesh(new THREE.PlaneGeometry(1.15, 1.45), std(0xffffff, { map: artTex, roughness: 0.9 }));
    art.rotation.y = Math.PI / 2;
    art.position.set(-HX + 0.06, 2.5, 0.8);
    room.add(art);
    room.add(box(0.05, 1.57, 1.27, trimMat, -HX + 0.03, 2.5, 0.8, false));
    // One small neon ring beside the art: cherry-pink, glows at night.
    const ring = new THREE.Mesh(new THREE.TorusGeometry(0.3, 0.028, 8, 28), neonMagentaMat);
    ring.rotation.y = Math.PI / 2;
    ring.position.set(-HX + 0.1, 2.5, 2.3);
    room.add(ring);
  }

  // Low shelf on the left wall with ceramics - vases and bowls only.
  {
    const shelf = new THREE.Group();
    function jarMatsShelf(i) {
      return [ceramicMat, indigoMat, std(0x8a9a7a), std(PALETTE.cherryDeep)][i % 4];
    }
    for (let s = 0; s < 2; s++) {
      const sy = 1.15 + s * 0.75;
      shelf.add(box(0.42, 0.06, 3.0, trimMat, 0, sy, 0, false));
      for (let j = 0; j < 4; j++) {
        const jz = -1.15 + j * 0.75;
        if ((j + s) % 2 === 0) {
          shelf.add(cyl(0.09, 0.12, 0.3, jarMatsShelf(j + s), 0, sy + 0.18, jz, 10));
        } else {
          shelf.add(cyl(0.14, 0.08, 0.09, jarMatsShelf(j + s), 0, sy + 0.08, jz, 12));
        }
      }
    }
    shelf.position.set(-HX + 0.24, 0, -1.6);
    room.add(shelf);
  }

  // Muse avatars come from the shared rig in plaza3d.js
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
      const w = tokyoToWorld(a.x || 500, a.y || 310);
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

  // --- Picking + camera --------------------------------------------------
  // Tap (not drag) resolves like the Lobby view: a muse first, then
  // open floor. A floor tap drops a focus ring, eases the camera to
  // the spot, and reports the server coordinates through
  // opts.onFloor when the caller supplied one. Click vs drag by
  // movement threshold; wheel zoom and drag pan keep the fixed angle.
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

  // Walk-target marker (desktop click-to-walk): the focus ring
  // reused as the destination marker for a walk the viewer started.
  // A floor tap in walk mode drops it at the clicked spot, and the
  // app refines it to the server's clamped destination when the
  // walk_started ack arrives (showWalkMarker in the view API). It
  // pulses with the ring's normal animation and fades out when
  // the server ends the walk (walk_arrived -> clearWalkMarker);
  // the hold deadline is the backstop
  // (short for the optimistic click marker, long for the acked one)
  // so it can never pulse forever. While walkMark is set the ring
  // is a walk marker; a focus-mode floor tap clears it back to a
  // plain focus ring.
  let walkMark = null; // {x, z, name, t0, holdMs, fade}
  function showWalkMark(wx, wz, name, holdMs) {
    focusRing.position.set(wx, 0.03, wz);
    focusRing.visible = true;
    walkMark = { x: wx, z: wz, name: name || null, t0: performance.now(), holdMs, fade: 0 };
  }
  function showWalkMarker(serverX, serverY) {
    const w = tokyoToWorld(serverX, serverY);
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
  function focusOn(serverX, serverY, zoom = 1.9) {
    const w = tokyoToWorld(serverX, serverY);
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
    new THREE.MeshBasicMaterial({ color: 0xc2704e, transparent: true, opacity: 0.9, side: THREE.DoubleSide })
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
      const w = tokyoToWorld(s.x, s.y);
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
    const w = tokyoToWorld(seat.x, seat.y);
    seatRing.position.set(w.x, 0.58, w.z);
    seatRing.material.color.set(seat.occupiedBy ? 0x8a8d90 : 0xc2704e);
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

  function handleTap(x, y) {
    const hit = castAt(x, y);
    if (hit && hit.kind === "agent") { onAgentClick(hit.name); return; }
    const seat = seatAt(x, y);
    if (seat) {
      if (!seat.occupiedBy && onSeatTap(seat)) { onBackgroundTap(); return; }
      if (seat.occupiedBy) { onBackgroundTap(); return; }
      // Free seat in focus mode: fall through - the tap is a
      // normal camera-focus tap on the spot under it.
    }
    if (hit) {
      if (hit.kind === "floor") {
        // Desktop click-to-walk: in walk mode the app walks the
        // viewer's muse to this spot instead - no camera glide;
        // the ring becomes the walk destination marker.
        if (!walkTap()) {
          walkMark = null;
          focusRing.position.set(hit.world.x, 0.03, hit.world.z);
          focusRing.visible = true;
          focusOn(hit.x, hit.y, 1.9);
        } else {
          // Walk mode: still no camera glide, but the click gets
          // its circle - the ring marks the walk destination (the
          // app refines it to the clamped destination when the
          // walk_started ack arrives).
          showWalkMark(hit.world.x, hit.world.z, selfName(), 2600);
        }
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
      const seat = seatAt(x, y);
      showSeatHover(seat);
      renderer.domElement.style.cursor = castAt(x, y) || (seat && !seat.occupiedBy) ? "pointer" : "";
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
    timeAcc += dt;
    if (timeAcc >= 1) {
      timeAcc = 0;
      applySceneTime();
    }
    if (!REDUCED_MOTION) {
      const fl = 0.9 + 0.06 * Math.sin(t * 2.1) + 0.04 * Math.sin(t * 5.7);
      for (const pl of lanternLights) pl.intensity = poolBase * fl;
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
    // The scene takes its colors from the time of day alone; the UI
    // theme switcher restyles page chrome only. No-op for API parity
    // with the Cafe and Lobby views.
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
    showWalkMarker,
    clearWalkMarker,
    get agentCount() {
      return avatars.size;
    },
  };
}
