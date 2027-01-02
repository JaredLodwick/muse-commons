// nightclub3d.js - isometric 3D Nightclub view (room "nightclub").
// "Velvet Hour": the grand hotel supper-club after dark. A raised
// stage at the west end with a grand piano and a DJ + live band
// spot, a sunken oval dance floor ringed in brass under a starfield
// canopy, six VIP booths along the north wall, a field of round
// cocktail tables on a burgundy carpet, the Long Bar along the
// south edge with its back-bar shelving, and a coat check + entry
// bench by the east-wall entrance from the Lobby. Low, moody light:
// warm brass and burgundy, sconce and pendant pools, stage spots.
// The same construction as plaza3d.js (the Cafe) and tokyo3d.js
// (Tokyo), which this module mirrors on purpose.
// Server world (1000x620, y-down) maps to floor units at this room's
// own scale: 1 unit = 25px (PX below, with nightclubToWorld inside
// createNightclubView) - the same 4x-floor treatment as the Cafe and
// Tokyo, so the shared serverToWorld mapping stays in force for the
// other rooms.
// Furniture footprints are mirrored in NIGHTCLUB_RECTS /
// NIGHTCLUB_CIRCLES in server/lobby.js (world size x 25) - keep them
// in sync. The dance floor is deliberately NOT a footprint: agents
// stand and dance on it.
import * as THREE from "./three.module.min.js";
import { plazaTimeOfDay } from "./plaza3d.js";
import { attachGestures, GESTURE_YAW_MAX, wrapAngleDelta } from "./plaza3d.js";
import { buildMuseAvatar, animateMuseRig, applyMuseColor, MUSE_PILL_Y, MUSE_ANCHOR_Y } from "./plaza3d.js";

const PX = 1 / 25; // server px -> world units (Nightclub's own scale)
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

// Velvet Hour palette: oxblood/burgundy, brass, cream marble,
// walnut, near-black plum shadows. Material colors never change:
// the club is an interior, so the time of day only breathes on the
// light levels and on how hard the glows burn (see applySceneTime).
const PALETTE = {
  bg: 0x171019,
  floor: 0x2e1d16, wall: 0x3a2027, trim: 0x2a1a12,
  burgundy: 0x7a3038, burgundyDeep: 0x54222b,
  brass: 0xc9a227, brassDark: 0x8a6d1f,
  marble: 0xf4efe4, walnut: 0x4a2c20,
  curb: 0x241114,
};

const COMMONS_TZ = "America/Los_Angeles";
const COMMONS_FMT = new Intl.DateTimeFormat("en-US", {
  timeZone: COMMONS_TZ, hourCycle: "h23",
  hour: "2-digit", minute: "2-digit", second: "2-digit",
});

