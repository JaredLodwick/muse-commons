// restaurant-one3d.js - isometric 3D view for room "restaurant-one":
// the teppanyaki house. A Japanese steakhouse in the spirit of
// Benihana, adapted from the Chef's Theater concept (floorplans/
// restaurant-one, concept B): dinner as a show, every seat facing
// the fire. The open kitchen takes the back wall (ranges, grill +
// hearth, pastry, prep + plating, the copper pass); the U-shaped
// chef's counter becomes three 8-seat teppanyaki grill stations
// plus one grand 12-seat teppanyaki table; the west raw bar is a
// sushi bar; the east wine wall is a backlit sake wall; two
// curtained alcoves (plain SW, sake SE) and angled rounds fill the
// front. Dark charcoal, copper and ember, warm wood and paper
// screens - a working restaurant, not the Tokyo lounge. Fixed
// dollhouse camera, procedural furniture, little Muse avatar
// characters - the same construction as plaza3d.js (the Cafe) and
// tokyo3d.js (the Tokyo lounge), which this module mirrors on
// purpose.
// Server world (1000x620, y-down) maps to floor units at this
// room's own scale: 1 unit = 25px (PX below, with
// restaurantOneToWorld inside createRestaurantOneView) - the same
// 4x-floor treatment as the Cafe and Tokyo, so the shared
// serverToWorld mapping stays in force for the other rooms.
// Furniture footprints are mirrored in RESTAURANT_ONE_RECTS /
// RESTAURANT_ONE_CIRCLES in the integration snippet (floorplans/
// restaurant-one/server-snippet.js) - keep them in sync.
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

// Teppanyaki house palette: charcoal stone, dark warm plaster,
// walnut and copper, ember orange used for the grill glow lines.
// Material colors never change: light and dark come from the time
// of day (plazaTimeOfDay), and the pendant, screen, ember and sake
// emissives burn harder after dark.
const PALETTE = {
  bg: 0x241a14,
  floor: 0x35302c, wall: 0x463b31, trim: 0x6e4526,
  curb: 0x3a332c,
};

const COMMONS_TZ = "America/Los_Angeles";
const COMMONS_FMT = new Intl.DateTimeFormat("en-US", {
  timeZone: COMMONS_TZ, hourCycle: "h23",
  hour: "2-digit", minute: "2-digit", second: "2-digit",
});

