// pool-deck3d.js - isometric 3D Pool Deck view (room "pool-deck").
// The Lagoon: a freeform tropical lagoon winds through the west and
// center of the room - three overlapping water circles and a
// connector, a palm island reached by a little wooden bridge, a
// beach-entry shallows with a swim-up juice bar, a grotto hot tub
// under a rock wall and waterfall in the NW corner, coral cabanas
// and lounger rows on the south shore, and an east deck with a
// round table and lounger pairs by the entrance from the Lobby.
// The deck sits on the hotel's top floor: north and east are
// open sky over a low parapet, and the west edge is the tower's
// own exterior wall climbing out of frame. Fixed dollhouse
// camera, procedural furniture, little Muse avatar characters -
// the same construction as plaza3d.js (the Cafe) and tokyo3d.js
// (the Tokyo lounge), which this module mirrors on purpose.
// Server world (1000x620, y-down) maps to floor units at this
// room's own scale: 1 unit = 25px (PX below, with poolDeckToWorld
// inside createPoolDeckView) - the same 4x-floor treatment as the
// Cafe and Tokyo, so the shared serverToWorld mapping stays in
// force for the other rooms.
// Furniture footprints are mirrored in POOL_DECK_RECTS /
// POOL_DECK_CIRCLES in server/lobby.js (world size x 25) - keep
// them in sync.
import * as THREE from "./three.module.min.js";
import { plazaTimeOfDay } from "./plaza3d.js";
import { attachGestures, GESTURE_YAW_MAX, wrapAngleDelta } from "./plaza3d.js";
import { buildMuseAvatar, animateMuseRig, applyMuseColor, MUSE_PILL_Y, MUSE_ANCHOR_Y } from "./plaza3d.js";

const PX = 1 / 25; // server px -> world units (Pool Deck's own scale)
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

// Pool Deck palette: warm sand and stone, teak, coral, and lagoon
// aqua. Material colors never change: light and dark come from the
// time of day (plazaTimeOfDay), and the aqua accents and underwater
// lights burn harder after dark.
const PALETTE = {
  bg: 0xd7e8e2,
  floor: 0xe9dcbc, wall: 0xf6efdd, trim: 0x4a3423,
  teak: 0x6b4a2f, coral: 0xe07856, coralDeep: 0xc85a3a,
  aqua: 0x1f8fa8, aquaDeep: 0x14707f,
  sand: 0xe0cda1, curb: 0x5d5240,
};

const COMMONS_TZ = "America/Los_Angeles";
const COMMONS_FMT = new Intl.DateTimeFormat("en-US", {
  timeZone: COMMONS_TZ, hourCycle: "h23",
  hour: "2-digit", minute: "2-digit", second: "2-digit",
});