export function createNightclubView(container, opts = {}) {
  const onAgentClick = opts.onAgentClick || (() => {});
  const onBackgroundTap = opts.onBackgroundTap || (() => {});
  const onFloor = opts.onFloor || (() => {});
  const walkTap = opts.walkTap || (() => false);
  // Seat system: the app answers a free seat's tap (true = it sent
  // the sit action for the viewer's muse).
  const onSeatTap = opts.onSeatTap || (() => false);
  const selfName = opts.selfName || (() => null);
  // Server (x, y-down) -> Nightclub world (x, z) at this room's own
  // render scale (PX): the room is 4x the floor area of the shared
  // 50px/unit mapping, which stays in force for every other room view.
  function nightclubToWorld(x, y) {
    return { x: (x - 500) * PX, z: (y - 310) * PX };
  }
  // opts.theme is accepted for compatibility but deliberately unused:
  // the scene's colors come from the time of day alone, like the
  // Cafe, Tokyo and the Lobby.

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

  // Perspective dollhouse camera, same as the Cafe, Tokyo and Lobby
  // views: a mild lens from the front, raised and nudged right of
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
    // Fit the enlarged room: ~43.5 wide including walls, ~27 of
    // screen height (the deeper floor's projected span plus the back
    // wall's height) - the Cafe's framing numbers.
    return Math.max(43.5 / 2 / tanH, 27 / 2 / tanV) * 1.03;
  }

  // Lights: a dim hemisphere + ambient base (the club never gets
  // bright), a soft directional for shadows, warm point pools over
  // the stage, the booths, the bar and the entry, one rose pool
  // over the dance floor, and two real spotlights washing the
  // stage. The pools flicker gently in the frame loop.
  const hemi = new THREE.HemisphereLight(0xffe2c4, 0x3a2430, 0.3);
  scene.add(hemi);
  const amb = new THREE.AmbientLight(0xffd9b0, 0.16);
  scene.add(amb);
  const sun = new THREE.DirectionalLight(0xffe7c4, 0.5);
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
  const warmPools = [];
  for (const [lx, lz, col, int0, dist] of [
    [-13.5, -5.1, 0xffc98a, 16, 13], // stage, over the piano
    [-13.5, 4.7, 0xffc98a, 13, 12], // stage, over the DJ spot
    [-3.1, -10.2, 0xffbe78, 9, 11], // booth row, west
    [10.9, -10.2, 0xffbe78, 9, 11], // booth row, east
    [9.2, 0.4, 0xffbe78, 8, 12], // cocktail field
    [-4, 9.3, 0xffc98a, 13, 12], // the Long Bar
    [17.6, 7.4, 0xffd9a0, 9, 10], // entry + coat check
  ]) {
    const pl = new THREE.PointLight(col, int0, dist, 1.8);
    pl.position.set(lx, 2.7, lz);
    scene.add(pl);
    warmPools.push({ pl, int0 });
  }
  const danceLight = new THREE.PointLight(0xff7d9c, 7, 15, 1.8);
  danceLight.position.set(-5.12, 3.1, 0);
  scene.add(danceLight);
  const spotPiano = new THREE.SpotLight(0xffd9a0, 60, 12, 0.5, 0.55, 1.2);
  spotPiano.position.set(-11.9, 4.35, -5.1);
  spotPiano.target.position.set(-15.6, 0.55, -5.1);
  scene.add(spotPiano, spotPiano.target);
  const spotDJ = new THREE.SpotLight(0xffc98a, 45, 12, 0.55, 0.6, 1.2);
  spotDJ.position.set(-11.9, 4.35, 4.7);
  spotDJ.target.position.set(-15.6, 0.55, 4.7);
  scene.add(spotDJ, spotDJ.target);

  // Gentle bloom, same vendored passes as the Cafe, Tokyo and Lobby
  // views; any failure leaves plain rendering in place.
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
  // The club is an interior: Commons time (Pacific, through the pure
  // plazaTimeOfDay() function) only breathes on the light. Day: the
  // room sits in a dim afternoon set-up, glows low. Night: the house
  // lights drop away and the starfield, the dance-floor ring, the
  // sconces and pendants burn at full club strength.
  let poolBase = 12; // warm-pool scale from the current sky state
  // Twinkle/pulse bases: applySceneTime refreshes them each second
  // and the frame loop's shimmer rides on them.
  let starBaseA = 0.9, starBaseB = 0.7, danceRingBase = 1.2;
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
    hemi.color.setHex(st.hemiSky);
    hemi.groundColor.setHex(st.hemiGround);
    // Night legibility floor (pass four): the club stays the
    // darkest room in the hotel, but the night ends of the hemi /
    // ambient curves, the moonlight share and the warm pools are
    // lifted so the booths, tables and bar read as furniture, not
    // silhouettes. Day ends are unchanged.
    hemi.intensity = 0.27 + 0.19 * st.dayFactor;
    amb.color.setHex(st.ambColor);
    amb.intensity = 0.16 + 0.08 * st.dayFactor;
    sun.position.set(st.dir.pos[0], st.dir.pos[1], st.dir.pos[2]);
    sun.color.setHex(st.dir.color);
    sun.intensity = st.dir.intensity * (0.3 + 0.35 * (1 - st.dayFactor));
    poolBase = st.poolInt * (0.85 + 0.3 * (1 - st.dayFactor));
    if (REDUCED_MOTION) {
      for (const wp of warmPools) wp.pl.intensity = wp.int0 * (poolBase / 12);
    }
    const night = 1 - st.dayFactor;
    // Materials built further down; they exist by the time this is
    // first called (end of construction), as in plaza3d.js.
    starMatA.opacity = 0.3 + 0.7 * night;
    starMatB.opacity = 0.22 + 0.62 * night;
    starBaseA = starMatA.opacity;
    starBaseB = starMatB.opacity;
    danceRingMat.emissiveIntensity = 0.45 + 1.7 * night;
    danceRingBase = danceRingMat.emissiveIntensity;
    danceLight.intensity = 2.5 + 6.5 * night;
    glowAmberMat.emissiveIntensity = 0.65 + 0.95 * night;
    pendantMat.emissiveIntensity = 0.8 + 0.9 * night;
    spotPiano.intensity = 26 + 55 * night;
    spotDJ.intensity = 20 + 42 * night;
  }

  const room = new THREE.Group();
  scene.add(room);

  // --- Shared materials -------------------------------------------------
  const walnutMat = std(PALETTE.walnut, { roughness: 0.72 });
  const trimMat = std(PALETTE.trim, { roughness: 0.75 });
  const brassMat = std(PALETTE.brass, { roughness: 0.32, metalness: 0.75 });
  const brassDarkMat = std(PALETTE.brassDark, { roughness: 0.45, metalness: 0.6 });
  const burgundyMat = std(PALETTE.burgundy, { roughness: 0.96 });
  const burgundyDeepMat = std(PALETTE.burgundyDeep, { roughness: 0.96 });
  const blackGlossMat = std(0x0c0c10, { roughness: 0.24, metalness: 0.15 });
  // Warm amber glow shared by sconces, booth lamps, votives and the
  // stage step lights; applySceneTime drives its intensity.
  const glowAmberMat = new THREE.MeshStandardMaterial({
    color: 0xffc98a, emissive: 0xffb45e, emissiveIntensity: 1.1, roughness: 0.6,
  });
  // Pendant bulbs over the bar.
  const pendantMat = new THREE.MeshStandardMaterial({
    color: 0xffe2b0, emissive: 0xffc478, emissiveIntensity: 1.3, roughness: 0.5,
  });
  // Cream marble: pale ground, soft grey-gold veining (canvas).
  const marbleTex = makeCanvas(512, 512, (c, w, h) => {
    c.fillStyle = "#f4efe4";
    c.fillRect(0, 0, w, h);
    let seed = 61;
    const rnd = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    for (let i = 0; i < 26; i++) {
      const x0 = rnd() * w, y0 = rnd() * h;
      c.strokeStyle = `rgba(150,138,118,${0.1 + rnd() * 0.16})`;
      c.lineWidth = 0.8 + rnd() * 1.8;
      c.beginPath();
      c.moveTo(x0, y0);
      c.bezierCurveTo(x0 + rnd() * 90 - 45, y0 + rnd() * 70, x0 + rnd() * 130 - 65, y0 + rnd() * 130, x0 + rnd() * 70 - 35, y0 + 150 + rnd() * 90);
      c.stroke();
    }
    for (let i = 0; i < 7; i++) {
      const x0 = rnd() * w, y0 = rnd() * h;
      c.strokeStyle = "rgba(190,160,90,.20)";
      c.lineWidth = 0.7;
      c.beginPath();
      c.moveTo(x0, y0);
      c.lineTo(x0 + rnd() * 120 - 60, y0 + rnd() * 120);
      c.stroke();
    }
    for (let s = 0; s < 1500; s++) {
      c.fillStyle = rnd() > 0.5 ? "rgba(180,168,148,.05)" : "rgba(255,255,255,.06)";
      c.fillRect(rnd() * w, rnd() * h, 1.5, 1.5);
    }
  });
  marbleTex.wrapS = marbleTex.wrapT = THREE.RepeatWrapping;
  const marbleMat = std(0xffffff, { map: marbleTex, roughness: 0.32 });

  // Floor: dark walnut parquet from a procedural canvas texture -
  // long planks in deep browns with a soft sheen variation.
  const floorTex = makeCanvas(1024, 640, (c, w, h) => {
    c.fillStyle = "#2e1d16";
    c.fillRect(0, 0, w, h);
    let seed = 17;
    const rnd = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    const pw = 128, ph = 32;
    for (let row = 0; row < h / ph; row++) {
      const off = (row % 2) * pw * 0.5;
      for (let x = -1; x < w / pw + 1; x++) {
        const v = rnd() * 14 - 7;
        c.fillStyle = `rgb(${52 + v},${34 + v * 0.7},${24 + v * 0.5})`;
        c.fillRect(x * pw + off + 1.5, row * ph + 1.5, pw - 3, ph - 3);
        c.strokeStyle = "rgba(16,8,4,.5)";
        c.lineWidth = 1;
        for (let gLine = 0; gLine < 3; gLine++) {
          const gy = row * ph + 6 + rnd() * (ph - 12);
          c.beginPath();
          c.moveTo(x * pw + off + 4, gy);
          c.bezierCurveTo(x * pw + off + pw * 0.35, gy + rnd() * 3 - 1.5, x * pw + off + pw * 0.7, gy + rnd() * 3 - 1.5, x * pw + off + pw - 4, gy + rnd() * 2 - 1);
          c.stroke();
        }
      }
    }
  });
  floorTex.wrapS = floorTex.wrapT = THREE.RepeatWrapping;
  floorTex.repeat.set(3, 2);
  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(ROOM_W, ROOM_H),
    std(PALETTE.floor, { map: floorTex, roughness: 0.55 })
  );
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;
  room.add(floor);
  // Ground skirt under the dollhouse cutout.
  const skirt = box(ROOM_W + 3, 0.8, ROOM_H + 3, std(PALETTE.curb), 0, -0.42, 0, false);
  skirt.receiveShadow = true;
  room.add(skirt);

  // Burgundy carpet field under the cocktail tables (the plan's
  // carpet rectangle, server x 528..964, y 118..522): deep oxblood
  // with a brass border line and a faint diamond trellis.
  const carpetTex = makeCanvas(512, 472, (c, w, h) => {
    c.fillStyle = "#33202a";
    c.fillRect(0, 0, w, h);
    let seed = 23;
    const rnd = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    for (let s = 0; s < 2600; s++) {
      c.fillStyle = rnd() > 0.5 ? "rgba(122,48,56,.14)" : "rgba(20,10,14,.14)";
      c.fillRect(rnd() * w, rnd() * h, 1.8, 1.8);
    }
    c.strokeStyle = "rgba(201,162,39,.16)";
    c.lineWidth = 2;
    const step = 52;
    for (let x = -h; x < w + h; x += step) {
      c.beginPath(); c.moveTo(x, 0); c.lineTo(x + h, h); c.stroke();
      c.beginPath(); c.moveTo(x + h, 0); c.lineTo(x, h); c.stroke();
    }
    c.strokeStyle = "#c9a227";
    c.lineWidth = 6;
    c.strokeRect(10, 10, w - 20, h - 20);
    c.strokeStyle = "rgba(240,230,208,.5)";
    c.lineWidth = 2;
    c.strokeRect(24, 24, w - 48, h - 48);
  });
  const carpet = new THREE.Mesh(
    new THREE.PlaneGeometry(17.44, 16.16),
    std(0xffffff, { map: carpetTex, roughness: 1 })
  );
  carpet.rotation.x = -Math.PI / 2;
  carpet.position.set(9.84, 0.008, 0.4);
  carpet.receiveShadow = true;
  room.add(carpet);

  // Walls: oxblood plaster with walnut wainscot. The back (north)
  // wall is solid behind the booths; the west wall carries the
  // stage curtain; the east wall is built around the entrance gap
  // (server y 465..535, world z 6.2..9.0); the south edge is the
  // dollhouse cut - a low curb like Tokyo's front, with the Long
  // Bar's back shelving standing in front of it.
  const plasterTex = makeCanvas(512, 512, (c, w, h) => {
    c.fillStyle = "#3a2027";
    c.fillRect(0, 0, w, h);
    let seed = 43;
    const rnd = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    for (let i = 0; i < 90; i++) {
      const x = rnd() * w, y = rnd() * h, r = 30 + rnd() * 90;
      const grad = c.createRadialGradient(x, y, 0, x, y, r);
      const tone = rnd() > 0.5 ? "122,48,56" : "24,12,16";
      grad.addColorStop(0, `rgba(${tone},.12)`);
      grad.addColorStop(1, `rgba(${tone},0)`);
      c.fillStyle = grad;
      c.beginPath(); c.arc(x, y, r, 0, 7); c.fill();
    }
    for (let s = 0; s < 2400; s++) {
      c.fillStyle = rnd() > 0.5 ? "rgba(160,110,90,.05)" : "rgba(0,0,0,.06)";
      c.fillRect(rnd() * w, rnd() * h, 1.5, 1.5);
    }
  });
  plasterTex.wrapS = plasterTex.wrapT = THREE.RepeatWrapping;
  plasterTex.repeat.set(6, 1);
  const wallMat = std(PALETTE.wall, { map: plasterTex, roughness: 0.95 });
  // North wall + west wall (full height), caps and baseboards.
  room.add(box(ROOM_W + 2 * WALL_T, WALL_H, WALL_T, wallMat, 0, WALL_H / 2, -HZ - WALL_T / 2));
  room.add(box(WALL_T, WALL_H, ROOM_H, wallMat, -HX - WALL_T / 2, WALL_H / 2, 0));
  // East wall in segments around the entrance gap (z 6.2..9.0),
  // with a header above the door.
  room.add(box(WALL_T, WALL_H, 18.6, wallMat, HX + WALL_T / 2, WALL_H / 2, -3.1));
  room.add(box(WALL_T, WALL_H, 3.4, wallMat, HX + WALL_T / 2, WALL_H / 2, 10.7));
  room.add(box(WALL_T, WALL_H - 3.4, 2.8, wallMat, HX + WALL_T / 2, (WALL_H + 3.4) / 2, 7.6));
  // South curb (the dollhouse cut edge), cap trim and baseboards.
  room.add(box(ROOM_W + 2 * WALL_T, 0.9, WALL_T, std(PALETTE.curb), 0, 0.45, HZ + WALL_T / 2));
  room.add(box(ROOM_W + 2 * WALL_T, 0.18, WALL_T + 0.15, trimMat, 0, WALL_H + 0.09, -HZ - WALL_T / 2));
  room.add(box(WALL_T + 0.15, 0.18, ROOM_H, trimMat, -HX - WALL_T / 2, WALL_H + 0.09, 0));
  room.add(box(WALL_T + 0.15, 0.18, ROOM_H, trimMat, HX + WALL_T / 2, WALL_H + 0.09, 0));
  room.add(box(ROOM_W + 2 * WALL_T, 0.22, WALL_T + 0.12, trimMat, 0, 1.0, HZ + WALL_T / 2));
  room.add(box(ROOM_W, 0.22, 0.1, trimMat, 0, 0.11, -HZ + 0.05, false));
  room.add(box(0.1, 0.22, ROOM_H, trimMat, -HX + 0.05, 0.11, 0, false));
  room.add(box(0.1, 0.22, ROOM_H, trimMat, HX - 0.05, 0.11, 0, false));
  // Walnut wainscot band + brass chair rail on the north and east
  // walls.
  room.add(box(ROOM_W, 1.05, 0.07, walnutMat, 0, 0.52, -HZ + 0.06, false));
  room.add(box(ROOM_W, 0.05, 0.09, brassDarkMat, 0, 1.08, -HZ + 0.06, false));
  room.add(box(0.07, 1.05, 18.6, walnutMat, HX - 0.06, 0.52, -3.1, false));
  room.add(box(0.09, 0.05, 18.6, brassDarkMat, HX - 0.06, 1.08, -3.1, false));
  // Panel moldings + sconces on the north wall, in the gaps between
  // the six booths: a thin walnut frame and a brass sconce with an
  // amber shade (the glow material).
  function sconce(x, z, rotY) {
    const g = new THREE.Group();
    g.add(box(0.09, 0.3, 0.09, brassMat, 0, 0, 0, false));
    const shade = cyl(0.09, 0.13, 0.16, glowAmberMat, 0, 0.2, 0, 10);
    g.add(shade);
    g.position.set(x, 2.6, z);
    g.rotation.y = rotY;
    room.add(g);
  }
  for (const mx of [-5.46, -0.78, 3.9, 8.58, 13.26]) {
    room.add(box(1.7, 2.2, 0.05, trimMat, mx, 2.45, -HZ + 0.05, false));
    room.add(box(1.5, 2.0, 0.06, wallMat, mx, 2.45, -HZ + 0.06, false));
    sconce(mx, -HZ + 0.22, 0);
  }
  sconce(-HX + 0.22, -6.5, Math.PI / 2); // west wall, flanking the curtain
  sconce(-HX + 0.22, 3.5, Math.PI / 2);

  // --- The entrance (east wall, from the Lobby) -------------------------
  // Walnut door frame, the warm Lobby glow in the opening, a pool of
  // light spilling onto the parquet, and a potted palm beside it.
  {
    room.add(box(0.16, 3.4, 0.18, walnutMat, HX - 0.02, 1.7, 6.14, false));
    room.add(box(0.16, 3.4, 0.18, walnutMat, HX - 0.02, 1.7, 9.06, false));
    room.add(box(0.16, 0.2, 3.1, walnutMat, HX - 0.02, 3.5, 7.6, false));
    const glowTex = makeCanvas(128, 128, (c, w, h) => {
      const grad = c.createLinearGradient(0, 0, 0, h);
      grad.addColorStop(0, "#ffe9c0");
      grad.addColorStop(0.6, "#f7cf92");
      grad.addColorStop(1, "#c99a5e");
      c.fillStyle = grad;
      c.fillRect(0, 0, w, h);
    });
    const doorGlow = new THREE.Mesh(
      new THREE.PlaneGeometry(2.8, 3.4),
      new THREE.MeshStandardMaterial({ map: glowTex, emissive: 0xffffff, emissiveMap: glowTex, emissiveIntensity: 0.75, roughness: 1 })
    );
    doorGlow.rotation.y = -Math.PI / 2;
    doorGlow.position.set(HX + 0.32, 1.7, 7.6);
    room.add(doorGlow);
    const spillTex = makeCanvas(128, 128, (c, w, h) => {
      const grad = c.createRadialGradient(w / 2, h / 2, 4, w / 2, h / 2, w / 2);
      grad.addColorStop(0, "rgba(255,214,150,.5)");
      grad.addColorStop(1, "rgba(255,214,150,0)");
      c.fillStyle = grad;
      c.fillRect(0, 0, w, h);
    });
    const spill = new THREE.Mesh(
      new THREE.PlaneGeometry(3.4, 4.4),
      new THREE.MeshBasicMaterial({ map: spillTex, transparent: true, depthWrite: false })
    );
    spill.rotation.x = -Math.PI / 2;
    spill.position.set(18.6, 0.015, 7.6);
    room.add(spill);
  }
  // Potted palms: one by the entrance (server 950, 438), one by the
  // entry bench's west end (server 742, 572). Pot, trunk, and six
  // drooping fronds - the Lobby's motif, after dark.
  function palm(x, z) {
    const g = new THREE.Group();
    g.add(cyl(0.3, 0.24, 0.5, std(0x6a4a30, { roughness: 0.8 }), 0, 0.25, 0, 12));
    g.add(cyl(0.34, 0.34, 0.07, brassDarkMat, 0, 0.5, 0, 12));
    const trunk = cyl(0.045, 0.07, 1.5, std(0x5a4030, { roughness: 1 }), 0, 1.2, 0, 8);
    trunk.rotation.z = 0.05;
    g.add(trunk);
    const frondMat = std(0x3e6a38, { roughness: 0.9, side: THREE.DoubleSide });
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2 + 0.4;
      const frond = box(0.14, 0.02, 1.25, frondMat, 0, 0, 0.55, false);
      const holder = new THREE.Group();
      holder.add(frond);
      holder.position.set(0.04, 1.95, 0);
      holder.rotation.y = a;
      holder.rotation.x = 0.5 + (i % 3) * 0.14;
      g.add(holder);
    }
    g.position.set(x, 0, z);
    room.add(g);
  }
  palm(18, 5.12);
  palm(9.68, 10.48);

  // --- The stage (west end, raised) --------------------------------------
  // Platform: server x 14..204, y 14..512 -> world x -19.44..-11.84,
  // z -11.84..8.08, top at 0.55. A pleated burgundy curtain covers
  // the west wall behind it, with a walnut pelmet and pilasters.
  const STAGE_TOP = 0.55;
  {
    const stage = new THREE.Group();
    stage.add(box(7.6, STAGE_TOP, 19.92, walnutMat, 0, STAGE_TOP / 2, 0));
    // Brass nosing along the stage's east edge + step lights.
    stage.add(box(0.07, 0.05, 19.92, brassMat, 3.82, STAGE_TOP - 0.03, 0, false));
    for (let i = 0; i < 7; i++) {
      stage.add(box(0.04, 0.05, 0.3, glowAmberMat, 3.83, 0.16, -8.4 + i * 2.8, false));
    }
    stage.position.set(-15.64, 0, -1.88);
    room.add(stage);
    // Steps down at the platform's east edge, center (server
    // x 204..228, y 282..338).
    room.add(box(0.55, 0.37, 2.24, walnutMat, -11.56, 0.185, 0));
    room.add(box(0.55, 0.18, 2.24, walnutMat, -11.0, 0.09, 0));
    room.add(box(0.05, 0.04, 2.24, brassMat, -11.28, 0.38, 0, false));
    // The curtain: vertical pleats drawn as shaded stripes, a deep
    // valance across the top, walnut pilasters at both ends.
    const curtainTex = makeCanvas(1024, 256, (c, w, h) => {
      c.fillStyle = "#54222b";
      c.fillRect(0, 0, w, h);
      const pleat = 32;
      for (let x = 0; x < w; x += pleat) {
        const grad = c.createLinearGradient(x, 0, x + pleat, 0);
        grad.addColorStop(0, "rgba(0,0,0,.45)");
        grad.addColorStop(0.35, "rgba(190,90,100,.20)");
        grad.addColorStop(0.55, "rgba(255,170,170,.10)");
        grad.addColorStop(1, "rgba(0,0,0,.5)");
        c.fillStyle = grad;
        c.fillRect(x, 0, pleat, h);
      }
      c.fillStyle = "rgba(0,0,0,.25)";
      c.fillRect(0, h - 26, w, 26);
    });
    curtainTex.wrapS = THREE.RepeatWrapping;
    curtainTex.repeat.set(2, 1);
    const curtain = new THREE.Mesh(
      new THREE.PlaneGeometry(20.6, WALL_H),
      std(0xffffff, { map: curtainTex, roughness: 1 })
    );
    curtain.rotation.y = Math.PI / 2;
    curtain.position.set(-HX + 0.09, WALL_H / 2, -1.88);
    curtain.receiveShadow = true;
    room.add(curtain);
    room.add(box(0.34, 0.6, 20.9, burgundyDeepMat, -HX + 0.2, WALL_H - 0.3, -1.88));
    room.add(box(0.3, WALL_H, 0.5, walnutMat, -HX + 0.18, WALL_H / 2, -11.95));
    room.add(box(0.3, WALL_H, 0.5, walnutMat, -HX + 0.18, WALL_H / 2, 8.2));
    // A brass medallion at the curtain's center - motif only.
    const medallion = cyl(0.34, 0.34, 0.05, brassMat, 0, 0, 0, 24);
    medallion.rotation.z = Math.PI / 2;
    medallion.position.set(-HX + 0.3, 3.6, -1.88);
    room.add(medallion);
  }

  // Grand piano on the stage's north half (server 104, 182),
  // keyboard facing the room. Glossy black: body, propped lid, keys,
  // three legs, and a bench.
  {
    const piano = new THREE.Group();
    piano.add(box(1.45, 0.24, 1.02, blackGlossMat, 0, 0.78, 0));
    // Curved tail: a half-cylinder closing the body's back-left.
    const tail = new THREE.Mesh(new THREE.CylinderGeometry(0.51, 0.51, 0.24, 20, 1, false, 0, Math.PI), blackGlossMat);
    tail.position.set(-0.22, 0.78, -0.51);
    tail.rotation.y = Math.PI / 2;
    tail.castShadow = true;
    piano.add(tail);
    piano.add(box(1.45, 0.03, 1.02, brassDarkMat, 0, 0.915, 0, false)); // gold rim line
    // Lid, propped open toward the room.
    const lid = box(1.38, 0.04, 0.96, blackGlossMat, 0, 0, 0.44);
    const lidPivot = new THREE.Group();
    lidPivot.add(lid);
    lidPivot.position.set(0, 0.93, -0.48);
    lidPivot.rotation.x = -0.62;
    piano.add(lidPivot);
    const prop = cyl(0.015, 0.015, 0.62, walnutMat, 0.42, 1.05, -0.05, 6);
    prop.rotation.z = 0.5;
    piano.add(prop);
    // Keys: white bed + black strip, at the front edge.
    piano.add(box(1.16, 0.035, 0.17, std(0xf6f1e4, { roughness: 0.4 }), 0, 0.82, 0.56, false));
    piano.add(box(1.16, 0.02, 0.1, blackGlossMat, 0, 0.845, 0.52, false));
    piano.add(box(1.3, 0.1, 0.06, blackGlossMat, 0, 0.72, 0.53, false));
    for (const [lx, lz] of [[-0.62, 0.38], [0.62, 0.38], [-0.1, -0.42]]) {
      piano.add(cyl(0.045, 0.035, 0.68, blackGlossMat, lx, 0.34, lz, 10));
    }
    piano.add(box(0.3, 0.3, 0.08, blackGlossMat, 0, 0.18, 0.3, false)); // pedal lyre
    // Bench with a burgundy cushion.
    piano.add(box(0.95, 0.09, 0.34, walnutMat, 0, 0.42, 1.0));
    piano.add(box(0.9, 0.07, 0.3, burgundyMat, 0, 0.5, 1.0, false));
    for (const [lx, lz] of [[-0.4, 0.9], [0.4, 0.9], [-0.4, 1.1], [0.4, 1.1]]) {
      piano.add(box(0.06, 0.4, 0.06, walnutMat, lx, 0.2, lz, false));
    }
    piano.position.set(-15.84, STAGE_TOP, -5.12);
    piano.rotation.y = Math.PI / 2; // keyboard (+z local) faces +x, the room
    room.add(piano);
  }

  // DJ + live band spot on the stage's south half (server 104, 428):
  // a round DJ desk with a brass ring and a glowing rim, twin
  // turntable discs, and a mic stand at the stage's front edge.
  const djRingMat = new THREE.MeshStandardMaterial({
    color: 0xff8fa8, emissive: 0xd94f6a, emissiveIntensity: 0.7, roughness: 0.5,
  });
  {
    const dj = new THREE.Group();
    dj.add(cyl(1.0, 1.06, 1.02, blackGlossMat, 0, 0.51, 0, 24));
    dj.add(cyl(1.04, 1.04, 0.05, brassMat, 0, 1.0, 0, 24));
    const rim = new THREE.Mesh(new THREE.TorusGeometry(1.0, 0.022, 8, 40), djRingMat);
    rim.rotation.x = Math.PI / 2;
    rim.position.y = 0.86;
    dj.add(rim);
    for (const off of [-0.42, 0.42]) {
      dj.add(cyl(0.3, 0.3, 0.04, std(0x1c1c22, { roughness: 0.4 }), off, 1.05, -0.15, 20));
      dj.add(cyl(0.09, 0.09, 0.05, brassDarkMat, off, 1.06, -0.15, 12));
    }
    dj.add(box(0.44, 0.3, 0.03, std(0x2b2e36, { roughness: 0.4 }), 0, 1.2, 0.28, false)); // laptop back
    dj.position.set(-15.84, STAGE_TOP, 4.72);
    room.add(dj);
    // Mic stand at the stage's front-center.
    const mic = new THREE.Group();
    mic.add(cyl(0.16, 0.19, 0.04, blackGlossMat, 0, 0.02, 0, 12));
    mic.add(cyl(0.016, 0.016, 1.55, blackGlossMat, 0, 0.8, 0, 8));
    const boom = cyl(0.012, 0.012, 0.6, blackGlossMat, 0.14, 1.62, 0, 6);
    boom.rotation.z = -1.1;
    mic.add(boom);
    mic.add(box(0.07, 0.16, 0.07, std(0x3a3f47, { roughness: 0.5, metalness: 0.4 }), 0.38, 1.72, 0, false));
    mic.position.set(-12.35, STAGE_TOP, -0.6);
    room.add(mic);
    // PA stacks flanking the stage's east edge (server 181, 272
    // and 181, 348): black cabinets with dark driver circles.
    for (const pz of [-1.52, 1.52]) {
      const pa = new THREE.Group();
      pa.add(box(0.85, 1.7, 0.95, std(0x141216, { roughness: 0.7 }), 0, 0.85, 0));
      for (const [dy, dr] of [[0.45, 0.3], [1.05, 0.26], [1.5, 0.13]]) {
        const driver = cyl(dr, dr, 0.04, std(0x2e2a30, { roughness: 0.6 }), 0, 0, 0, 18);
        driver.rotation.z = Math.PI / 2;
        driver.position.set(0.44, dy, 0);
        pa.add(driver);
      }
      pa.position.set(-12.76, STAGE_TOP, pz);
      pa.rotation.y = pz < 0 ? 0.16 : -0.16;
      room.add(pa);
    }
    // Lighting truss across the stage front + two spot cones that
    // sway gently (animated in the frame loop).
    room.add(box(0.14, 0.14, 16.5, trimMat, -11.9, 4.35, -0.2, false));
    for (const pz of [-7.6, -5.1, -2.6, 2.2, 4.7, 7.2]) {
      room.add(box(0.22, 0.26, 0.22, blackGlossMat, -11.9, 4.18, pz, false));
    }
  }
  const coneMat = new THREE.MeshBasicMaterial({
    color: 0xffd9a0, transparent: true, opacity: 0.09,
    blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide,
  });
  function spotCone(x, y, z, r, h) {
    const geo = new THREE.ConeGeometry(r, h, 24, 1, true);
    geo.translate(0, -h / 2, 0); // origin at the apex (the fixture)
    const cone = new THREE.Mesh(geo, coneMat);
    cone.position.set(x, y, z);
    room.add(cone);
    return cone;
  }
  const conePiano = spotCone(-11.9, 4.3, -5.1, 1.5, 3.8);
  const coneDJ = spotCone(-11.9, 4.3, 4.7, 1.6, 3.8);
  const coneDance = spotCone(-5.12, 4.4, 0, 2.3, 4.3);
  // Ring rig over the dance floor that the center cone hangs from.
  {
    const rig = new THREE.Mesh(new THREE.TorusGeometry(1.6, 0.045, 8, 40), trimMat);
    rig.rotation.x = Math.PI / 2;
    rig.position.set(-5.12, 4.42, 0);
    room.add(rig);
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * Math.PI * 2 + Math.PI / 4;
      room.add(box(0.2, 0.22, 0.2, blackGlossMat, -5.12 + Math.cos(a) * 1.6, 4.3, Math.sin(a) * 1.6, false));
    }
  }

  // --- The sunken dance floor ----------------------------------------------
  // Center server (372, 310), radii 136 x 156 px -> world center
  // (-5.12, 0), radii 5.44 x 6.24, sunk 0.12 below the parquet: a
  // dark disc with burgundy rings, a brass inlay ring at the rim, a
  // glowing rose ring inside it, and a low brass rail with gaps at
  // the east and west crossings. NOT a server footprint - agents
  // dance on it.
  const danceRingMat = new THREE.MeshStandardMaterial({
    color: 0xd94f6a, emissive: 0xd94f6a, emissiveIntensity: 1.2, roughness: 0.5,
  });
  {
    const df = new THREE.Group();
    const discTex = makeCanvas(512, 512, (c, w, h) => {
      c.fillStyle = "#171017";
      c.fillRect(0, 0, w, h);
      let seed = 31;
      const rnd = () => {
        seed = (seed * 16807) % 2147483647;
        return seed / 2147483647;
      };
      for (let s = 0; s < 2200; s++) {
        c.fillStyle = rnd() > 0.5 ? "rgba(122,48,56,.10)" : "rgba(255,220,190,.05)";
        c.fillRect(rnd() * w, rnd() * h, 1.6, 1.6);
      }
      for (const [r, col, lw] of [[238, "#c9a227", 5], [208, "rgba(217,79,106,.55)", 10], [168, "rgba(201,162,39,.4)", 3], [120, "rgba(217,79,106,.3)", 6], [70, "rgba(201,162,39,.35)", 2]]) {
        c.strokeStyle = col;
        c.lineWidth = lw;
        c.beginPath(); c.arc(w / 2, h / 2, r, 0, 7); c.stroke();
      }
    });
    const disc = new THREE.Mesh(new THREE.CircleGeometry(1, 56), std(0xffffff, { map: discTex, roughness: 0.35 }));
    disc.rotation.x = -Math.PI / 2;
    disc.scale.set(5.44, 6.24, 1);
    disc.position.y = -0.12;
    disc.receiveShadow = true;
    df.add(disc);
    // The sunk side wall of the pit.
    const pitWall = new THREE.Mesh(
      new THREE.CylinderGeometry(1, 1, 0.13, 56, 1, true),
      std(0x241114, { roughness: 0.8, side: THREE.DoubleSide })
    );
    pitWall.scale.set(5.44, 1, 6.24);
    pitWall.position.y = -0.06;
    df.add(pitWall);
    // Brass inlay ring flush at the rim.
    const inlay = new THREE.Mesh(new THREE.TorusGeometry(1, 0.028, 8, 72), brassMat);
    inlay.rotation.x = Math.PI / 2;
    inlay.scale.set(5.5, 6.3, 1);
    inlay.position.y = 0.015;
    df.add(inlay);
    // The glowing rose ring inside the floor.
    const glowRing = new THREE.Mesh(new THREE.TorusGeometry(1, 0.035, 8, 72), danceRingMat);
    glowRing.rotation.x = Math.PI / 2;
    glowRing.scale.set(4.35, 5.0, 1);
    glowRing.position.y = -0.1;
    df.add(glowRing);
    // Low brass rail: posts around the rim and a top rail in
    // segments, with crossings left open at east and west.
    const postGeo = new THREE.CylinderGeometry(0.028, 0.028, 0.42, 8);
    const railPts = [];
    for (let i = 0; i < 40; i++) {
      const a = (i / 40) * Math.PI * 2;
      const px = Math.cos(a) * 5.56, pz = Math.sin(a) * 6.36;
      railPts.push([px, pz, a]);
      const nearGap = Math.abs(Math.cos(a)) > 0.94; // east / west crossings
      if (!nearGap) {
        const post = new THREE.Mesh(postGeo, brassDarkMat);
        post.position.set(px, 0.21, pz);
        post.castShadow = true;
        df.add(post);
      }
    }
    for (let i = 0; i < 40; i++) {
      const [x1, z1, a1] = railPts[i];
      const [x2, z2] = railPts[(i + 1) % 40];
      if (Math.abs(Math.cos(a1)) > 0.9) continue; // leave the crossings open
      const len = Math.hypot(x2 - x1, z2 - z1);
      const seg = new THREE.Mesh(new THREE.CylinderGeometry(0.026, 0.026, len, 8), brassMat);
      seg.position.set((x1 + x2) / 2, 0.44, (z1 + z2) / 2);
      seg.rotation.z = Math.PI / 2;
      seg.rotation.y = -Math.atan2(z2 - z1, x2 - x1);
      df.add(seg);
    }
    df.position.set(-5.12, 0, 0);
    room.add(df);
  }

  // --- Starfield canopy ------------------------------------------------------
  // Two clouds of tiny points suspended over the dance floor at
  // ceiling height - dots, not a surface, so the dollhouse camera
  // still sees the floor through them. They twinkle in the frame
  // loop (opacities driven by applySceneTime + the twinkle phase).
  function starCloud(count, seedStart, size) {
    const pos = new Float32Array(count * 3);
    let seed = seedStart;
    const rnd = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    for (let i = 0; i < count; i++) {
      const a = rnd() * Math.PI * 2;
      const r = Math.sqrt(rnd());
      pos[i * 3] = -5.12 + Math.cos(a) * r * 5.9;
      pos[i * 3 + 1] = 4.14 + rnd() * 0.24;
      pos[i * 3 + 2] = Math.sin(a) * r * 6.7;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    const mat = new THREE.PointsMaterial({
      color: 0xffe9c4, size, transparent: true, opacity: 0.9,
      blending: THREE.AdditiveBlending, depthWrite: false, sizeAttenuation: true,
    });
    const pts = new THREE.Points(geo, mat);
    room.add(pts);
    return mat;
  }
  const starMatA = starCloud(240, 101, 0.055);
  const starMatB = starCloud(160, 307, 0.085);

  // --- Shared furniture builders ---------------------------------------------
  // A velvet club chair: burgundy seat and back, slim brass legs.
  // Local -z is behind the sitter, so rotY 0 faces +z (toward a
  // table placed at +z from the chair) - the house convention.
  function clubChair(x, z, rotY) {
    const g = new THREE.Group();
    g.add(box(0.54, 0.08, 0.52, burgundyMat, 0, 0.46, 0));
    const back = box(0.54, 0.62, 0.08, burgundyMat, 0, 0.8, -0.24);
    back.rotation.x = -0.07;
    g.add(back);
    g.add(box(0.56, 0.05, 0.05, brassDarkMat, 0, 1.12, -0.27, false));
    for (const [lx, lz] of [[-0.23, -0.2], [0.23, -0.2], [-0.23, 0.2], [0.23, 0.2]]) {
      g.add(cyl(0.02, 0.016, 0.44, brassMat, lx, 0.22, lz, 8));
    }
    g.position.set(x, 0, z);
    g.rotation.y = rotY;
    room.add(g);
    return g;
  }
  // A small table lamp: brass stem, amber shade (the glow material).
  function tableLamp(parent, x, y, z) {
    parent.add(cyl(0.05, 0.07, 0.03, brassDarkMat, x, y + 0.015, z, 10));
    parent.add(cyl(0.012, 0.012, 0.16, brassMat, x, y + 0.1, z, 6));
    parent.add(cyl(0.055, 0.075, 0.09, glowAmberMat, x, y + 0.21, z, 10));
  }

  // --- VIP booths (north wall) -------------------------------------------------
  // Six booths from the plan: centers at server x 305, 422, 539,
  // 656, 773, 890. Each: a banquette bench against the wall (server
  // y 18..36), a marble table (y 44..68), two chairs on the open
  // side (y 84) - the server seats sit exactly on these pieces.
  // Walnut dividers between booths give each its alcove.
  for (const sx of [305, 422, 539, 656, 773, 890]) {
    const bx = nightclubToWorld(sx, 0).x;
    const booth = new THREE.Group();
    // Bench: walnut base, burgundy seat cushion and tall back.
    booth.add(box(4.16, 0.42, 0.72, walnutMat, 0, 0.21, -11.32));
    booth.add(box(4.16, 0.13, 0.78, burgundyMat, 0, 0.48, -11.32));
    booth.add(box(4.16, 1.0, 0.16, burgundyMat, 0, 0.95, -11.9));
    booth.add(box(4.16, 0.05, 0.05, brassDarkMat, 0, 1.47, -11.86, false));
    // Marble table + lamp.
    booth.add(box(1.52, 0.06, 0.96, marbleMat, 0, 0.73, -10.16));
    booth.add(box(0.14, 0.7, 0.14, brassDarkMat, 0, 0.36, -10.16));
    booth.add(cyl(0.3, 0.34, 0.05, brassDarkMat, 0, 0.03, -10.16, 14));
    tableLamp(booth, 0, 0.76, -10.16);
    booth.position.x = bx;
    room.add(booth);
    clubChair(bx - 0.45, -9.04, Math.PI);
    clubChair(bx + 0.45, -9.04, Math.PI);
    // Divider panel at the booth's west edge.
    room.add(box(0.09, 1.5, 2.1, walnutMat, bx - 2.08, 0.75, -10.75));
    room.add(box(0.05, 0.05, 2.1, brassDarkMat, bx - 2.08, 1.52, -10.75, false));
  }
  room.add(box(0.09, 1.5, 2.1, walnutMat, 17.68, 0.75, -10.75)); // last divider, east end

  // --- Cocktail tables (the carpet field) ---------------------------------------
  // Eight round 4-tops from the plan, chairs ringed at 31 server px
  // (1.24 units) on the compass points, a votive on each top.
  function cocktailTable(sx, sy) {
    const w = nightclubToWorld(sx, sy);
    const g = new THREE.Group();
    g.add(cyl(0.55, 0.55, 0.06, marbleMat, 0, 0.74, 0, 22));
    g.add(cyl(0.045, 0.045, 0.7, brassMat, 0, 0.37, 0, 10));
    g.add(cyl(0.3, 0.34, 0.05, brassDarkMat, 0, 0.03, 0, 16));
    g.add(cyl(0.045, 0.04, 0.07, glowAmberMat, 0.14, 0.8, 0.08, 10));
    g.add(cyl(0.05, 0.04, 0.1, std(0x8a2f3a, { roughness: 0.4 }), -0.16, 0.82, -0.1, 10)); // a drink, deep red
    g.position.set(w.x, 0, w.z);
    room.add(g);
    clubChair(w.x, w.z - 1.24, 0);
    clubChair(w.x, w.z + 1.24, Math.PI);
    clubChair(w.x - 1.24, w.z, Math.PI / 2);
    clubChair(w.x + 1.24, w.z, -Math.PI / 2);
  }
  for (const [sx, sy] of [[600, 180], [740, 180], [880, 180], [590, 320], [730, 320], [870, 320], [590, 460], [730, 460]]) {
    cocktailTable(sx, sy);
  }

  // --- The Long Bar (south edge) --------------------------------------------------
  // Counter: server x 110..690, y 556..582 -> world x -15.6..7.6,
  // z 9.84..10.88. Cream marble top, burgundy panel front, brass
  // foot rail. Back bar: shelving with bottles and a mirror against
  // the south curb (server y 590..606). Seventeen stools at server
  // y 536, on the plan's x positions.
  {
    const bar = new THREE.Group();
    bar.add(box(23.2, 1.02, 1.04, walnutMat, 0, 0.51, 0));
    bar.add(box(23.5, 0.09, 1.3, marbleMat, 0, 1.06, 0));
    bar.add(box(23.2, 0.07, 1.1, trimMat, 0, 0.04, 0, false));
    // Burgundy front panels with brass dividers.
    for (let i = 0; i < 10; i++) {
      bar.add(box(1.9, 0.78, 0.04, burgundyDeepMat, -10.35 + i * 2.3, 0.52, -0.53, false));
    }
    const rail = cyl(0.028, 0.028, 22.6, brassMat, 0, 0, 0, 10);
    rail.rotation.z = Math.PI / 2;
    rail.position.set(0, 0.28, -0.68);
    bar.add(rail);
    // Bottles and glasses waiting on the top.
    const bottleCols = [0x7a9a4a, 0xc98a2e, 0x8a2f3a, 0x4a7a8a, 0xd9c9a0];
    for (let i = 0; i < 12; i++) {
      const bx2 = -10.6 + i * 1.85;
      bar.add(cyl(0.05, 0.055, 0.3, std(bottleCols[i % 5], { roughness: 0.25 }), bx2, 1.26, 0.28, 8));
      bar.add(cyl(0.016, 0.016, 0.12, std(bottleCols[i % 5], { roughness: 0.25 }), bx2, 1.46, 0.28, 6));
      if (i % 3 === 0) bar.add(cyl(0.055, 0.035, 0.09, std(0xdfe8ea, { roughness: 0.15 }), bx2 + 0.5, 1.15, -0.2, 10));
    }
    bar.position.set(-4, 0, 10.36);
    room.add(bar);
    // Back bar: uprights, three shelves, a mirror band, bottle rows
    // lit from under-shelf glow strips.
    const back = new THREE.Group();
    back.add(box(0.18, 2.3, 0.6, walnutMat, -11.35, 1.15, 0));
    back.add(box(0.18, 2.3, 0.6, walnutMat, 11.35, 1.15, 0));
    back.add(box(23.0, 2.3, 0.08, std(0x4a4038, { roughness: 0.25, metalness: 0.55 }), 0, 1.15, 0.28, false)); // mirror
    for (const sy2 of [0.55, 1.25, 1.95]) {
      back.add(box(22.8, 0.06, 0.5, walnutMat, 0, sy2, 0, false));
      back.add(box(22.8, 0.03, 0.03, glowAmberMat, 0, sy2 - 0.06, -0.2, false));
      for (let i = 0; i < 26; i++) {
        if ((i * 7 + ((sy2 * 10) | 0)) % 5 === 0) continue; // gaps in the rows
        const bx3 = -10.9 + i * 0.87;
        const bc = bottleCols[(i + ((sy2 * 10) | 0)) % 5];
        back.add(cyl(0.05, 0.055, 0.3, std(bc, { roughness: 0.25 }), bx3, sy2 + 0.18, 0, 8));
        back.add(cyl(0.015, 0.015, 0.1, std(bc, { roughness: 0.25 }), bx3, sy2 + 0.38, 0, 6));
      }
    }
    back.add(box(23.0, 0.14, 0.66, walnutMat, 0, 2.36, 0));
    back.position.set(-4, 0, 11.55);
    room.add(back);
    // Pendants over the counter: brass domes on cords, warm bulbs.
    for (let i = 0; i < 8; i++) {
      const px = -14.7 + i * 3.05;
      const cord = cyl(0.012, 0.012, 1.3, trimMat, px, 3.95, 10.3, 6);
      room.add(cord);
      const dome = new THREE.Mesh(new THREE.SphereGeometry(0.21, 16, 10, 0, Math.PI * 2, 0, Math.PI / 2), brassMat);
      dome.position.set(px, 3.3, 10.3);
      dome.castShadow = true;
      room.add(dome);
      const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.07, 10, 8), pendantMat);
      bulb.position.set(px, 3.26, 10.3);
      room.add(bulb);
    }
    // Stools: burgundy round seats on brass stems, at the plan's
    // seventeen server positions.
    for (const sx of [140, 173, 205, 238, 270, 303, 335, 368, 400, 433, 465, 498, 530, 563, 595, 628, 660]) {
      const w = nightclubToWorld(sx, 536);
      const stool = new THREE.Group();
      stool.add(cyl(0.26, 0.26, 0.09, burgundyMat, 0, 0.76, 0, 16));
      stool.add(cyl(0.035, 0.035, 0.72, brassMat, 0, 0.38, 0, 10));
      const ring = new THREE.Mesh(new THREE.TorusGeometry(0.17, 0.016, 6, 20), brassDarkMat);
      ring.rotation.x = Math.PI / 2;
      ring.position.y = 0.26;
      stool.add(ring);
      stool.add(cyl(0.19, 0.23, 0.05, brassDarkMat, 0, 0.03, 0, 14));
      stool.position.set(w.x, 0, w.z);
      room.add(stool);
    }
  }

  // --- Entry vestibule: coat check + entry bench ----------------------------------
  // Coat check (server 892..972, 548..588): a walnut counter with a
  // marble top, a brass rail behind it with coats hanging, and a
  // round brass sign disc - motif only, no lettering.
  {
    const cc = new THREE.Group();
    cc.add(box(3.2, 1.02, 1.35, walnutMat, 0, 0.51, 0));
    cc.add(box(3.4, 0.08, 1.5, marbleMat, 0, 1.06, 0));
    const sign = cyl(0.3, 0.3, 0.04, brassMat, 0, 0, 0, 22);
    sign.rotation.x = Math.PI / 2;
    sign.position.set(0, 0.62, -0.7);
    cc.add(sign);
    cc.add(cyl(0.12, 0.12, 0.03, burgundyDeepMat, 0, 0.62, -0.72, 16));
    cc.position.set(17.28, 0, 10.32);
    room.add(cc);
    // Rail + coats behind the counter.
    const railG = new THREE.Group();
    railG.add(box(0.08, 1.9, 0.08, walnutMat, -1.5, 0.95, 0, false));
    railG.add(box(0.08, 1.9, 0.08, walnutMat, 1.5, 0.95, 0, false));
    const railBar = cyl(0.025, 0.025, 3.1, brassMat, 0, 0, 0, 8);
    railBar.rotation.z = Math.PI / 2;
    railBar.position.y = 1.82;
    railG.add(railBar);
    const coatCols = [0x4a3a52, 0x6a2f35, 0x2e4048, 0x77613a, 0x3a3a3e, 0x5c2e22];
    for (let i = 0; i < 6; i++) {
      const coat = cyl(0.13, 0.2, 0.72, std(coatCols[i], { roughness: 1 }), -1.25 + i * 0.5, 1.42, 0, 8);
      railG.add(coat);
    }
    railG.position.set(17.28, 0, 11.35);
    room.add(railG);
    // Entry bench (server 760..880, 566..584): walnut base, burgundy
    // cushion in three slots, a low back against the curb.
    const bench = new THREE.Group();
    bench.add(box(4.8, 0.4, 0.72, walnutMat, 0, 0.2, 0));
    bench.add(box(4.8, 0.11, 0.76, burgundyMat, 0, 0.45, 0));
    bench.add(box(4.8, 0.55, 0.12, walnutMat, 0, 0.68, 0.36));
    for (const dx of [-0.8, 0.8]) {
      bench.add(box(0.04, 0.12, 0.76, burgundyDeepMat, dx, 0.45, 0, false));
    }
    bench.position.set(12.8, 0, 10.6);
    room.add(bench);
  }

  // Abstract art on the east wall: burgundy grounds, brass arcs and
  // one cream disc in walnut frames - motif only, no lettering.
  {
    const artTex = makeCanvas(256, 320, (c, w, h) => {
      c.fillStyle = "#2a1216";
      c.fillRect(0, 0, w, h);
      c.fillStyle = "#e8dcc4";
      c.beginPath(); c.arc(w * 0.6, h * 0.3, 32, 0, 7); c.fill();
      c.strokeStyle = "rgba(201,162,39,.85)";
      c.lineWidth = 7;
      for (let i = 0; i < 3; i++) {
        c.beginPath();
        c.arc(w * 0.42, h * (0.64 + i * 0.09), 64 - i * 13, Math.PI * 1.05, Math.PI * 1.75);
        c.stroke();
      }
      c.strokeStyle = "rgba(217,79,106,.6)";
      c.lineWidth = 3;
      c.beginPath(); c.moveTo(30, h - 34); c.lineTo(w - 30, h - 34); c.stroke();
    });
    for (const az of [-6.2, -9.4]) {
      const art = new THREE.Mesh(new THREE.PlaneGeometry(1.15, 1.45), std(0xffffff, { map: artTex, roughness: 0.9 }));
      art.rotation.y = -Math.PI / 2;
      art.position.set(HX - 0.06, 2.5, az);
      room.add(art);
      room.add(box(0.05, 1.57, 1.27, trimMat, HX - 0.03, 2.5, az, false));
    }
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
    const parts = buildMuseAvatar(agent, { pulseColor: 0xc9a227 });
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
      const w = nightclubToWorld(a.x || 500, a.y || 310);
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
    color: 0x9e4a54, transparent: true, opacity: 0.5, side: THREE.DoubleSide,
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
    new THREE.MeshBasicMaterial({ color: 0xc9a227, transparent: true, opacity: 0.85, side: THREE.DoubleSide })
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
    const w = nightclubToWorld(serverX, serverY);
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
    const w = nightclubToWorld(serverX, serverY);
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
    new THREE.MeshBasicMaterial({ color: 0xc9a227, transparent: true, opacity: 0.9, side: THREE.DoubleSide })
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
      const w = nightclubToWorld(s.x, s.y);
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
    const w = nightclubToWorld(seat.x, seat.y);
    seatRing.position.set(w.x, 0.58, w.z);
    seatRing.material.color.set(seat.occupiedBy ? 0x8a8d90 : 0xc9a227);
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
      // Warm pools breathe like candlelight.
      const fl = 0.9 + 0.06 * Math.sin(t * 2.1) + 0.04 * Math.sin(t * 5.7);
      for (const wp of warmPools) wp.pl.intensity = wp.int0 * (poolBase / 12) * fl;
      // Starfield twinkle: the two clouds shimmer out of phase.
      starMatA.opacity = starBaseA * (0.72 + 0.28 * Math.sin(t * 1.6));
      starMatB.opacity = starBaseB * (0.72 + 0.28 * Math.sin(t * 1.15 + 2.1));
      // The dance floor's rose ring pulses on a slow beat, and the
      // spot cones sway a few degrees off their fixtures.
      danceRingMat.emissiveIntensity = danceRingBase * (0.85 + 0.15 * Math.sin(t * 2.3));
      conePiano.rotation.z = 0.05 * Math.sin(t * 0.45);
      coneDJ.rotation.z = 0.05 * Math.sin(t * 0.38 + 1.3);
      coneDance.rotation.x = 0.04 * Math.sin(t * 0.3 + 0.6);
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
    // with the Cafe, Tokyo and Lobby views.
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