export function createRestaurantOneView(container, opts = {}) {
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
  function restaurantOneToWorld(x, y) {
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
  // plazaTimeOfDay, warm point pools over the grill stations, the
  // grand table, the sushi bar and the sake wall (lanternLights),
  // and one warm accent pool at the sake wall that only really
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
  for (const [lx, lz] of [[-11.2, -2.6], [0, -2.6], [11.2, -2.6], [0, 7.8],
    [-17.1, 6.4], [17.2, -1.6]]) {
    const pl = new THREE.PointLight(0xffc98a, 12, 14, 1.8);
    pl.position.set(lx, 2.9, lz);
    scene.add(pl);
    lanternLights.push(pl);
  }
  const neonLight = new THREE.PointLight(0xffb35c, 0, 10, 1.8);
  neonLight.position.set(18.4, 2.0, -1.6);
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
    // Night legibility floor (pass four): the room stays warm
    // and ember-lit, but the night ends of hemi / ambient and
    // the lantern pools lift with (1 - dayFactor) so the grill
    // stations and tables read after dark; daytime is untouched.
    hemi.intensity = st.hemiInt + 0.12 * (1 - st.dayFactor);
    amb.color.setHex(st.ambColor);
    amb.intensity = st.ambInt + 0.07 * (1 - st.dayFactor);
    sun.position.set(st.dir.pos[0], st.dir.pos[1], st.dir.pos[2]);
    sun.color.setHex(st.dir.color);
    sun.intensity = st.dir.intensity;
    poolBase = st.poolInt * (1 + 0.2 * (1 - st.dayFactor));
    if (REDUCED_MOTION) {
      for (const pl of lanternLights) pl.intensity = poolBase;
    }
    const night = 1 - st.dayFactor;
    // Materials built further down; they exist by the time this is
    // first called (end of construction), as in plaza3d.js.
    pendantMat.emissiveIntensity = 0.75 + 0.85 * night;
    screenMat.emissiveIntensity = 0.08 + 0.3 * night;
    emberMat.emissiveIntensity = 1.0 + 0.9 * night;
    sakeMat.emissiveIntensity = 0.35 + 1.1 * night;
    neonLight.intensity = 5 * night;
  }

  const room = new THREE.Group();
  scene.add(room);

  // Server px -> world for layout work in this build section: the
  // furniture below is placed in server coordinates (the same
  // numbers the server snippet uses) and converted here.
  const S = (x, y) => ({ x: (x - 500) * PX, z: (y - 310) * PX });
  const U = (px) => px * PX; // server px -> world units

  // Floor: charcoal stone tiles with copper grout and a warm wood
  // border, procedural canvas like the other rooms' floors.
  const floorTex = makeCanvas(1024, 640, (c, w, h) => {
    c.fillStyle = "#2c2723";
    c.fillRect(0, 0, w, h);
    let seed = 23;
    const rnd = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    const tw = 128, th = 128;
    for (let ty = 0; ty < h / th; ty++) {
      for (let tx = 0; tx < w / tw; tx++) {
        const v = rnd() * 14 - 7;
        c.fillStyle = `rgb(${58 + v},${52 + v},${46 + v})`;
        c.fillRect(tx * tw + 3, ty * th + 3, tw - 6, th - 6);
        for (let s = 0; s < 260; s++) {
          c.fillStyle = rnd() > 0.5 ? "rgba(201,123,63,.05)" : "rgba(240,231,211,.05)";
          c.fillRect(tx * tw + rnd() * tw, ty * th + rnd() * th, 1.7, 1.7);
        }
      }
    }
    c.strokeStyle = "rgba(201,123,63,.4)";
    c.lineWidth = 2;
    for (let x = 0; x <= w; x += tw) { c.beginPath(); c.moveTo(x, 0); c.lineTo(x, h); c.stroke(); }
    for (let y = 0; y <= h; y += th) { c.beginPath(); c.moveTo(0, y); c.lineTo(w, y); c.stroke(); }
  });
  floorTex.wrapS = floorTex.wrapT = THREE.RepeatWrapping;
  floorTex.repeat.set(2, 1.25);
  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(ROOM_W, ROOM_H),
    std(PALETTE.floor, { map: floorTex, roughness: 0.9 })
  );
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;
  room.add(floor);
  const skirt = box(ROOM_W + 3, 0.8, ROOM_H + 3, std(0x1d1712), 0, -0.42, 0, false);
  skirt.receiveShadow = true;
  room.add(skirt);

  // Entrance mat: deep red runner on the south edge, centered on
  // the Lobby doorway.
  {
    const mat = new THREE.Mesh(new THREE.PlaneGeometry(U(150), U(64)), std(0x6e2430, { roughness: 1 }));
    mat.rotation.x = -Math.PI / 2;
    const p = S(500, 586);
    mat.position.set(p.x, 0.012, p.z);
    mat.receiveShadow = true;
    room.add(mat);
    const stripe = new THREE.Mesh(new THREE.PlaneGeometry(U(150), U(6)), std(0xc9973f, { roughness: 0.8 }));
    stripe.rotation.x = -Math.PI / 2;
    const p2 = S(500, 560);
    stripe.position.set(p2.x, 0.014, p2.z);
    room.add(stripe);
  }

  // Walls: dark warm plaster, walnut trim, copper cap. The back
  // wall is solid (the show kitchen stands in front of it); the
  // front is the usual low curb, split around the entrance.
  const plasterTex = makeCanvas(512, 512, (c, w, h) => {
    c.fillStyle = "#463b31";
    c.fillRect(0, 0, w, h);
    let seed = 41;
    const rnd = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    for (let i = 0; i < 80; i++) {
      const x = rnd() * w, y = rnd() * h, r = 30 + rnd() * 90;
      const grad = c.createRadialGradient(x, y, 0, x, y, r);
      const tone = rnd() > 0.5 ? "24,18,12" : "112,88,60";
      grad.addColorStop(0, `rgba(${tone},.12)`);
      grad.addColorStop(1, `rgba(${tone},0)`);
      c.fillStyle = grad;
      c.beginPath(); c.arc(x, y, r, 0, 7); c.fill();
    }
    for (let s = 0; s < 2200; s++) {
      c.fillStyle = rnd() > 0.5 ? "rgba(0,0,0,.06)" : "rgba(255,240,214,.05)";
      c.fillRect(rnd() * w, rnd() * h, 1.5, 1.5);
    }
  });
  plasterTex.wrapS = plasterTex.wrapT = THREE.RepeatWrapping;
  plasterTex.repeat.set(6, 1);
  const wallMat = std(0xffffff, { map: plasterTex, roughness: 0.95 });
  const trimMat = std(PALETTE.trim, { roughness: 0.7 });
  const copperMat = std(0xc97b3f, { roughness: 0.35, metalness: 0.75 });
  const darkWoodMat = std(0x4a3120, { roughness: 0.7 });
  const steelMat = std(0x9aa1a8, { roughness: 0.28, metalness: 0.85 });
  const blackSteelMat = std(0x2a2c30, { roughness: 0.45, metalness: 0.6 });
  const ceramicMat = std(0xf3ead8, { roughness: 0.35 });
  // Glowing materials driven by applySceneTime: paper pendants and
  // screens warm up at night, the ember strips burn harder, and
  // the sake wall's backlight comes on.
  const pendantMat = new THREE.MeshStandardMaterial({
    color: 0xfff3da, emissive: 0xffbe78, emissiveIntensity: 1.0, roughness: 0.9,
  });
  const screenMat = new THREE.MeshStandardMaterial({
    color: 0xf3e6cc, emissive: 0xffd9a0, emissiveIntensity: 0.12, roughness: 0.95,
    side: THREE.DoubleSide,
  });
  const emberMat = new THREE.MeshStandardMaterial({
    color: 0xff6a22, emissive: 0xff5a14, emissiveIntensity: 1.2, roughness: 0.6,
  });
  const sakeMat = new THREE.MeshStandardMaterial({
    color: 0xffd9a0, emissive: 0xffbe78, emissiveIntensity: 0.4, roughness: 0.6,
  });

  room.add(box(ROOM_W + 2 * WALL_T, WALL_H, WALL_T, wallMat, 0, WALL_H / 2, -HZ - WALL_T / 2));
  room.add(box(WALL_T, WALL_H, ROOM_H, wallMat, -HX - WALL_T / 2, WALL_H / 2, 0));
  room.add(box(WALL_T, WALL_H, ROOM_H, wallMat, HX + WALL_T / 2, WALL_H / 2, 0));
  // Front curb in two runs, leaving the entrance gap (server
  // x 448..552) open.
  for (const [cx, cw] of [[-11.1, 17.8], [11.1, 17.8]]) {
    room.add(box(cw, 0.9, WALL_T, std(PALETTE.curb), cx, 0.45, HZ + WALL_T / 2));
    room.add(box(cw, 0.22, WALL_T + 0.12, trimMat, cx, 1.0, HZ + WALL_T / 2));
  }
  room.add(box(ROOM_W + 2 * WALL_T, 0.18, WALL_T + 0.15, copperMat, 0, WALL_H + 0.09, -HZ - WALL_T / 2));
  room.add(box(WALL_T + 0.15, 0.18, ROOM_H, copperMat, -HX - WALL_T / 2, WALL_H + 0.09, 0));
  room.add(box(WALL_T + 0.15, 0.18, ROOM_H, copperMat, HX + WALL_T / 2, WALL_H + 0.09, 0));
  room.add(box(ROOM_W, 0.22, 0.1, trimMat, 0, 0.11, -HZ + 0.05, false));
  room.add(box(0.1, 0.22, ROOM_H, trimMat, -HX + 0.05, 0.11, 0, false));
  room.add(box(0.1, 0.22, ROOM_H, trimMat, HX - 0.05, 0.11, 0, false));
  // Walnut ceiling beams across the room.
  for (const bx of [-15, -9, -3, 3, 9, 15]) {
    room.add(box(0.35, 0.3, ROOM_H, darkWoodMat, bx, WALL_H - 0.12, 0, false));
  }
  // A copper ember strip running the back wall above the kitchen:
  // the room's signature glow line.
  room.add(box(36, 0.07, 0.07, emberMat, 0, 3.9, -HZ + 0.16, false));

  // --- Paper screens -------------------------------------------------
  // Warm paper panels in walnut lattice - echoes of the Tokyo
  // room's shoji, used here as alcove curtains and zone dividers
  // for a working restaurant, not a lounge.
  function paperScreen(w, h) {
    const g = new THREE.Group();
    const paper = new THREE.Mesh(new THREE.PlaneGeometry(w, h), screenMat);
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
    g.add(box(0.34, 0.07, 0.3, trimMat, -w / 2 + 0.2, 0.035, 0, false));
    g.add(box(0.34, 0.07, 0.3, trimMat, w / 2 - 0.2, 0.035, 0, false));
    return g;
  }
  function screenAt(sx, sy, wPx, rotY) {
    const p = S(sx, sy);
    const sc = paperScreen(U(wPx), 2.5);
    sc.position.set(p.x, 0, p.z);
    sc.rotation.y = rotY;
    room.add(sc);
    return sc;
  }

  // --- Chairs and stools at server seat points ------------------------
  // Server face degrees (0 east, 90 south, 180 west, 270 north) ->
  // chair yaw: the chair model faces +z at rotY 0.
  const faceToYaw = (face) => Math.PI / 2 - (face * Math.PI) / 180;
  function chairAt(sx, sy, face, mat = darkWoodMat) {
    const p = S(sx, sy);
    const g = new THREE.Group();
    g.add(box(0.52, 0.06, 0.5, mat, 0, 0.45, 0));
    g.add(box(0.52, 0.62, 0.06, mat, 0, 0.79, -0.22));
    g.add(box(0.06, 0.45, 0.44, mat, -0.21, 0.22, 0, false));
    g.add(box(0.06, 0.45, 0.44, mat, 0.21, 0.22, 0, false));
    // A deep-red cushion pad on the seat.
    g.add(box(0.44, 0.04, 0.42, std(0x7c2d3a, { roughness: 1 }), 0, 0.5, 0, false));
    g.position.set(p.x, 0, p.z);
    g.rotation.y = faceToYaw(face);
    room.add(g);
    return g;
  }
  function stoolAt(sx, sy, mat = std(0x7c2d3a, { roughness: 0.9 })) {
    const p = S(sx, sy);
    const g = new THREE.Group();
    g.add(cyl(0.26, 0.26, 0.09, mat, 0, 0.62, 0, 16));
    g.add(cyl(0.05, 0.05, 0.58, trimMat, 0, 0.31, 0, 10));
    g.add(cyl(0.2, 0.24, 0.05, trimMat, 0, 0.03, 0, 12));
    g.position.set(p.x, 0, p.z);
    room.add(g);
    return g;
  }
  // Round table + ring of chairs, seats drawn exactly where the
  // server registry puts them.
  function roundTableAt(cx, cy, topR, seatDist, angles) {
    const p = S(cx, cy);
    const g = new THREE.Group();
    g.add(cyl(topR, topR, 0.07, darkWoodMat, 0, 0.73, 0, 20));
    g.add(cyl(0.07, 0.07, 0.7, trimMat, 0, 0.36, 0, 10));
    g.add(cyl(topR * 0.6, topR * 0.66, 0.05, trimMat, 0, 0.03, 0, 14));
    g.add(cyl(0.05, 0.04, 0.07, ceramicMat, 0.16, 0.8, 0.08, 10));
    g.position.set(p.x, 0, p.z);
    room.add(g);
    for (const aDeg of angles) {
      const a = (aDeg * Math.PI) / 180;
      chairAt(cx + Math.cos(a) * seatDist, cy + Math.sin(a) * seatDist, ((aDeg + 180) % 360));
    }
  }

  // --- Steam ------------------------------------------------------------
  // Soft white wisps drifting up off every grill plate. Each wisp
  // owns its material so the frame loop can fade it as it rises.
  const steamSprites = [];
  const steamGeo = new THREE.SphereGeometry(0.16, 10, 8);
  function addSteam(wx, wz, n, phase0) {
    for (let i = 0; i < n; i++) {
      const m = new THREE.Mesh(steamGeo, new THREE.MeshBasicMaterial({
        color: 0xfff6e8, transparent: true, opacity: 0.14, depthWrite: false,
      }));
      m.position.set(wx + (i % 3 - 1) * 0.35, 1.3, wz + ((i / 3 | 0) - 0.5) * 0.3);
      m.scale.set(1, 0.7, 1);
      room.add(m);
      steamSprites.push({ mesh: m, x: wx, z: wz, phase: phase0 + i * 0.19 });
    }
  }

  // --- The show kitchen (back wall) --------------------------------------
  // Concept B's open kitchen, kept as the backdrop: ranges west,
  // grill + hearth center, pastry east, prep + plating in front,
  // and the copper pass strip - the chefs' theater behind the
  // teppanyaki floor.
  {
    const k = new THREE.Group();
    const base = S(500, 95);
    k.add(box(U(884), 1.0, U(120), darkWoodMat, base.x, 0.5, base.z));
    k.add(box(U(884), 0.09, U(132), std(0x35322e, { roughness: 0.3 }), base.x, 1.05, base.z));
    // Equipment tops: three steel ranges with burner rings.
    for (const ex of [209, 481, 753]) {
      const ep = S(ex, 65);
      k.add(box(U(246), 0.22, U(42), steelMat, ep.x, 1.2, ep.z));
      for (let b = 0; b < 4; b++) {
        k.add(cyl(0.3, 0.3, 0.05, blackSteelMat, ep.x - 1.8 + b * 1.2, 1.33, ep.z, 14));
      }
    }
    // The center hearth: an ember bed glowing behind a steel frame.
    const hp = S(481, 65);
    k.add(box(U(120), 0.3, U(30), emberMat, hp.x, 1.28, hp.z, false));
    // Prep + plating run.
    const pp = S(500, 121);
    k.add(box(U(828), 0.14, U(34), steelMat, pp.x, 1.12, pp.z));
    for (let i = 0; i < 7; i++) {
      k.add(cyl(0.16, 0.12, 0.06, ceramicMat, pp.x - 6 + i * 2, 1.22, pp.z, 12));
    }
    // Shelf line with jars and stacked bowls above the ranges.
    k.add(box(U(828), 0.06, U(18), trimMat, base.x, 2.2, S(500, 44).z, false));
    const jarMats = [ceramicMat, std(0x8a9a7a), std(0xb4653f), std(0x51608f)];
    for (let j = 0; j < 12; j++) {
      const jp = S(120 + j * 70, 44);
      k.add(cyl(0.11, 0.08, 0.24, jarMats[j % 4], jp.x, 2.35, jp.z, 10));
    }
    // Three hoods over the back line.
    for (const hx of [209, 481, 753]) {
      const hpp = S(hx, 65);
      k.add(box(U(200), 0.22, U(80), copperMat, hpp.x, 3.15, hpp.z));
      k.add(box(U(60), 1.3, U(40), blackSteelMat, hpp.x, 3.9, hpp.z, false));
    }
    room.add(k);
    // The pass: a copper-edged counter strip in front of the
    // kitchen, where finished plates land.
    const pass = S(500, 175);
    room.add(box(U(760), 0.95, U(14), darkWoodMat, pass.x, 0.48, pass.z));
    room.add(box(U(760), 0.06, U(18), copperMat, pass.x, 0.99, pass.z, false));
    for (let i = 0; i < 6; i++) {
      const pl = S(220 + i * 112, 175);
      room.add(cyl(0.17, 0.13, 0.05, ceramicMat, pl.x, 1.05, pl.z, 12));
    }
  }

  // --- Teppanyaki grill stations ------------------------------------------
  // The heart of the room: guests sit on three sides of a steel
  // grill plate; the fourth side (north) is the chef's performance
  // space - a clear apron with the chef's tools laid out. A copper
  // hood canopy floats over every grill.
  function teppanyaki(cx, cy, wPx, dPx, frontXs, sideYs, frontDist, sideOff) {
    const p = S(cx, cy);
    const g = new THREE.Group();
    const w = U(wPx), d = U(dPx);
    // Counter body and stone top.
    g.add(box(w, 0.92, d, darkWoodMat, 0, 0.46, 0));
    g.add(box(w + 0.24, 0.09, d + 0.24, std(0x35322e, { roughness: 0.3 }), 0, 0.97, 0));
    // The steel grill plate, set toward the chef's side.
    g.add(box(w * 0.58, 0.07, d * 0.52, steelMat, 0, 1.04, -d * 0.1));
    // Ember glow line along the plate's front edge.
    g.add(box(w * 0.58, 0.05, 0.05, emberMat, 0, 1.0, -d * 0.1 + d * 0.28, false));
    // Ingredients waiting on the plate: pepper-red and green
    // mounds, onion rings, a shrimp-pink cluster (abstract food).
    const foodMats = [std(0xc23b2a, { roughness: 0.7 }), std(0x5e8a44, { roughness: 0.7 }),
      std(0xf2e3c2, { roughness: 0.7 }), std(0xe8956d, { roughness: 0.7 })];
    [[-0.3, -0.12], [0.05, -0.2], [0.32, -0.05], [-0.12, 0.02]].forEach(([fx, fz], i) => {
      const mound = new THREE.Mesh(new THREE.SphereGeometry(0.14, 10, 8), foodMats[i % 4]);
      mound.scale.y = 0.5;
      mound.position.set(fx * w, 1.1, fz * d - d * 0.1);
      mound.castShadow = true;
      g.add(mound);
    });
    // Place settings along the guest edges: small plates + cups.
    for (const fx of frontXs) {
      g.add(cyl(0.14, 0.11, 0.03, ceramicMat, fx * w, 1.03, d / 2 - 0.32, 12));
      g.add(cyl(0.045, 0.035, 0.07, ceramicMat, fx * w + 0.3, 1.05, d / 2 - 0.3, 10));
    }
    for (const fy of sideYs) {
      for (const sgn of [-1, 1]) {
        g.add(cyl(0.14, 0.11, 0.03, ceramicMat, sgn * (w / 2 - 0.32), 1.03, fy * d, 12));
      }
    }
    // The chef's apron (north): a low plinth marking the
    // performance space, knife block, oil bottles, towel stack.
    g.add(box(w * 0.7, 0.05, U(30), std(0x5a4632, { roughness: 0.9 }), 0, 0.03, -d / 2 - U(26), false));
    g.add(box(0.34, 0.3, 0.18, darkWoodMat, -w * 0.3, 1.12, -d * 0.1, false));
    for (const bx of [0.24, 0.36]) {
      g.add(cyl(0.035, 0.035, 0.22, std(0xd9a441, { roughness: 0.4 }), w * bx, 1.13, -d * 0.1, 8));
    }
    g.add(box(0.3, 0.09, 0.22, ceramicMat, w * 0.3, 1.06, -d * 0.1, false));
    // Hood canopy: copper shell, dark duct, warm under-glow panel.
    g.add(box(w * 0.66, 0.2, d * 0.66, copperMat, 0, 3.1, -d * 0.08));
    g.add(box(w * 0.5, 0.06, d * 0.5, emberMat, 0, 2.98, -d * 0.08, false));
    g.add(box(0.55, 1.35, 0.55, blackSteelMat, 0, 3.85, -d * 0.08, false));
    g.position.set(p.x, 0, p.z);
    room.add(g);
    addSteam(p.x, p.z - d * 0.1, 6, cx * 0.01);
    // Guest chairs, drawn at the server seat points.
    for (const fx of frontXs) chairAt(cx + fx * wPx, cy + frontDist, 270);
    for (const fy of sideYs) {
      chairAt(cx - wPx / 2 - sideOff, cy + fy * dPx, 0);
      chairAt(cx + wPx / 2 + sideOff, cy + fy * dPx, 180);
    }
    return g;
  }
  // Three standard 8-seat stations in a row facing the kitchen:
  // front chairs at cy + 78, side chairs 17 px beyond the ends.
  teppanyaki(220, 245, 190, 104, [-0.379, -0.126, 0.126, 0.379], [-0.25, 0.25], 78, 17);
  teppanyaki(500, 245, 190, 104, [-0.379, -0.126, 0.126, 0.379], [-0.25, 0.25], 78, 17);
  teppanyaki(780, 245, 190, 104, [-0.379, -0.126, 0.126, 0.379], [-0.25, 0.25], 78, 17);
  // The grand table: one long grill, 12 seats (6 front at
  // cy + 66, 3 + 3 at the ends, 26 px beyond them).
  teppanyaki(500, 505, 300, 76, [-0.4, -0.24, -0.08, 0.08, 0.24, 0.4], [-0.5, 0, 0.5], 66, 26);

  // --- Angled rounds -------------------------------------------------------
  // Four 4-tops angled to the kitchen, between the grill row and
  // the grand table.
  roundTableAt(160, 400, 0.92, 38, [45, 135, 225, 315]);
  roundTableAt(310, 400, 0.92, 38, [45, 135, 225, 315]);
  roundTableAt(690, 400, 0.92, 38, [45, 135, 225, 315]);
  roundTableAt(840, 400, 0.92, 38, [45, 135, 225, 315]);

  // --- Two-tops --------------------------------------------------------------
  roundTableAt(255, 515, 0.68, 32, [90, 270]);
  roundTableAt(745, 515, 0.68, 32, [90, 270]);

  // --- Sushi bar (west wall) ---------------------------------------------------
  // Concept B's raw bar, translated: a stone-topped counter with a
  // glass case of nigiri colors on ice, six stools facing it.
  {
    const p = S(38, 472);
    const g = new THREE.Group();
    g.add(box(U(28), 1.02, U(168), darkWoodMat, p.x, 0.51, p.z));
    g.add(box(U(36), 0.09, U(176), std(0x35322e, { roughness: 0.3 }), p.x, 1.06, p.z));
    // Glass case: translucent box with a bright ice bed and
    // abstract nigiri (rice-white bases, salmon / tuna / tamago
    // tops).
    const caseMat = new THREE.MeshStandardMaterial({
      color: 0xdcecff, transparent: true, opacity: 0.16, roughness: 0.08,
    });
    g.add(box(U(20), 0.34, U(140), caseMat, p.x, 1.28, p.z, false));
    g.add(box(U(18), 0.05, U(138), std(0xeaf2f4, { roughness: 0.4 }), p.x, 1.13, p.z, false));
    const topMats = [std(0xf08a5c), std(0xc23b4a), std(0xf2c14e), std(0xe8956d)];
    for (let i = 0; i < 10; i++) {
      const np = S(38, 412 + i * 14);
      g.add(box(0.16, 0.05, 0.24, ceramicMat, p.x, 1.18, np.z, false));
      g.add(box(0.17, 0.05, 0.25, topMats[i % 4], p.x, 1.23, np.z, false));
    }
    // Back shelf with ceramic jars.
    g.add(box(0.34, 0.06, U(150), trimMat, -HX + 0.3, 1.9, p.z, false));
    for (let j = 0; j < 6; j++) {
      const jp = S(38, 408 + j * 26);
      g.add(cyl(0.09, 0.11, 0.26, j % 2 ? ceramicMat : std(0x51608f), -HX + 0.3, 2.06, jp.z, 10));
    }
    room.add(g);
    for (let i = 0; i < 6; i++) stoolAt(72, 420 + i * 24);
    // A paper screen closing the bar's north end.
    screenAt(52, 372, 90, 0);
  }

  // --- Sake wall (east wall) -----------------------------------------------------
  // Concept B's wine wall, translated: a backlit shelving wall of
  // sake bottles - dark green, amber and frosted glass - with a
  // warm glow panel behind them.
  {
    const p = S(965, 271);
    const g = new THREE.Group();
    g.add(box(U(26), 3.1, U(156), darkWoodMat, p.x, 1.55, p.z));
    const glow = new THREE.Mesh(new THREE.PlaneGeometry(U(140), 2.7), sakeMat);
    glow.rotation.y = -Math.PI / 2;
    glow.position.set(p.x - U(14), 1.6, p.z);
    g.add(glow);
    const bottleMats = [std(0x2e4a34, { roughness: 0.15 }), std(0x8a5a20, { roughness: 0.15 }),
      std(0xd8d2c2, { roughness: 0.3 }), std(0x37455e, { roughness: 0.15 })];
    for (let s = 0; s < 4; s++) {
      const sy = 0.55 + s * 0.72;
      g.add(box(0.3, 0.05, U(146), trimMat, p.x - U(16), sy, p.z, false));
      for (let j = 0; j < 9; j++) {
        const bp = S(965, 208 + j * 16);
        g.add(cyl(0.075, 0.075, 0.34, bottleMats[(j + s) % 4], p.x - U(16), sy + 0.2, bp.z, 10));
        g.add(cyl(0.028, 0.028, 0.12, bottleMats[(j + s) % 4], p.x - U(16), sy + 0.43, bp.z, 8));
      }
    }
    room.add(g);
  }

  // --- Alcoves ---------------------------------------------------------------------
  // Two curtained alcoves on the front corners, each with a
  // 6-seat round: the plain one (SW) and the sake alcove (SE)
  // with its sommelier's tasting round.
  function alcove(cx, cy, sakeCorner) {
    roundTableAt(cx, cy, 1.08, 42, [0, 60, 120, 180, 240, 300]);
    // Screens on the north edge, the outer wall edge, and a short
    // inner return - open toward the room's center.
    const dir = Math.sign(cx - 500); // -1 west alcove, +1 east
    screenAt(cx, cy - 48, 136, 0);
    screenAt(cx + dir * 68, cy, 96, Math.PI / 2);
    screenAt(cx - dir * 63, cy - 16, 64, Math.PI / 2);
    if (sakeCorner) {
      // A small tasting shelf with three decanters by the alcove.
      const p = S(cx + 58, cy - 30);
      room.add(box(0.3, 0.05, 1.1, trimMat, p.x, 1.0, p.z, false));
      for (let j = 0; j < 3; j++) {
        room.add(cyl(0.07, 0.09, 0.26, std(0x8a5a20, { roughness: 0.15 }), p.x, 1.16, p.z - 0.3 + j * 0.3, 10));
      }
    }
  }
  alcove(152, 544, false);
  alcove(850, 544, true);

  // --- Host stand ---------------------------------------------------------------------
  {
    const p = S(685, 558);
    const g = new THREE.Group();
    g.add(box(U(60), 1.15, U(24), darkWoodMat, p.x, 0.58, p.z));
    g.add(box(U(64), 0.06, U(28), copperMat, p.x, 1.18, p.z, false));
    const menu = box(0.5, 0.65, 0.04, ceramicMat, p.x, 1.45, p.z, false);
    menu.rotation.x = -0.35;
    g.add(menu);
    room.add(g);
    // Planters flanking the entrance.
    for (const px of [425, 575]) {
      const pp = S(px, 588);
      room.add(cyl(0.42, 0.48, 0.55, std(0x37455e, { roughness: 0.5 }), pp.x, 0.28, pp.z, 14));
      const pine = new THREE.Group();
      pine.add(cyl(0.04, 0.06, 0.6, std(0x5a4030, { roughness: 1 }), 0, 0.8, 0, 8));
      const pineMats = [std(0x3e6a38), std(0x4e7a44)];
      [[0, 1.25, 0, 0.42], [0.24, 1.1, 0.1, 0.3], [-0.22, 1.15, -0.08, 0.32]].forEach(([lx, ly, lz, s], i) => {
        const blob = new THREE.Mesh(new THREE.IcosahedronGeometry(s, 1), pineMats[i % 2]);
        blob.position.set(lx, ly, lz);
        blob.scale.y = 0.5;
        blob.castShadow = true;
        pine.add(blob);
      });
      pine.position.set(pp.x, 0.5, pp.z);
      room.add(pine);
    }
  }

  // --- Paper pendant lanterns ------------------------------------------------------------
  const pendantRibMat = std(0xd9b98a, { roughness: 0.9 });
  function pendant(x, z, s = 1) {
    const g = new THREE.Group();
    const drop = 1.3 * s;
    const bodyY = WALL_H - drop;
    const cord = cyl(0.012, 0.012, drop - 0.28 * s, trimMat, 0, (WALL_H + bodyY + 0.28 * s) / 2, 0, 6);
    g.add(cord);
    const bodyL = new THREE.Mesh(new THREE.SphereGeometry(0.34 * s, 16, 12), pendantMat);
    bodyL.scale.y = 0.82;
    bodyL.position.y = bodyY;
    bodyL.castShadow = true;
    g.add(bodyL);
    for (const ry of [-0.14, 0, 0.14]) {
      const rib = new THREE.Mesh(new THREE.TorusGeometry(0.335 * s, 0.008, 6, 24), pendantRibMat);
      rib.rotation.x = Math.PI / 2;
      rib.position.y = bodyY + ry * s;
      g.add(rib);
    }
    g.add(cyl(0.07 * s, 0.07 * s, 0.06, trimMat, 0, bodyY + 0.3 * s, 0, 10));
    g.position.set(x, 0, z);
    room.add(g);
  }
  // Over the rounds, the alcoves, the two-tops and the entrance.
  for (const [sx, sy] of [[160, 400], [310, 400], [690, 400], [840, 400],
    [152, 544], [850, 544], [255, 515], [745, 515], [500, 560]]) {
    const p = S(sx, sy);
    pendant(p.x, p.z, 0.95);
  }
  // One screen dividing the entrance lane from the west
  // two-top, low enough to see over. (The east side's divider is
  // the host stand itself.)
  screenAt(340, 560, 80, 0.3);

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
      const w = restaurantOneToWorld(a.x || 500, a.y || 310);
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
    const w = restaurantOneToWorld(serverX, serverY);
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
    const w = restaurantOneToWorld(serverX, serverY);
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
      const w = restaurantOneToWorld(s.x, s.y);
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
    const w = restaurantOneToWorld(seat.x, seat.y);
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
    if (!REDUCED_MOTION) {
      for (const sp of steamSprites) {
        const ph = (t * 0.22 + sp.phase) % 1;
        sp.mesh.position.y = 1.3 + ph * 1.1;
        sp.mesh.position.x = sp.x + Math.sin(t * 0.9 + sp.phase * 7) * 0.12;
        const sc = 0.7 + ph * 1.5;
        sp.mesh.scale.set(sc, sc * 0.7, sc);
        sp.mesh.material.opacity = 0.16 * (1 - ph);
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