export function createPoolDeckView(container, opts = {}) {
  const onAgentClick = opts.onAgentClick || (() => {});
  const onBackgroundTap = opts.onBackgroundTap || (() => {});
  const onFloor = opts.onFloor || (() => {});
  const walkTap = opts.walkTap || (() => false);
  // Seat system: the app answers a free seat's tap (true = it sent
  // the sit action for the viewer's muse).
  const onSeatTap = opts.onSeatTap || (() => false);
  const selfName = opts.selfName || (() => null);
  // Server (x, y-down) -> Pool Deck world (x, z) at this room's own
  // render scale (PX): the room is 4x the floor area of the shared
  // 50px/unit mapping, which stays in force for every other room
  // view.
  function poolDeckToWorld(x, y) {
    return { x: (x - 500) * PX, z: (y - 310) * PX };
  }
  // opts.theme is accepted for compatibility but deliberately
  // unused: the scene's colors come from the time of day alone,
  // like the Cafe, Tokyo and the Lobby.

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
    // screen height (the deeper floor's projected span plus the
    // back wall's height) - the Cafe's framing numbers.
    return Math.max(43.5 / 2 / tanH, 27 / 2 / tanV) * 1.03;
  }

  // Lights: hemisphere + ambient fill, the sun/moon directional
  // from plazaTimeOfDay, warm point pools under the rattan
  // pendants, and one faint aqua pool by the juice bar that only
  // really reads at night.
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
  for (const [lx, lz] of [[6.4, 3.9], [0.9, 9.2], [6.5, 9.2], [12.1, 9.2],
    [13.5, -0.2], [-16.3, -4.9], [4.5, 0.4], [-6.8, -4.9]]) {
    const pl = new THREE.PointLight(0xffc98a, 12, 14, 1.8);
    pl.position.set(lx, 2.9, lz);
    scene.add(pl);
    lanternLights.push(pl);
  }
  const aquaLight = new THREE.PointLight(0x53d8e6, 0, 9, 1.8);
  aquaLight.position.set(6.4, 1.6, 3.4);
  scene.add(aquaLight);
  // City glow: two warm uplights just past the north and east
  // parapets, dark by day, that wash the deck edge amber at night
  // - the city below lighting its own roof.
  const cityGlowN = new THREE.PointLight(0xff9a4d, 0, 38, 1.7);
  cityGlowN.position.set(0, 1.0, -HZ - 4.5);
  scene.add(cityGlowN);
  const cityGlowE = new THREE.PointLight(0xff9a4d, 0, 38, 1.7);
  cityGlowE.position.set(HX + 4.5, 1.0, 0);
  scene.add(cityGlowE);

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
  // Sky and glow follow Commons time (Pacific) through the pure
  // plazaTimeOfDay() function. This deck is OUTDOORS, so the
  // shared cycle's interior light levels get an open-air boost:
  // full daylight and a strong sun by day; at night a real
  // moonlight key, warm city glow off the parapets, and the
  // pendants and underwater lights on top - dimmer than day,
  // never murky.
  let poolBase = 12; // pendant pool intensity from the current sky state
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
    // Open-air boost over the shared interior levels (see the
    // note above): brighter sky bounce and fill around the clock,
    // a stronger sun by day, and a moon key at night that still
    // throws readable shadows.
    hemi.intensity = st.hemiInt * 1.3 + 0.1;
    amb.color.setHex(st.ambColor);
    amb.intensity = st.ambInt * 1.35 + 0.06;
    sun.position.set(st.dir.pos[0], st.dir.pos[1], st.dir.pos[2]);
    sun.color.setHex(st.dir.color);
    const night = 1 - st.dayFactor;
    sun.intensity = st.dir.intensity * (1.35 + 0.6 * night);
    renderer.toneMappingExposure = 1.08 + 0.08 * st.dayFactor;
    poolBase = st.poolInt;
    if (REDUCED_MOTION) {
      for (const pl of lanternLights) pl.intensity = poolBase;
    }
    // Materials built further down; they exist by the time this is
    // first called (end of construction), as in plaza3d.js.
    skyN.day.opacity = st.dayFactor;
    skyN.night.opacity = night;
    skyE.day.opacity = st.dayFactor;
    skyE.night.opacity = night;
    facadeMat.emissiveIntensity = 1.15 * night;
    cityGlowN.intensity = 34 * night;
    cityGlowE.intensity = 34 * night;
    lanternMat.emissiveIntensity = 0.75 + 0.85 * night;
    neonAquaMat.emissiveIntensity = 0.35 + 2.1 * night;
    poolGlowMat.emissiveIntensity = 0.25 + 2.4 * night;
    aquaLight.intensity = 5 * night;
  }

  const room = new THREE.Group();
  scene.add(room);

  // Floor: warm sandstone tiles from a procedural canvas texture -
  // per-tile value jitter, fine grout lines, speckle.
  const floorTex = makeCanvas(1024, 640, (c, w, h) => {
    c.fillStyle = "#c9b489";
    c.fillRect(0, 0, w, h);
    let seed = 13;
    const rnd = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    const tw = 256, th = 160;
    for (let ty = 0; ty < h / th; ty++) {
      for (let tx = 0; tx < w / tw; tx++) {
        const v = rnd() * 14 - 7;
        c.fillStyle = `rgb(${233 + v},${220 + v},${188 + v})`;
        c.fillRect(tx * tw + 3, ty * th + 3, tw - 6, th - 6);
        for (let s = 0; s < 260; s++) {
          c.fillStyle = rnd() > 0.5 ? "rgba(150,128,84,.10)" : "rgba(255,252,244,.10)";
          c.fillRect(tx * tw + rnd() * tw, ty * th + rnd() * th, 1.7, 1.7);
        }
      }
    }
  });
  floorTex.wrapS = floorTex.wrapT = THREE.RepeatWrapping;
  floorTex.repeat.set(2, 2);
  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(ROOM_W, ROOM_H),
    std(PALETTE.floor, { map: floorTex, roughness: 0.95 })
  );
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;
  room.add(floor);
  // Ground skirt under the dollhouse cutout.
  const skirt = box(ROOM_W + 3, 0.8, ROOM_H + 3, std(PALETTE.curb), 0, -0.42, 0, false);
  skirt.receiveShadow = true;
  room.add(skirt);

  // Shared procedural textures: teak grain (bridge, bar, cabana
  // posts), dry sand (lagoon rim, island), and grotto rock.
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
  const trimMat = std(PALETTE.trim, { roughness: 0.75 });
  const ceramicMat = std(0xf3ead8, { roughness: 0.35 });

  const sandTex = makeCanvas(512, 512, (c, w, h) => {
    c.fillStyle = "#e6d3a3";
    c.fillRect(0, 0, w, h);
    let seed = 41;
    const rnd = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    for (let i = 0; i < 70; i++) {
      const x = rnd() * w, y = rnd() * h, r = 24 + rnd() * 80;
      const grad = c.createRadialGradient(x, y, 0, x, y, r);
      const tone = rnd() > 0.5 ? "203,178,128" : "246,236,205";
      grad.addColorStop(0, `rgba(${tone},.12)`);
      grad.addColorStop(1, `rgba(${tone},0)`);
      c.fillStyle = grad;
      c.beginPath(); c.arc(x, y, r, 0, 7); c.fill();
    }
    for (let s = 0; s < 5200; s++) {
      c.fillStyle = rnd() > 0.5 ? "rgba(160,134,86,.14)" : "rgba(255,252,240,.13)";
      c.fillRect(rnd() * w, rnd() * h, 1.6, 1.6);
    }
  });
  sandTex.wrapS = sandTex.wrapT = THREE.RepeatWrapping;
  sandTex.repeat.set(0.35, 0.35);
  const sandMat = std(PALETTE.sand, { map: sandTex, roughness: 1 });

  const rockTex = makeCanvas(256, 256, (c, w, h) => {
    c.fillStyle = "#7d7264";
    c.fillRect(0, 0, w, h);
    let seed = 59;
    const rnd = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    for (let i = 0; i < 120; i++) {
      const x = rnd() * w, y = rnd() * h, r = 10 + rnd() * 42;
      const grad = c.createRadialGradient(x, y, 0, x, y, r);
      const tone = rnd() > 0.5 ? "96,86,72" : "168,156,138";
      grad.addColorStop(0, `rgba(${tone},.20)`);
      grad.addColorStop(1, `rgba(${tone},0)`);
      c.fillStyle = grad;
      c.beginPath(); c.arc(x, y, r, 0, 7); c.fill();
    }
    for (let s = 0; s < 1500; s++) {
      c.fillStyle = rnd() > 0.5 ? "rgba(60,52,40,.14)" : "rgba(230,222,204,.10)";
      c.fillRect(rnd() * w, rnd() * h, 1.6, 1.6);
    }
  });
  rockTex.wrapS = rockTex.wrapT = THREE.RepeatWrapping;
  const rockMat = std(0xffffff, { map: rockTex, roughness: 1 });

  // --- The lagoon ------------------------------------------------------
  // Freeform water built exactly like the server's collision model:
  // three circles and a rounded connector rect (server px: circles
  // at (290,290) r165, (480,215) r115, (490,378) r100, rect
  // 270,190-530,410), drawn a touch larger for the sand rim. Shapes
  // are built in (x, -z) so a rotateX(-90 deg) lays them flat with
  // the normal up; ShapeGeometry UVs are world coords, so the
  // caustics texture tiles consistently across every shape and can
  // scroll in the frame loop.
  function circleShape(cx, cz, r) {
    const s = new THREE.Shape();
    s.absarc(cx, -cz, r, 0, Math.PI * 2, false);
    return s;
  }
  function roundedRectShape(cx, cz, w, d, r) {
    const x = cx - w / 2, y = -cz - d / 2;
    const s = new THREE.Shape();
    s.moveTo(x + r, y);
    s.lineTo(x + w - r, y);
    s.absarc(x + w - r, y + r, r, -Math.PI / 2, 0, false);
    s.lineTo(x + w, y + d - r);
    s.absarc(x + w - r, y + d - r, r, 0, Math.PI / 2, false);
    s.lineTo(x + r, y + d);
    s.absarc(x + r, y + d - r, r, Math.PI / 2, Math.PI, false);
    s.lineTo(x, y + r);
    s.absarc(x + r, y + r, r, Math.PI, Math.PI * 1.5, false);
    return s;
  }
  function flatShape(shape, mat, y) {
    const geo = new THREE.ShapeGeometry(shape, 24);
    geo.rotateX(-Math.PI / 2);
    const m = new THREE.Mesh(geo, mat);
    m.position.y = y;
    m.receiveShadow = true;
    room.add(m);
    return m;
  }
  // [cx, cz, r] in world units, from the server circles above.
  const LAGOON_CIRCLES = [[-8.4, -0.8, 6.6], [-0.8, -3.8, 4.6], [-0.4, 2.72, 4.0]];
  const LAGOON_RECT = { cx: -4.0, cz: -0.4, w: 10.4, d: 8.8, r: 1.44 };
  // Sand rim: the water shapes grown by 0.32 (8 server px).
  LAGOON_CIRCLES.forEach(([cx, cz, r], i) => {
    flatShape(circleShape(cx, cz, r + 0.32), sandMat, 0.02 + i * 0.003);
  });
  flatShape(
    roundedRectShape(LAGOON_RECT.cx, LAGOON_RECT.cz, LAGOON_RECT.w + 0.64, LAGOON_RECT.d + 0.64, LAGOON_RECT.r + 0.3),
    sandMat, 0.029
  );
  // Deep water: one still, dark teal layer - the lagoon's depth.
  const deepWaterMat = std(0x146b7d, { roughness: 0.18, metalness: 0.1 });
  LAGOON_CIRCLES.forEach(([cx, cz, r], i) => {
    flatShape(circleShape(cx, cz, r), deepWaterMat, 0.055 + i * 0.003);
  });
  flatShape(
    roundedRectShape(LAGOON_RECT.cx, LAGOON_RECT.cz, LAGOON_RECT.w, LAGOON_RECT.d, LAGOON_RECT.r),
    deepWaterMat, 0.064
  );
  // Caustics: two translucent sparkle layers scrolling slowly in
  // opposite directions over the deep water (frame loop).
  function causticsTexture(seedStart, tone) {
    const tex = makeCanvas(512, 512, (c, w, h) => {
      c.clearRect(0, 0, w, h);
      let seed = seedStart;
      const rnd = () => {
        seed = (seed * 16807) % 2147483647;
        return seed / 2147483647;
      };
      c.strokeStyle = tone;
      for (let i = 0; i < 90; i++) {
        const x = rnd() * w, y = rnd() * h, r = 8 + rnd() * 30;
        c.lineWidth = 1 + rnd() * 1.6;
        c.globalAlpha = 0.05 + rnd() * 0.1;
        c.beginPath();
        c.arc(x, y, r, rnd() * 3, rnd() * 2 + 1.2);
        c.stroke();
      }
      c.globalAlpha = 1;
      for (let s = 0; s < 260; s++) {
        c.fillStyle = tone;
        c.globalAlpha = 0.05 + rnd() * 0.12;
        c.fillRect(rnd() * w, rnd() * h, 2.2, 2.2);
      }
      c.globalAlpha = 1;
    });
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(0.32, 0.32);
    return tex;
  }
  const causticTex = causticsTexture(97, "#bfeef7");
  const causticTex2 = causticsTexture(131, "#ffffff");
  const surfMat = new THREE.MeshStandardMaterial({
    color: 0x63c9da, map: causticTex, transparent: true, opacity: 0.5,
    roughness: 0.12, metalness: 0.1, depthWrite: false,
  });
  const surfMat2 = new THREE.MeshStandardMaterial({
    color: 0x9fe0ea, map: causticTex2, transparent: true, opacity: 0.3,
    roughness: 0.12, metalness: 0.1, depthWrite: false,
  });
  LAGOON_CIRCLES.forEach(([cx, cz, r], i) => {
    flatShape(circleShape(cx, cz, r), surfMat, 0.085 + i * 0.003);
    flatShape(circleShape(cx, cz, r), surfMat2, 0.105 + i * 0.003);
  });
  flatShape(roundedRectShape(LAGOON_RECT.cx, LAGOON_RECT.cz, LAGOON_RECT.w, LAGOON_RECT.d, LAGOON_RECT.r), surfMat, 0.094);
  flatShape(roundedRectShape(LAGOON_RECT.cx, LAGOON_RECT.cz, LAGOON_RECT.w, LAGOON_RECT.d, LAGOON_RECT.r), surfMat2, 0.114);
  // Underwater lights: small aqua discs on the lagoon floor that
  // glow after dark (applySceneTime drives poolGlowMat).
  const poolGlowMat = new THREE.MeshStandardMaterial({
    color: 0x9fe8f2, emissive: 0x53d8e6, emissiveIntensity: 0.4, roughness: 0.4,
  });
  for (const [gx, gz] of [[-9.5, -2.5], [-5, 2.8], [-1, -4.6], [-0.6, 3.4], [-3.5, -0.6], [-11, 1.5]]) {
    const disc = new THREE.Mesh(new THREE.CircleGeometry(0.22, 16), poolGlowMat);
    disc.rotation.x = -Math.PI / 2;
    disc.position.set(gx, 0.07, gz);
    room.add(disc);
    const halo = new THREE.Mesh(new THREE.CircleGeometry(0.5, 16),
      new THREE.MeshBasicMaterial({ color: 0x53d8e6, transparent: true, opacity: 0.1, depthWrite: false }));
    halo.rotation.x = -Math.PI / 2;
    halo.position.set(gx, 0.072, gz);
    room.add(halo);
  }

  // Beach-entry shallows (server 545,250-680,390): a zero-entry
  // shelf east of the lagoon, drawn as a sand-to-aqua gradient with
  // dashed depth lines, like the plan. The swim-up bar's wet stools
  // stand in it; agents wade here (no server footprint).
  const shallowsTex = makeCanvas(512, 512, (c, w, h) => {
    const grad = c.createLinearGradient(0, 0, w, 0);
    grad.addColorStop(0, "#7fd4de");
    grad.addColorStop(0.55, "#a8dde0");
    grad.addColorStop(1, "#e6d3a3");
    c.fillStyle = grad;
    c.fillRect(0, 0, w, h);
    c.strokeStyle = "rgba(255,255,255,.55)";
    c.lineWidth = 2;
    c.setLineDash([14, 10]);
    for (const fx of [0.3, 0.52, 0.74]) {
      c.beginPath(); c.moveTo(w * fx, 14); c.lineTo(w * fx, h - 14); c.stroke();
    }
    c.setLineDash([]);
    let seed = 67;
    const rnd = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    for (let s = 0; s < 700; s++) {
      c.fillStyle = rnd() > 0.5 ? "rgba(255,255,255,.10)" : "rgba(31,143,168,.08)";
      c.fillRect(rnd() * w, rnd() * h, 2, 2);
    }
  });
  const shallows = new THREE.Mesh(
    new THREE.PlaneGeometry(5.4, 5.6),
    new THREE.MeshStandardMaterial({ map: shallowsTex, transparent: true, opacity: 0.92, roughness: 0.25 })
  );
  shallows.rotation.x = -Math.PI / 2;
  shallows.rotation.z = Math.PI; // gradient runs deep-west to sand-east
  shallows.position.set(4.5, 0.045, 0.4);
  shallows.receiveShadow = true;
  room.add(shallows);

  // Enclosure: the hotel's top floor. North and east are open
  // sky over a low parapet; the west edge is the tower's own
  // exterior wall climbing out of frame; the east parapet parts
  // for the entrance from the Lobby; the front keeps the low
  // dollhouse curb like the other rooms.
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

  // Open sky for the two open edges: big backdrop paintings far
  // beyond the parapets, one pair per edge, crossfaded by
  // applySceneTime. Day: bright sky, fair-weather clouds, sun
  // glare, and a distant skyline across the water. Night: stars,
  // a haloed moon, and the same skyline window-lit over a warm
  // scatter of city lights below. No letters, no logos, no fake
  // text.
  function skyTexture(seedStart, nightSky) {
    return makeCanvas(1024, 384, (c, w, h) => {
      let seed = seedStart;
      const rnd = () => {
        seed = (seed * 16807) % 2147483647;
        return seed / 2147483647;
      };
      const grad = c.createLinearGradient(0, 0, 0, h);
      if (nightSky) {
        grad.addColorStop(0, "#070f28");
        grad.addColorStop(0.55, "#14264e");
        grad.addColorStop(0.78, "#2c3358");
        grad.addColorStop(0.9, "#57403e");
        grad.addColorStop(1, "#3a2c33");
      } else {
        grad.addColorStop(0, "#6fb1de");
        grad.addColorStop(0.5, "#a8d2ec");
        grad.addColorStop(0.78, "#dcefe9");
        grad.addColorStop(0.92, "#f6e7c0");
        grad.addColorStop(1, "#e9d9ae");
      }
      c.fillStyle = grad;
      c.fillRect(0, 0, w, h);
      if (nightSky) {
        // Stars in the upper sky.
        for (let s = 0; s < 190; s++) {
          c.fillStyle = "rgba(255,252,240,.8)";
          c.globalAlpha = 0.25 + rnd() * 0.75;
          c.fillRect(rnd() * w, rnd() * h * 0.55, rnd() > 0.85 ? 2.2 : 1.3, 1.3);
        }
        c.globalAlpha = 1;
        // The moon, high over the city, with a soft halo and a
        // few crater smudges.
        const mx = w * 0.7, my = h * 0.2;
        const halo = c.createRadialGradient(mx, my, 8, mx, my, 74);
        halo.addColorStop(0, "rgba(230,238,255,.5)");
        halo.addColorStop(1, "rgba(230,238,255,0)");
        c.fillStyle = halo;
        c.beginPath(); c.arc(mx, my, 74, 0, 7); c.fill();
        c.fillStyle = "#eef3ff";
        c.beginPath(); c.arc(mx, my, 26, 0, 7); c.fill();
        c.fillStyle = "rgba(178,196,230,.5)";
        c.beginPath(); c.arc(mx - 8, my - 5, 5.5, 0, 7); c.fill();
        c.beginPath(); c.arc(mx + 9, my + 8, 4, 0, 7); c.fill();
        c.beginPath(); c.arc(mx + 3, my - 12, 3.2, 0, 7); c.fill();
      } else {
        // Soft fair-weather clouds.
        for (let i = 0; i < 26; i++) {
          const cx = rnd() * w, cy = rnd() * h * 0.42, cr = 22 + rnd() * 46;
          const puff = c.createRadialGradient(cx, cy, 0, cx, cy, cr);
          puff.addColorStop(0, "rgba(255,255,255,.75)");
          puff.addColorStop(1, "rgba(255,255,255,0)");
          c.fillStyle = puff;
          c.beginPath(); c.arc(cx, cy, cr, 0, 7); c.fill();
        }
        // Sun glare, high and soft.
        const sx = w * 0.3, sy = h * 0.16;
        const glare = c.createRadialGradient(sx, sy, 4, sx, sy, 120);
        glare.addColorStop(0, "rgba(255,246,214,.85)");
        glare.addColorStop(1, "rgba(255,246,214,0)");
        c.fillStyle = glare;
        c.beginPath(); c.arc(sx, sy, 120, 0, 7); c.fill();
      }
      // Distant skyline along the horizon (at 80% of the
      // painting): two silhouette layers - window-lit amber at
      // night, pale glass by day.
      const horizon = h * 0.8;
      for (const layer of [{ min: 0.16, max: 0.34, col: nightSky ? "#0d1730" : "#8fa9bd" },
                           { min: 0.1, max: 0.24, col: nightSky ? "#081020" : "#68849c" }]) {
        let x = -10;
        while (x < w + 10) {
          const bw = 34 + rnd() * 62;
          const bh = h * (layer.min + rnd() * (layer.max - layer.min));
          c.fillStyle = layer.col;
          c.fillRect(x, horizon - bh, bw, bh);
          for (let wy = horizon - bh + 7; wy < horizon - 8; wy += 10) {
            for (let wx = x + 4; wx < x + bw - 5; wx += 9) {
              if (nightSky ? rnd() > 0.45 : rnd() > 0.6) continue;
              c.fillStyle = nightSky ? "rgba(255,183,102,.9)" : "rgba(240,248,252,.5)";
              c.fillRect(wx, wy, 3.6, 5);
            }
          }
          x += bw + 4 + rnd() * 16;
        }
      }
      // Below the horizon the city falls away: muted rooftop
      // blocks by day, a scatter of streetlight dots over dark
      // rooftops at night, and a teal sea glint by day.
      c.fillStyle = nightSky ? "#0a0f1e" : "#a7b6ac";
      c.fillRect(0, horizon, w, h - horizon);
      if (nightSky) {
        for (let s = 0; s < 420; s++) {
          c.fillStyle = rnd() > 0.3 ? "rgba(255,170,90,.75)" : "rgba(255,230,180,.6)";
          c.fillRect(rnd() * w, horizon + 3 + rnd() * (h - horizon - 6), 2.2, 1.6);
        }
      } else {
        c.fillStyle = "rgba(90,110,105,.35)";
        for (let s = 0; s < 90; s++) c.fillRect(rnd() * w, horizon + rnd() * (h - horizon - 8), 12 + rnd() * 30, 3 + rnd() * 5);
        c.fillStyle = "rgba(61,157,180,.5)";
        c.fillRect(w * 0.62, horizon + 4, w * 0.3, 5);
        c.fillStyle = "rgba(255,252,240,.55)";
        for (let s = 0; s < 60; s++) c.fillRect(w * 0.62 + rnd() * w * 0.3, horizon + 4 + rnd() * 4, 3 + rnd() * 6, 1.2);
      }
    });
  }
  function skyMats(seed) {
    return {
      day: new THREE.MeshBasicMaterial({
        map: skyTexture(seed, false), transparent: true, depthWrite: false,
      }),
      night: new THREE.MeshBasicMaterial({
        map: skyTexture(seed + 7, true), transparent: true, depthWrite: false,
      }),
    };
  }
  const skyN = skyMats(53);
  const skyE = skyMats(97);
  const skyGeo = new THREE.PlaneGeometry(130, 44);
  function skyPlane(mat, east, back) {
    const m = new THREE.Mesh(skyGeo, mat);
    if (east) {
      m.rotation.y = -Math.PI / 2;
      m.position.set(HX + 16 + back, 6, 0);
    } else {
      m.position.set(0, 6, -HZ - 16 - back);
    }
    room.add(m);
    return m;
  }
  // Night paintings sit a step behind the day ones so the
  // transparent sort keeps the twilight crossfade clean.
  skyPlane(skyN.night, false, 0.4);
  skyPlane(skyN.day, false, 0);
  skyPlane(skyE.night, true, 0.4);
  skyPlane(skyE.day, true, 0);

  // North and east deck edges: a low stone parapet with a glass
  // balustrade and a teak handrail - enough edge to read as a
  // rooftop and to lean on, low enough that the sky owns the
  // view. (The server footprints already bound the room; this is
  // purely the visible edge.)
  const glassMat = new THREE.MeshStandardMaterial({
    color: 0xdcecff, transparent: true, opacity: 0.16, roughness: 0.08,
  });
  function parapetRun(len) {
    const g = new THREE.Group();
    g.add(box(len, 0.55, WALL_T, wallMat, 0, 0.275, 0));
    g.add(box(len + 0.16, 0.1, WALL_T + 0.2, trimMat, 0, 0.6, 0));
    const glass = box(len - 0.3, 0.52, 0.05, glassMat, 0, 0.91, 0);
    glass.castShadow = false;
    g.add(glass);
    for (let px = -len / 2 + 1.1; px < len / 2 - 0.5; px += 3.7) {
      g.add(box(0.08, 0.58, 0.08, trimMat, px, 0.92, 0, false));
    }
    g.add(box(len, 0.08, 0.18, trimMat, 0, 1.24, 0));
    return g;
  }
  const parapetN = parapetRun(ROOM_W + 2 * WALL_T);
  parapetN.position.set(0, 0, -HZ - WALL_T / 2);
  room.add(parapetN);
  // One thin aqua neon strip tucked under the north parapet cap:
  // the sparing in-room neon accent, lit by applySceneTime.
  const neonAquaMat = new THREE.MeshStandardMaterial({
    color: 0x53d8e6, emissive: 0x53d8e6, emissiveIntensity: 0.6, roughness: 0.5,
  });
  room.add(box(37, 0.05, 0.05, neonAquaMat, 0, 0.5, -HZ + 0.06, false));

  // West edge: the hotel tower itself rises past the deck - one
  // full-height exterior facade climbing out of frame (TOWER_H
  // is several times WALL_H, past the camera's reach), so the
  // deck reads as the top floor tucked against the tower. The
  // window grid is dark glass by day; after dark about half the
  // windows kindle warm (facadeMat's emissiveMap, driven by
  // applySceneTime). The tower casts no shadow - the sun belongs
  // to the deck.
  const TOWER_H = 26;
  const FACADE_COLS = 10, FACADE_ROWS = 18;
  function facadeWindowRect(i, j, w, h) {
    const mx = w * 0.06, my = h * 0.03;
    const cw = (w - mx * 2) / FACADE_COLS, ch = (h - my * 2) / FACADE_ROWS;
    return [mx + i * cw + cw * 0.22, my + j * ch + ch * 0.2, cw * 0.56, ch * 0.6];
  }
  const facadeTex = makeCanvas(1024, 1024, (c, w, h) => {
    const grad = c.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0, "#ded2ba");
    grad.addColorStop(1, "#cfc0a2");
    c.fillStyle = grad;
    c.fillRect(0, 0, w, h);
    let seed = 41;
    const rnd = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    // Stone speckle and panel seams on the window grid.
    for (let s = 0; s < 2600; s++) {
      c.fillStyle = rnd() > 0.5 ? "rgba(140,122,90,.06)" : "rgba(255,252,244,.06)";
      c.fillRect(rnd() * w, rnd() * h, 1.6, 1.6);
    }
    c.strokeStyle = "rgba(120,104,76,.35)";
    c.lineWidth = 2;
    const mx = w * 0.06, my = h * 0.03;
    const cw = (w - mx * 2) / FACADE_COLS, ch = (h - my * 2) / FACADE_ROWS;
    for (let i = 0; i <= FACADE_COLS; i++) {
      c.beginPath(); c.moveTo(mx + i * cw, 0); c.lineTo(mx + i * cw, h); c.stroke();
    }
    for (let j = 0; j <= FACADE_ROWS; j++) {
      c.beginPath(); c.moveTo(0, my + j * ch); c.lineTo(w, my + j * ch); c.stroke();
    }
    // Windows: dark blue-grey glass, a few catching the sky.
    for (let i = 0; i < FACADE_COLS; i++) {
      for (let j = 0; j < FACADE_ROWS; j++) {
        const [x, y, ww, wh] = facadeWindowRect(i, j, w, h);
        const wg = c.createLinearGradient(0, y, 0, y + wh);
        const lit = rnd() > 0.82;
        wg.addColorStop(0, lit ? "#5a748e" : "#33475e");
        wg.addColorStop(1, lit ? "#42586e" : "#22303f");
        c.fillStyle = wg;
        c.fillRect(x, y, ww, wh);
        c.fillStyle = "rgba(255,255,255,.13)";
        c.beginPath();
        c.moveTo(x, y + wh * 0.72);
        c.lineTo(x + ww * 0.55, y);
        c.lineTo(x + ww * 0.85, y);
        c.lineTo(x, y + wh);
        c.closePath();
        c.fill();
        c.strokeStyle = "rgba(40,32,20,.55)";
        c.lineWidth = 2.5;
        c.strokeRect(x, y, ww, wh);
      }
    }
  });
  const facadeGlowTex = makeCanvas(1024, 1024, (c, w, h) => {
    c.fillStyle = "#000000";
    c.fillRect(0, 0, w, h);
    let seed = 97;
    const rnd = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    // The same grid as facadeTex: about half the windows lit
    // warm, a rare few cool white, the rest dark.
    for (let i = 0; i < FACADE_COLS; i++) {
      for (let j = 0; j < FACADE_ROWS; j++) {
        const r = rnd();
        if (r > 0.52) continue;
        const [x, y, ww, wh] = facadeWindowRect(i, j, w, h);
        const wg = c.createLinearGradient(0, y, 0, y + wh);
        if (r > 0.47) {
          wg.addColorStop(0, "#dfe9f5");
          wg.addColorStop(1, "#b9c9dd");
        } else {
          wg.addColorStop(0, "#ffc987");
          wg.addColorStop(1, "#ff9e50");
        }
        c.fillStyle = wg;
        c.globalAlpha = 0.8 + rnd() * 0.2;
        c.fillRect(x, y, ww, wh);
      }
    }
    c.globalAlpha = 1;
  });
  const facadeMat = new THREE.MeshStandardMaterial({
    map: facadeTex, emissive: 0xffbe78, emissiveMap: facadeGlowTex,
    emissiveIntensity: 0, roughness: 0.92,
  });
  const towerSideMat = std(0xcabfa5, { roughness: 0.95 });
  const tower = new THREE.Mesh(
    new THREE.BoxGeometry(WALL_T, TOWER_H, ROOM_H + 2 * WALL_T),
    [facadeMat, towerSideMat, towerSideMat, towerSideMat, towerSideMat, towerSideMat]
  );
  tower.position.set(-HX - WALL_T / 2, TOWER_H / 2, 0);
  tower.receiveShadow = true;
  room.add(tower);

  // East parapet: two runs of the north parapet's section,
  // parted at the entrance from the Lobby (opening z -1.12 to
  // 1.12 - server 282 to 338 on the east edge), where the door
  // frame below stands as the rooftop entry gate.
  for (const [zc, len] of [[-6.76, 11.28], [6.76, 11.28]]) {
    const p = parapetRun(len);
    p.rotation.y = Math.PI / 2;
    p.position.set(HX + WALL_T / 2, 0, zc);
    room.add(p);
  }
  {
    const g = new THREE.Group();
    // Frame posts and lintel in teak.
    g.add(box(0.16, 2.7, 0.16, trimMat, 0, 1.35, -1.12));
    g.add(box(0.16, 2.7, 0.16, trimMat, 0, 1.35, 1.12));
    g.add(box(0.16, 0.16, 2.4, trimMat, 0, 2.72, 0));
    // One door leaf, swung open into the room.
    const leaf = box(0.06, 2.55, 1.06, darkWoodMat, 0, 1.28, 0);
    const leafPivot = new THREE.Group();
    leaf.position.set(0, 1.28, -0.5);
    leafPivot.add(leaf);
    leafPivot.position.set(0, 0, 1.06);
    leafPivot.rotation.y = 0.85;
    g.add(leafPivot);
    // Warm light pool spilling onto the deck inside the door.
    const poolDisc = new THREE.Mesh(new THREE.CircleGeometry(1.5, 24),
      new THREE.MeshBasicMaterial({ color: 0xffd9a0, transparent: true, opacity: 0.22, depthWrite: false }));
    poolDisc.rotation.x = -Math.PI / 2;
    poolDisc.rotation.z = Math.PI / 2;
    poolDisc.position.set(-1.1, 0.015, 0);
    g.add(poolDisc);
    // A woven runner mat on the landing.
    const mat = box(2.2, 0.03, 1.9, std(0x14707f, { roughness: 1 }), -0.9, 0.015, 0, false);
    g.add(mat);
    g.position.set(HX, 0, 0);
    room.add(g);
  }
  // Front curb and baseboards. (No cap trims anymore: the
  // parapets carry their own caps and the tower runs out of
  // frame.)
  room.add(box(ROOM_W + 2 * WALL_T, 0.9, WALL_T, std(PALETTE.curb), 0, 0.45, HZ + WALL_T / 2));
  room.add(box(ROOM_W + 2 * WALL_T, 0.22, WALL_T + 0.12, trimMat, 0, 1.0, HZ + WALL_T / 2));
  room.add(box(ROOM_W, 0.22, 0.1, trimMat, 0, 0.11, -HZ + 0.05, false));
  room.add(box(0.1, 0.22, ROOM_H, trimMat, -HX + 0.05, 0.11, 0, false));
  room.add(box(0.1, 0.22, ROOM_H, trimMat, HX - 0.05, 0.11, 0, false));

  // --- Palms -------------------------------------------------------------
  // One builder for every palm in the room: a curved trunk of
  // stacked segments, a crown of flattened drooping fronds, and a
  // pair of coconuts. Planted in a stone planter, or in the island
  // mound when planter is false.
  const trunkMat = std(0x6a5138, { roughness: 1 });
  const frondMats = [std(0x4a7c59, { roughness: 0.9 }), std(0x5d8a68, { roughness: 0.9 }), std(0x3c6549, { roughness: 0.9 })];
  function palm(x, z, s = 1, planter = true, lean = 0.06) {
    const g = new THREE.Group();
    if (planter) {
      g.add(cyl(0.55, 0.62, 0.42, std(0x8a8577, { roughness: 0.95 }), 0, 0.21, 0, 14));
      const soil = new THREE.Mesh(new THREE.CircleGeometry(0.5, 14), std(0x3d2f22, { roughness: 1 }));
      soil.rotation.x = -Math.PI / 2;
      soil.position.y = 0.43;
      g.add(soil);
    }
    const baseY = planter ? 0.42 : 0.1;
    let px = 0, pz = 0;
    const segH = 0.62;
    for (let i = 0; i < 5; i++) {
      const seg = cyl(0.085 - i * 0.008, 0.1 - i * 0.008, segH + 0.06, trunkMat, px, baseY + segH / 2 + i * segH, pz, 8);
      seg.rotation.z = lean * (0.4 + i * 0.22);
      seg.rotation.x = lean * 0.3;
      px += Math.sin(lean * (0.4 + i * 0.22)) * segH * 0.9;
      g.add(seg);
    }
    const topY = baseY + 5 * segH;
    const crown = new THREE.Group();
    crown.position.set(px, topY, pz);
    const frondGeo = new THREE.ConeGeometry(0.17, 1.7, 5);
    for (let i = 0; i < 9; i++) {
      const holder = new THREE.Group();
      holder.rotation.y = (i / 9) * Math.PI * 2 + (i % 3) * 0.14;
      const leaf = new THREE.Mesh(frondGeo, frondMats[i % 3]);
      leaf.scale.set(1, 1, 0.22);
      leaf.rotation.x = Math.PI / 2 + 0.42 + (i % 3) * 0.09;
      leaf.position.set(0, -0.18, 0.78);
      leaf.castShadow = true;
      holder.add(leaf);
      crown.add(holder);
    }
    for (const [cx, cz] of [[0.12, 0.05], [-0.1, 0.1]]) {
      const nut = new THREE.Mesh(new THREE.SphereGeometry(0.09, 8, 8), std(0x5a4632, { roughness: 1 }));
      nut.position.set(cx, -0.12, cz);
      crown.add(nut);
    }
    g.add(crown);
    g.position.set(x, 0, z);
    g.scale.setScalar(s);
    room.add(g);
    return g;
  }

  // --- Palm island + bridge ----------------------------------------------
  // The island (server 330,300, sand r59) sits in the lagoon's big
  // west lobe; the bridge (server 313,116-347,256) lands on the
  // north shore. Six coral day-cushions ring the palm - their
  // positions are the server seats, converted with poolDeckToWorld.
  {
    const isl = poolDeckToWorld(330, 300);
    const rimDisc = new THREE.Mesh(new THREE.CircleGeometry(2.36, 28), sandMat);
    rimDisc.rotation.x = -Math.PI / 2;
    rimDisc.position.set(isl.x, 0.125, isl.z);
    rimDisc.receiveShadow = true;
    room.add(rimDisc);
    const topDisc = new THREE.Mesh(new THREE.CircleGeometry(2.08, 28), std(0xf0e3c2, { roughness: 1 }));
    topDisc.rotation.x = -Math.PI / 2;
    topDisc.position.set(isl.x, 0.14, isl.z);
    topDisc.receiveShadow = true;
    room.add(topDisc);
    // The palm's mound.
    room.add(cyl(0.5, 0.62, 0.16, sandMat, isl.x, 0.2, isl.z - 0.16, 14));
    palm(isl.x, isl.z - 0.16, 1.3, false, 0.05);
    // Coral day-cushions at the server seat points.
    const cushionMat = std(PALETTE.coral, { roughness: 1 });
    const cushionMat2 = std(0xef9a76, { roughness: 1 });
    [[363, 300], [346.5, 328.6], [313.5, 328.6], [297, 300], [313.5, 271.4], [346.5, 271.4]].forEach(([sx, sy], i) => {
      const w = poolDeckToWorld(sx, sy);
      const csh = cyl(0.4, 0.44, 0.15, i % 2 ? cushionMat2 : cushionMat, w.x, 0.22, w.z, 14);
      room.add(csh);
      room.add(cyl(0.3, 0.3, 0.05, ceramicMat, w.x, 0.32, w.z, 12));
    });
    // The bridge: teak planks on two stringers, low rope rails on
    // posts, a gentle arc over the water.
    const bridge = new THREE.Group();
    const bw = poolDeckToWorld(330, 186); // bridge center (server)
    const plankN = 8, plankD = 5.6 / plankN;
    for (let i = 0; i < plankN; i++) {
      const pz = -2.8 + plankD * (i + 0.5);
      const arc = 0.1 * (1 - Math.pow((pz / 2.8), 2));
      bridge.add(box(1.36, 0.07, plankD - 0.04, darkWoodMat, 0, 0.2 + arc, pz));
    }
    for (const sx of [-0.6, 0.6]) {
      bridge.add(box(0.09, 0.09, 5.6, trimMat, sx, 0.13, 0, false));
      for (const pz of [-2.6, -0.9, 0.9, 2.6]) {
        bridge.add(cyl(0.035, 0.035, 0.5, trimMat, sx, 0.42, pz, 8));
      }
      const rope = cyl(0.022, 0.022, 5.5, std(0xcbb489, { roughness: 1 }), sx, 0.66, 0, 6);
      rope.rotation.x = Math.PI / 2;
      bridge.add(rope);
    }
    bridge.position.set(bw.x, 0, bw.z);
    room.add(bridge);
    // Shore rocks where the bridge lands and along the rim.
    const shoreRock = std(0x8a8577, { roughness: 1 });
    for (const [rx, rz, rs] of [[-8.6, -7.3, 0.3], [-5.2, -7.5, 0.24], [-13.6, -3.4, 0.34], [-13.9, 0.6, 0.26], [-2.6, 5.6, 0.3], [-12.8, 4.9, 0.22]]) {
      const rock = new THREE.Mesh(new THREE.IcosahedronGeometry(rs, 0), shoreRock);
      rock.position.set(rx, rs * 0.5, rz);
      rock.scale.y = 0.7;
      rock.castShadow = true;
      room.add(rock);
    }
  }

  // --- Grotto: rock wall, waterfall, hot tub ------------------------------
  // NW corner. The rock wall (server 36,78-216,104) carries the
  // waterfall at its east end (server x 192-210); the tub (server
  // 92,188, rim r50, water r37) nestles against the lagoon shore.
  const fallTex = makeCanvas(128, 256, (c, w, h) => {
    c.clearRect(0, 0, w, h);
    let seed = 71;
    const rnd = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    for (let i = 0; i < 26; i++) {
      const x = rnd() * w;
      c.strokeStyle = `rgba(230,248,252,${0.25 + rnd() * 0.4})`;
      c.lineWidth = 1.4 + rnd() * 2.4;
      c.beginPath();
      c.moveTo(x, -6);
      c.lineTo(x + (rnd() * 6 - 3), h + 6);
      c.stroke();
    }
    for (let s = 0; s < 160; s++) {
      c.fillStyle = `rgba(255,255,255,${0.15 + rnd() * 0.3})`;
      c.fillRect(rnd() * w, rnd() * h, 1.8, 3 + rnd() * 5);
    }
  });
  fallTex.wrapS = fallTex.wrapT = THREE.RepeatWrapping;
  {
    const g = new THREE.Group();
    // The rock wall: a long rock-textured mass with boulders piled
    // on top and a planted crest.
    const wall = box(7.2, 2.5, 1.04, rockMat, 0, 1.25, 0);
    g.add(wall);
    const boulderMat = std(0x84796a, { roughness: 1 });
    for (const [bx, by, bz, bs] of [[-2.9, 2.6, 0, 0.55], [-1.6, 2.75, 0.1, 0.7], [-0.2, 2.62, -0.08, 0.5], [1.2, 2.7, 0.05, 0.62], [2.6, 2.58, 0, 0.48], [3.3, 2.5, 0.1, 0.36]]) {
      const b = new THREE.Mesh(new THREE.IcosahedronGeometry(bs, 0), boulderMat);
      b.position.set(bx, by, bz);
      b.scale.y = 0.72;
      b.castShadow = true;
      g.add(b);
    }
    const crestMats = [std(0x4e7a44), std(0x5e8a52)];
    [[-2.2, 2.95, 0.1, 0.4], [0.6, 3.0, -0.05, 0.46], [2.2, 2.9, 0.12, 0.36]].forEach(([lx, ly, lz, s], i) => {
      const blob = new THREE.Mesh(new THREE.IcosahedronGeometry(s, 1), crestMats[i % 2]);
      blob.position.set(lx, ly, lz);
      blob.scale.y = 0.55;
      blob.castShadow = true;
      g.add(blob);
    });
    // The waterfall: three translucent streaked sheets spilling
    // from a notch in the wall into the lagoon's NW shore, with a
    // foam disc where they land. The texture scrolls in the loop.
    const fallMat = new THREE.MeshBasicMaterial({
      map: fallTex, transparent: true, opacity: 0.8, depthWrite: false, side: THREE.DoubleSide,
    });
    for (const fx of [2.64, 3.0, 3.36]) {
      const sheet = new THREE.Mesh(new THREE.PlaneGeometry(0.3, 1.9), fallMat);
      sheet.position.set(fx, 1.15, 0.58);
      sheet.rotation.x = 0.1;
      g.add(sheet);
    }
    const foam = new THREE.Mesh(new THREE.CircleGeometry(0.55, 16),
      new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.4, depthWrite: false }));
    foam.rotation.x = -Math.PI / 2;
    foam.position.set(3.0, 0.12, 0.85);
    g.add(foam);
    g.position.set(-14.96, 0, -8.76);
    room.add(g);
    // The hot tub: rock rim ring, warm water, a submerged bench
    // ring the server seats sit on (r26 server px from center).
    const tub = new THREE.Group();
    tub.add(cyl(2.0, 2.1, 0.55, rockMat, 0, 0.28, 0, 26));
    const tubRim = new THREE.Mesh(new THREE.TorusGeometry(1.86, 0.15, 10, 26), std(0x9a8d76, { roughness: 0.9 }));
    tubRim.rotation.x = Math.PI / 2;
    tubRim.position.y = 0.56;
    tubRim.castShadow = true;
    tub.add(tubRim);
    const tubWater = new THREE.Mesh(new THREE.CircleGeometry(1.72, 26),
      std(0x3fa8bd, { roughness: 0.15, metalness: 0.1 }));
    tubWater.rotation.x = -Math.PI / 2;
    tubWater.position.y = 0.47;
    tub.add(tubWater);
    const tubBench = new THREE.Mesh(new THREE.TorusGeometry(1.04, 0.17, 8, 22), std(0x8a8577, { roughness: 0.95 }));
    tubBench.rotation.x = Math.PI / 2;
    tubBench.position.y = 0.3;
    tub.add(tubBench);
    // Bubble sparkle on the water: a few pale discs just under the
    // surface.
    for (const [bx, bz] of [[0.5, 0.3], [-0.6, 0.5], [0.1, -0.7], [-0.3, -0.2], [0.7, -0.4]]) {
      const bub = new THREE.Mesh(new THREE.CircleGeometry(0.13, 10),
        new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.35, depthWrite: false }));
      bub.rotation.x = -Math.PI / 2;
      bub.position.set(bx, 0.475, bz);
      tub.add(bub);
    }
    const tubW = poolDeckToWorld(92, 188);
    tub.position.set(tubW.x, 0, tubW.z);
    room.add(tub);
  }

  // --- Swim-up juice bar ---------------------------------------------------
  // The counter (server 585,392-735,441) edges the shallows: wet
  // stools stand in the water on the north side (server y 358),
  // dry stools on the deck to the south (server y 460). An aqua
  // neon strip glows under the counter lip on the wet side.
  {
    const bar = new THREE.Group();
    bar.add(box(6.0, 1.02, 1.2, darkWoodMat, 0, 0.51, 0));
    bar.add(box(6.3, 0.09, 1.5, std(0x2e2a26, { roughness: 0.3 }), 0, 1.06, 0));
    bar.add(box(6.15, 0.07, 1.1, trimMat, 0, 0.04, 0, false));
    const strip = box(5.9, 0.04, 0.04, neonAquaMat, 0, 0.94, -0.72, false);
    bar.add(strip);
    // Juice glasses, a fruit bowl, and a pitcher along the top.
    const juiceMats = [std(0xf28c28, { roughness: 0.3 }), std(0x9ec95f, { roughness: 0.3 }), std(0xe2707a, { roughness: 0.3 })];
    for (let i = 0; i < 6; i++) {
      const jx = -2.5 + i * 1.0;
      bar.add(cyl(0.07, 0.055, 0.16, juiceMats[i % 3], jx, 1.19, -0.25, 10));
      bar.add(cyl(0.045, 0.035, 0.07, ceramicMat, jx + 0.28, 1.14, 0.28, 10));
    }
    bar.add(cyl(0.3, 0.18, 0.14, ceramicMat, 1.9, 1.18, 0.15, 14));
    const fruitMats = [std(0xf28c28), std(0xe8c93f), std(0x9ec95f)];
    [[1.78, 0.08], [2.02, 0.2], [1.9, 0.02]].forEach(([fx, fz], i) => {
      const f = new THREE.Mesh(new THREE.SphereGeometry(0.075, 8, 8), fruitMats[i % 3]);
      f.position.set(fx, 1.28, fz);
      bar.add(f);
    });
    const barW = poolDeckToWorld(660, 407);
    bar.position.set(barW.x, 0, barW.z);
    room.add(bar);
    // Back bar on the dry side: a low cabinet with shelves, jars
    // and bottles (server 585,428-735,441).
    const back = new THREE.Group();
    back.add(box(6.0, 0.85, 0.5, darkWoodMat, 0, 0.43, 0));
    back.add(box(6.1, 0.06, 0.56, std(0x2e2a26, { roughness: 0.3 }), 0, 0.88, 0));
    back.add(box(5.6, 0.05, 0.3, trimMat, 0, 1.5, 0, false));
    const jarMatsB = [ceramicMat, std(0x8a9a7a), std(0xe07856), std(0x53a6a0)];
    for (let j = 0; j < 8; j++) {
      back.add(cyl(0.09, 0.09, 0.24, jarMatsB[j % 4], -2.45 + j * 0.7, 1.65, 0, 10));
      back.add(cyl(0.11, 0.08, 0.09, jarMatsB[(j + 2) % 4], -2.45 + j * 0.7, 0.95, 0, 10));
    }
    const backW = poolDeckToWorld(660, 434.5);
    back.position.set(backW.x, 0, backW.z);
    room.add(back);
    // Wet stools: short coral pedestals standing in the shallows.
    for (const sx of [600, 635, 670, 705]) {
      const w = poolDeckToWorld(sx, 358);
      const st = new THREE.Group();
      st.add(cyl(0.07, 0.09, 0.42, trimMat, 0, 0.21, 0, 10));
      st.add(cyl(0.3, 0.3, 0.09, std(PALETTE.coralDeep, { roughness: 0.9 }), 0, 0.47, 0, 16));
      st.position.set(w.x, 0, w.z);
      room.add(st);
    }
    // Dry stools: full-height, on the deck south of the back bar.
    for (const sx of [600, 635, 670, 705]) {
      const w = poolDeckToWorld(sx, 460);
      const st = new THREE.Group();
      st.add(cyl(0.26, 0.26, 0.09, std(PALETTE.coralDeep, { roughness: 0.9 }), 0, 0.62, 0, 16));
      st.add(cyl(0.05, 0.05, 0.58, trimMat, 0, 0.31, 0, 10));
      st.add(cyl(0.2, 0.24, 0.05, trimMat, 0, 0.03, 0, 12));
      st.position.set(w.x, 0, w.z);
      room.add(st);
    }
  }

  // --- Shared furniture builders -------------------------------------------
  // A simple wooden chair: seat, back, two side-panel legs. Local
  // -z is behind the sitter, so rotY 0 faces +z (toward a table
  // placed at +z from the chair). Same builder as Tokyo's.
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
  // A pool lounger: white frame, teal-and-white striped cushion,
  // an inclined backrest at the head end (local -x), a small
  // pillow. rotY turns the whole lounger.
  const loungerStripeTex = makeCanvas(256, 128, (c, w, h) => {
    c.fillStyle = "#fbfaf6";
    c.fillRect(0, 0, w, h);
    c.fillStyle = "#1f8fa8";
    for (let x = 0; x < w; x += 42) c.fillRect(x, 0, 20, h);
    c.fillStyle = "rgba(31,143,168,.25)";
    c.fillRect(0, 0, w, 10);
    c.fillRect(0, h - 10, w, 10);
  });
  const loungerMat = std(0xffffff, { map: loungerStripeTex, roughness: 0.95 });
  function lounger(x, z, rotY) {
    const g = new THREE.Group();
    g.add(box(2.48, 0.3, 1.04, std(0xfbfaf6, { roughness: 0.6 }), 0, 0.22, 0));
    g.add(box(2.34, 0.13, 0.9, loungerMat, 0.1, 0.42, 0));
    const back = box(0.78, 0.12, 0.9, loungerMat, -1.06, 0.62, 0);
    back.rotation.z = 0.62;
    g.add(back);
    g.add(box(0.34, 0.09, 0.5, ceramicMat, -1.18, 0.82, 0, false));
    g.position.set(x, 0, z);
    g.rotation.y = rotY;
    room.add(g);
    return g;
  }
  // A small round side table with a drink on it.
  function sideTable(x, z) {
    const g = new THREE.Group();
    g.add(cyl(0.36, 0.36, 0.05, std(0xfbfaf6, { roughness: 0.5 }), 0, 0.52, 0, 14));
    g.add(cyl(0.05, 0.05, 0.5, trimMat, 0, 0.26, 0, 8));
    g.add(cyl(0.2, 0.24, 0.04, trimMat, 0, 0.02, 0, 12));
    g.add(cyl(0.06, 0.05, 0.13, std(0xf28c28, { roughness: 0.3 }), 0.1, 0.61, 0.05, 10));
    g.position.set(x, 0, z);
    room.add(g);
  }

  // --- South-shore loungers --------------------------------------------------
  // Four loungers in a row on the south shore (server y 486-512),
  // heads west, facing the lagoon; two side tables between the
  // pairs (server 137,472 and 317,472). The server seats are the
  // lounger centers (server y 499).
  for (const sx of [87, 177, 267, 361]) {
    const w = poolDeckToWorld(sx, 499);
    lounger(w.x, w.z, 0);
  }
  for (const sx of [137, 317]) {
    const w = poolDeckToWorld(sx, 472);
    sideTable(w.x, w.z);
  }
  palm(-14.0, 9.84, 1.05, true, -0.05); // south-shore palm (server 150,556)
  palm(17.68, 9.52, 1.1, true, 0.08); // SE corner palm (server 942,548)

  // --- East deck: round table, lounger pairs, palm ---------------------------
  // The round table (server 852,138) with four chairs at the
  // server seat points (dist 29 server px); two vertical lounger
  // pairs (server x 796-878, y 200-262 and 356-418) with side
  // tables between them; a palm in a planter at (server 700,118).
  {
    const tw = poolDeckToWorld(852, 138);
    const table = new THREE.Group();
    table.add(cyl(0.72, 0.72, 0.07, darkWoodMat, 0, 0.73, 0, 20));
    table.add(cyl(0.07, 0.07, 0.7, trimMat, 0, 0.36, 0, 10));
    table.add(cyl(0.34, 0.38, 0.05, trimMat, 0, 0.03, 0, 14));
    table.add(cyl(0.16, 0.1, 0.09, ceramicMat, 0.15, 0.81, 0.08, 12));
    table.add(cyl(0.05, 0.04, 0.07, std(0xf28c28, { roughness: 0.3 }), -0.2, 0.8, -0.12, 10));
    table.position.set(tw.x, 0, tw.z);
    room.add(table);
    chair(tw.x, tw.z - 1.16, 0);
    chair(tw.x, tw.z + 1.16, Math.PI);
    chair(tw.x - 1.16, tw.z, Math.PI / 2);
    chair(tw.x + 1.16, tw.z, -Math.PI / 2);
  }
  for (const [sx, sy] of [[809, 231], [865, 231], [809, 387], [865, 387]]) {
    const w = poolDeckToWorld(sx, sy);
    lounger(w.x, w.z, Math.PI / 2);
  }
  for (const sy of [231, 387]) {
    const w = poolDeckToWorld(837, sy);
    sideTable(w.x, w.z);
  }
  palm(8.0, -7.68, 1.15, true, -0.07); // east-deck palm (server 700,118)
  // Planters flanking the entrance, with clipped green mounds.
  for (const pz of [-2.6, 2.6]) {
    const pl = new THREE.Group();
    pl.add(box(0.7, 0.5, 1.1, std(0x8a8577, { roughness: 0.95 }), 0, 0.25, 0));
    const mound = new THREE.Mesh(new THREE.IcosahedronGeometry(0.5, 1), std(0x4e7a44, { roughness: 1 }));
    mound.position.y = 0.72;
    mound.scale.y = 0.7;
    mound.castShadow = true;
    pl.add(mound);
    pl.position.set(19.35, 0, pz);
    room.add(pl);
  }

  // --- Cabanas -----------------------------------------------------------------
  // Three coral cabanas on the south wall (server 104x104 each at
  // x 470/610/750, y 488): four teak posts, a draped pyramid roof,
  // sheer side curtains, and a daybed inside (server daybed rects
  // 486,502-558,566 and siblings) with two booth chairs at the
  // opening - the server seats mirror these positions.
  const drapeTex = makeCanvas(128, 256, (c, w, h) => {
    c.fillStyle = "#fdf6ec";
    c.fillRect(0, 0, w, h);
    let seed = 23;
    const rnd = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    for (let x = 0; x < w; x += 9) {
      c.fillStyle = `rgba(190,160,120,${0.1 + rnd() * 0.12})`;
      c.fillRect(x, 0, 3.5, h);
    }
    c.fillStyle = "rgba(224,120,86,.5)";
    c.fillRect(0, 0, w, 7);
  });
  const drapeMat = std(0xffffff, { map: drapeTex, roughness: 1, side: THREE.DoubleSide, transparent: true, opacity: 0.92 });
  const roofMat = std(PALETTE.coral, { roughness: 0.9 });
  function cabana(cxServer) {
    const cw = poolDeckToWorld(cxServer, 540);
    const g = new THREE.Group();
    for (const [px, pz] of [[-1.95, -1.95], [1.95, -1.95], [-1.95, 1.95], [1.95, 1.95]]) {
      g.add(cyl(0.06, 0.07, 2.6, darkWoodMat, px, 1.3, pz, 10));
    }
    // Draped pyramid roof: a 4-sided cone, squared to the posts,
    // with a small finial ball.
    const roof = cyl(0.12, 2.85, 0.95, roofMat, 0, 3.05, 0, 4);
    roof.rotation.y = Math.PI / 4;
    g.add(roof);
    const finial = new THREE.Mesh(new THREE.SphereGeometry(0.11, 10, 8), std(0xf2b8a2, { roughness: 0.7 }));
    finial.position.y = 3.6;
    g.add(finial);
    g.add(box(4.16, 0.07, 4.16, darkWoodMat, 0, 2.58, 0, false));
    // Sheer curtains on the two side faces, tied at the posts.
    for (const side of [-1, 1]) {
      const drape = new THREE.Mesh(new THREE.PlaneGeometry(3.7, 1.7), drapeMat);
      drape.rotation.y = Math.PI / 2;
      drape.position.set(side * 1.95, 1.68, 0);
      drape.castShadow = true;
      g.add(drape);
    }
    // Daybed: base, cream mattress, a coral bolster row along the
    // back (south) edge, two throw pillows.
    const bed = new THREE.Group();
    bed.add(box(2.88, 0.4, 2.56, darkWoodMat, 0, 0.2, 0));
    bed.add(box(2.72, 0.16, 2.4, ceramicMat, 0, 0.48, 0));
    bed.add(box(2.72, 0.34, 0.3, std(PALETTE.coral, { roughness: 1 }), 0, 0.62, 1.02));
    const pillowMats = [std(0x53a6a0, { roughness: 1 }), std(0xf2b8a2, { roughness: 1 })];
    [[-0.7, 0.75], [0.65, 0.78]].forEach(([qx, qz], i) => {
      const p = box(0.55, 0.14, 0.4, pillowMats[i % 2], qx, 0.62, qz, false);
      p.rotation.y = (i ? -1 : 1) * 0.2;
      bed.add(p);
    });
    const bedW = poolDeckToWorld(cxServer, 534);
    bed.position.set(bedW.x - cw.x, 0, bedW.z - cw.z);
    g.add(bed);
    g.position.set(cw.x, 0, cw.z);
    room.add(g);
    // Two booth chairs at the opening, facing the daybed (the
    // server chair seats at (cx +/- 16, 500)).
    for (const off of [-16, 16]) {
      const w = poolDeckToWorld(cxServer + off, 500);
      chair(w.x, w.z, 0);
    }
  }
  cabana(522);
  cabana(662);
  cabana(802);

  // --- Rattan pendants ---------------------------------------------------------
  // Woven globes on cords over the bar, the cabanas, the east deck,
  // the shallows and the grotto - the pendant version of Tokyo's
  // paper lanterns, sharing the warm emissive material that
  // applySceneTime drives after dark.
  const rattanTex = makeCanvas(128, 128, (c, w, h) => {
    c.fillStyle = "#b98d5f";
    c.fillRect(0, 0, w, h);
    for (let y = 0; y < h; y += 10) {
      c.fillStyle = (y / 10) % 2 ? "#a67c4f" : "#c49a68";
      c.fillRect(0, y, w, 6);
      c.fillStyle = "rgba(60,40,18,.45)";
      c.fillRect(0, y + 6, w, 1.6);
    }
    for (let x = 0; x < w; x += 16) {
      c.fillStyle = "rgba(60,40,18,.18)";
      c.fillRect(x, 0, 1.6, h);
    }
  });
  rattanTex.wrapS = rattanTex.wrapT = THREE.RepeatWrapping;
  const rattanMat = std(0xffffff, { map: rattanTex, roughness: 0.95 });
  const lanternMat = new THREE.MeshStandardMaterial({
    color: 0xfff3da, emissive: 0xffbe78, emissiveIntensity: 1.0, roughness: 0.9,
  });
  function pendant(x, z, s = 1, topY = WALL_H) {
    const g = new THREE.Group();
    const drop = 1.3 * s;
    const capY = topY - drop + 0.26 * s;
    const cord = cyl(0.012, 0.012, topY - capY, trimMat, 0, (topY + capY) / 2, 0, 6);
    g.add(cord);
    const shade = new THREE.Mesh(new THREE.SphereGeometry(0.34 * s, 14, 10), rattanMat);
    shade.scale.y = 0.85;
    shade.position.y = topY - drop;
    shade.castShadow = true;
    g.add(shade);
    const glow = new THREE.Mesh(new THREE.SphereGeometry(0.2 * s, 10, 8), lanternMat);
    glow.position.y = (topY - drop) - 0.1 * s;
    g.add(glow);
    g.add(cyl(0.06 * s, 0.06 * s, 0.05, trimMat, 0, (topY - drop) + 0.3 * s, 0, 10));
    g.position.set(x, 0, z);
    room.add(g);
  }
  pendant(5.0, 3.9, 0.9);
  pendant(6.4, 3.9, 1.0);
  pendant(7.8, 3.9, 0.9);
  pendant(4.5, 0.4, 1.1);
  pendant(0.88, 9.2, 1.0, 2.62);
  pendant(6.48, 9.2, 1.0, 2.62);
  pendant(12.08, 9.2, 1.0, 2.62);
  pendant(13.5, -3.2, 0.9);
  pendant(13.5, 3.1, 0.9);
  pendant(-16.3, -4.9, 0.85);
  pendant(-6.8, -4.96, 0.95);
  pendant(-14.4, 6.5, 0.9);
  pendant(17.5, -6.9, 0.85);

  // Muse avatars come from the shared rig in plaza3d.js
  // (buildMuseAvatar); only the talking-ring color is local.
  const avatars = new Map(); // key -> {group, parts, target, yaw, phase, label...}

  // Server clock for the name-tag "next check" countdown: setAgents
  // receives the caller's latest server timestamp; between pushes
  // the local estimate advances with performance.now().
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
    const parts = buildMuseAvatar(agent, { pulseColor: 0x1f8fa8 });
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
      const w = poolDeckToWorld(a.x || 500, a.y || 310);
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
    color: 0xe07856, transparent: true, opacity: 0.5, side: THREE.DoubleSide,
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

  // Per-frame avatar motion: ease toward server targets, face
  // travel direction, waddle while moving, idle bob otherwise.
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
  // movement threshold; wheel zoom and drag pan keep the fixed
  // angle.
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
    new THREE.MeshBasicMaterial({ color: 0xe07856, transparent: true, opacity: 0.85, side: THREE.DoubleSide })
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
  // pulses with the ring's normal animation and fades out when the
  // server ends the walk (walk_arrived -> clearWalkMarker); the
  // hold deadline is the backstop (short for the optimistic click
  // marker, long for the acked one) so it can never pulse forever.
  // While walkMark is set the ring is a walk marker; a focus-mode
  // floor tap clears it back to a plain focus ring.
  let walkMark = null; // {x, z, name, t0, holdMs, fade}
  function showWalkMark(wx, wz, name, holdMs) {
    focusRing.position.set(wx, 0.03, wz);
    focusRing.visible = true;
    walkMark = { x: wx, z: wz, name: name || null, t0: performance.now(), holdMs, fade: 0 };
  }
  function showWalkMarker(serverX, serverY) {
    const w = poolDeckToWorld(serverX, serverY);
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
    const w = poolDeckToWorld(serverX, serverY);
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
    new THREE.MeshBasicMaterial({ color: 0xe07856, transparent: true, opacity: 0.9, side: THREE.DoubleSide })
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
      const w = poolDeckToWorld(s.x, s.y);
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
    const w = poolDeckToWorld(seat.x, seat.y);
    seatRing.position.set(w.x, 0.58, w.z);
    seatRing.material.color.set(seat.occupiedBy ? 0x8a8d90 : 0xe07856);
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
      // The lagoon lives: two caustics layers drift in opposite
      // directions and the waterfall streaks keep falling.
      causticTex.offset.set((t * 0.008) % 1, (t * 0.005) % 1);
      causticTex2.offset.set((-t * 0.006) % 1, (t * 0.009) % 1);
      fallTex.offset.y = (-t * 0.5) % 1;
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
