// restaurant-two3d.js - isometric 3D Ember Lane view (room
// "restaurant-two"). A night-market hall inside the hotel: three
// open cooking stalls along the back wall (Noodle Bar in lacquer
// red, Charcoal Grill in ember orange, Dumpling House in jade),
// each with its own hanging sign and a row of counter stools, four
// communal tables in two rows split by a center walkway under a
// string-light canopy, round 4-tops
// down both sides, a tea + drinks station front-left, and a market
// cart front-right, all in warm evening market light. Fixed
// dollhouse camera, procedural furniture, little Muse avatar
// characters - the same construction as plaza3d.js (the Cafe) and
// tokyo3d.js (the Tokyo lounge), which this module mirrors on
// purpose.
// Server world (1000x620, y-down) maps to floor units at this
// room's own scale: 1 unit = 25px (PX below, with rt2ToWorld
// inside createRestaurantTwoView) - the same 4x-floor treatment as
// the Cafe and Tokyo, so the shared serverToWorld mapping stays in
// force for the other rooms.
// Furniture footprints are mirrored in RESTAURANT_TWO_RECTS /
// RESTAURANT_TWO_CIRCLES in server/lobby.js (world size x 25) -
// keep them in sync.
import * as THREE from "./three.module.min.js";
import { plazaTimeOfDay } from "./plaza3d.js";
import { attachGestures, GESTURE_YAW_MAX, wrapAngleDelta } from "./plaza3d.js";
import { buildMuseAvatar, animateMuseRig, applyMuseColor, MUSE_PILL_Y, MUSE_ANCHOR_Y } from "./plaza3d.js";

const PX = 1 / 25; // server px -> world units (Ember Lane's own scale)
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

// Ember Lane palette: charcoal-plum stone floor, deep warm plaster
// walls, dark wood, and the three stall lacquers - red, ember
// orange, jade - with amber and gold light. Material colors never
// change: light and dark come from the time of day
// (plazaTimeOfDay), and the string lights, lanterns and stall
// glows burn harder after dark - it is a night market, so the
// room comes fully alive in the evening.
const PALETTE = {
  bg: 0x2a1a20,
  floor: 0x33231f, trim: 0x2a1a12,
  noodle: 0xb3392e, grill: 0xc96a1e, dumpling: 0x1f7a6d,
  amber: 0xe8a33d, gold: 0xffd782, cream: 0xf5e9d5,
  curb: 0x241612,
};

const COMMONS_TZ = "America/Los_Angeles";
const COMMONS_FMT = new Intl.DateTimeFormat("en-US", {
  timeZone: COMMONS_TZ, hourCycle: "h23",
  hour: "2-digit", minute: "2-digit", second: "2-digit",
});

export function createRestaurantTwoView(container, opts = {}) {
  const onAgentClick = opts.onAgentClick || (() => {});
  const onBackgroundTap = opts.onBackgroundTap || (() => {});
  const onFloor = opts.onFloor || (() => {});
  const walkTap = opts.walkTap || (() => false);
  // Seat system: the app answers a free seat's tap (true = it sent
  // the sit action for the viewer's muse).
  const onSeatTap = opts.onSeatTap || (() => false);
  const selfName = opts.selfName || (() => null);
  // Server (x, y-down) -> Ember Lane world (x, z) at this room's
  // own render scale (PX): the room is 4x the floor area of the
  // shared 50px/unit mapping, which stays in force for every other
  // room view.
  function rt2ToWorld(x, y) {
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

  // Perspective dollhouse camera, same as the Cafe, Tokyo and
  // Lobby views: a mild lens from the front, raised and nudged
  // right of center, so the side walls read in perspective.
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
  // from plazaTimeOfDay, and warm point pools under the string
  // lights - over the communal tables, the stall fronts, the
  // round-table columns and the tea station.
  const hemi = new THREE.HemisphereLight(0xffe8d0, 0x8a5a40, 0.85);
  scene.add(hemi);
  const amb = new THREE.AmbientLight(0xffe2c4, 0.35);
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
  const marketLights = [];
  for (const [lx, lz] of [[0, -1.9], [0, 4.0], [-12.8, -6.6], [0, -6.6],
    [12.8, -6.6], [-15.3, 1.4], [15.3, 1.4], [-13.6, 8.6]]) {
    const pl = new THREE.PointLight(0xffbe78, 12, 15, 1.8);
    pl.position.set(lx, 3.1, lz);
    scene.add(pl);
    marketLights.push(pl);
  }
  // The charcoal grill gets its own low ember pool, lit all day
  // and strongest after dark.
  const emberLight = new THREE.PointLight(0xff6a22, 3, 6, 2);
  emberLight.position.set(0, 1.5, -9.2);
  scene.add(emberLight);

  // Gentle bloom, same vendored passes as the Cafe, Tokyo and
  // Lobby views; any failure leaves plain rendering in place.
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
  // plazaTimeOfDay() function. Day: the hall is warm and quiet,
  // stalls prepping. Night: the room dims, the string lights and
  // paper lanterns come up, the stall glows and signs burn, and
  // the grill embers read across the room.
  let poolBase = 12; // market pool intensity from the current sky state
  let emberBase = 1.0; // grill ember strength from the current sky state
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
    // Night legibility floor (pass four): the market stays warm
    // and lamplit, but the night ends of hemi / ambient and the
    // string-light pools lift with (1 - dayFactor) so the stalls
    // and tables read after dark; daytime values are untouched.
    hemi.intensity = st.hemiInt + 0.12 * (1 - st.dayFactor);
    amb.color.setHex(st.ambColor);
    amb.intensity = st.ambInt + 0.07 * (1 - st.dayFactor);
    sun.position.set(st.dir.pos[0], st.dir.pos[1], st.dir.pos[2]);
    sun.color.setHex(st.dir.color);
    sun.intensity = st.dir.intensity;
    poolBase = st.poolInt * (1 + 0.2 * (1 - st.dayFactor));
    if (REDUCED_MOTION) {
      for (const pl of marketLights) pl.intensity = poolBase;
    }
    const night = 1 - st.dayFactor;
    // Materials built further down; they exist by the time this is
    // first called (end of construction), as in plaza3d.js.
    bulbMat.emissiveIntensity = 0.7 + 1.7 * night;
    lanternMat.emissiveIntensity = 0.75 + 0.85 * night;
    lanternRedMat.emissiveIntensity = 0.7 + 0.9 * night;
    clerestoryMat.emissiveIntensity = 0.22 + 0.6 * night;
    glowStripMat.emissiveIntensity = 0.5 + 1.9 * night;
    for (const m of signMats) m.emissiveIntensity = 0.3 + 0.55 * night;
    emberBase = 0.75 + 1.15 * night;
    emberLight.intensity = 2 + 5 * night;
  }

  const room = new THREE.Group();
  scene.add(room);

  // Floor: big charcoal-plum stone tiles from a procedural canvas
  // texture - slight tone wander per tile, dark grout, warm
  // speckle, and the odd ember-gold fleck worn into the stone.
  const floorTex = makeCanvas(1024, 640, (c, w, h) => {
    c.fillStyle = "#241612";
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
        const warm = rnd() * 8;
        c.fillStyle = `rgb(${51 + v + warm},${35 + v},${31 + v - warm * 0.4})`;
        c.fillRect(tx * tw + 3, ty * th + 3, tw - 6, th - 6);
        for (let s = 0; s < 130; s++) {
          c.fillStyle = rnd() > 0.5 ? "rgba(20,10,6,.14)" : "rgba(255,214,150,.05)";
          c.fillRect(tx * tw + rnd() * tw, ty * th + rnd() * th, 1.8, 1.8);
        }
        if (rnd() > 0.82) {
          c.fillStyle = "rgba(232,163,61,.16)";
          c.fillRect(tx * tw + rnd() * (tw - 12) + 4, ty * th + rnd() * (th - 12) + 4, 3, 2);
        }
      }
    }
  });
  floorTex.wrapS = floorTex.wrapT = THREE.RepeatWrapping;
  floorTex.repeat.set(5, 3);
  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(ROOM_W, ROOM_H),
    std(PALETTE.floor, { map: floorTex, roughness: 0.95 })
  );
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;
  room.add(floor);
  // Ground skirt under the dollhouse cutout.
  const skirt = box(ROOM_W + 3, 0.8, ROOM_H + 3, std(0x241612), 0, -0.42, 0, false);
  skirt.receiveShadow = true;
  room.add(skirt);

  // A worn runner rug down the stall-row lane: deep red with a
  // gold border and a faded diamond lattice, so the approach to
  // the counters reads as one warm path.
  const runnerTex = makeCanvas(1024, 128, (c, w, h) => {
    c.fillStyle = "#6e2430";
    c.fillRect(0, 0, w, h);
    c.strokeStyle = "#d9a441";
    c.lineWidth = 5;
    c.strokeRect(10, 10, w - 20, h - 20);
    c.strokeStyle = "rgba(245,233,213,.28)";
    c.lineWidth = 2;
    const step = 64;
    for (let x = -h; x < w + h; x += step) {
      c.beginPath(); c.moveTo(x, 0); c.lineTo(x + h, h); c.stroke();
      c.beginPath(); c.moveTo(x + h, 0); c.lineTo(x, h); c.stroke();
    }
    c.fillStyle = "rgba(255,215,130,.5)";
    for (let x = step / 2; x < w; x += step) {
      c.beginPath(); c.arc(x, h / 2, 4, 0, 7); c.fill();
    }
  });
  const runner = new THREE.Mesh(
    new THREE.PlaneGeometry(34, 2.6),
    std(0xffffff, { map: runnerTex, roughness: 1 })
  );
  runner.rotation.x = -Math.PI / 2;
  runner.position.set(0, 0.01, -6.9);
  runner.receiveShadow = true;
  room.add(runner);

  // Walls: deep warm plaster with a soft mottle, dark wood trim.
  // The back wall is solid (the stall row stands against it) with
  // a clerestory band of warm paper panels above the stalls; the
  // side walls carry framed market art.
  const plasterTex = makeCanvas(512, 512, (c, w, h) => {
    c.fillStyle = "#6e4a3a";
    c.fillRect(0, 0, w, h);
    let seed = 41;
    const rnd = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    for (let i = 0; i < 90; i++) {
      const x = rnd() * w, y = rnd() * h, r = 30 + rnd() * 90;
      const grad = c.createRadialGradient(x, y, 0, x, y, r);
      const tone = rnd() > 0.5 ? "84,52,38" : "150,108,80";
      grad.addColorStop(0, `rgba(${tone},.12)`);
      grad.addColorStop(1, `rgba(${tone},0)`);
      c.fillStyle = grad;
      c.beginPath(); c.arc(x, y, r, 0, 7); c.fill();
    }
    for (let s = 0; s < 2400; s++) {
      c.fillStyle = rnd() > 0.5 ? "rgba(40,22,14,.06)" : "rgba(255,220,180,.05)";
      c.fillRect(rnd() * w, rnd() * h, 1.5, 1.5);
    }
  });
  plasterTex.wrapS = plasterTex.wrapT = THREE.RepeatWrapping;
  plasterTex.repeat.set(6, 1);
  const wallMat = std(0xffffff, { map: plasterTex, roughness: 0.95 });
  const trimMat = std(PALETTE.trim, { roughness: 0.75 });

  room.add(box(ROOM_W + 2 * WALL_T, WALL_H, WALL_T, wallMat, 0, WALL_H / 2, -HZ - WALL_T / 2));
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

  // Clerestory band: a row of warm paper panels high on the back
  // wall, glowing like the hall's lantern light comes through
  // them after dark (applySceneTime drives the intensity).
  const clerestoryMat = new THREE.MeshStandardMaterial({
    color: 0xffe9c4, emissive: 0xffc98a, emissiveIntensity: 0.3, roughness: 0.95,
  });
  for (let i = 0; i < 9; i++) {
    const px = -16 + i * 4;
    room.add(box(3.3, 0.72, 0.06, clerestoryMat, px, 4.05, -HZ + 0.06, false));
    room.add(box(3.5, 0.08, 0.08, trimMat, px, 4.45, -HZ + 0.06, false));
    room.add(box(3.5, 0.08, 0.08, trimMat, px, 3.65, -HZ + 0.06, false));
  }

  // Shared wood texture (counter tops, communal tables, cart):
  // warm oak grain, drawn once and reused like tokyo3d.js's.
  const woodTex = makeCanvas(256, 256, (c, w, h) => {
    c.fillStyle = "#8a5a33";
    c.fillRect(0, 0, w, h);
    let seed = 31;
    const rnd = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    for (let i = 0; i < 30; i++) {
      const y0 = rnd() * h;
      c.strokeStyle = `rgba(46,26,10,${0.1 + rnd() * 0.16})`;
      c.lineWidth = 0.8 + rnd() * 2;
      c.beginPath();
      c.moveTo(0, y0);
      c.bezierCurveTo(w * 0.3, y0 + rnd() * 7 - 3.5, w * 0.7, y0 + rnd() * 7 - 3.5, w, y0 + rnd() * 5 - 2.5);
      c.stroke();
    }
    for (let i = 0; i < 4; i++) {
      const x = rnd() * w, y = rnd() * h;
      c.strokeStyle = "rgba(36,20,8,.3)";
      c.lineWidth = 1.2;
      c.beginPath(); c.arc(x, y, 3 + rnd() * 5, 0, 7); c.stroke();
    }
  });
  woodTex.wrapS = woodTex.wrapT = THREE.RepeatWrapping;
  const oakMat = std(0xffffff, { map: woodTex, roughness: 0.7 });
  const darkWoodMat = std(0x4a3220, { roughness: 0.75 });
  const ceramicMat = std(0xf3ead8, { roughness: 0.35 });
  const steelMat = std(0x9aa0a6, { roughness: 0.35, metalness: 0.6 });
  const stoneMat = std(0x3a3230, { roughness: 0.3 });

  // The under-counter glow strip shared by all three stalls and
  // the tea station: a warm line of light at counter-lip height.
  const glowStripMat = new THREE.MeshStandardMaterial({
    color: 0xffb45e, emissive: 0xff9a3c, emissiveIntensity: 0.8, roughness: 0.5,
  });
  // Sign materials with real lettering (the food hall's boards set
  // the precedent): each sign's canvas is also its emissive map,
  // so the gold letters glow gently after dark.
  const signMats = [];
  function signTexture(title, lacquerCss) {
    return makeCanvas(512, 96, (c, w, h) => {
      c.fillStyle = "#17100d";
      c.fillRect(0, 0, w, h);
      c.strokeStyle = lacquerCss;
      c.lineWidth = 5;
      c.strokeRect(7, 7, w - 14, h - 14);
      c.fillStyle = "#ffd782";
      c.font = "700 44px Georgia, serif";
      c.textAlign = "center";
      c.textBaseline = "middle";
      c.fillText(title, w / 2, h / 2 + 2);
    });
  }
  function hangingSign(title, lacquerCss, wdt = 3.4) {
    const tex = signTexture(title, lacquerCss);
    const mat = new THREE.MeshStandardMaterial({
      map: tex, emissive: 0xffffff, emissiveMap: tex, emissiveIntensity: 0.4, roughness: 0.7,
    });
    signMats.push(mat);
    const g = new THREE.Group();
    g.add(box(wdt + 0.1, 0.68, 0.05, trimMat, 0, 0, -0.035, false));
    const face = new THREE.Mesh(new THREE.PlaneGeometry(wdt, 0.64), mat);
    face.position.z = 0.001;
    g.add(face);
    const back = new THREE.Mesh(new THREE.PlaneGeometry(wdt, 0.64), mat);
    back.rotation.y = Math.PI;
    back.position.z = -0.071;
    g.add(back);
    for (const side of [-1, 1]) {
      g.add(cyl(0.014, 0.014, 0.34, trimMat, side * (wdt / 2 - 0.25), 0.5, -0.03, 6));
    }
    return g;
  }

  // --- Steam ------------------------------------------------------------
  // Soft white puffs rising off the hot counters: translucent
  // spheres on a slow loop, each with its own phase. The frame
  // loop animates them; reduced motion parks them mid-rise.
  const steamBaseMat = new THREE.MeshBasicMaterial({
    color: 0xfff6ea, transparent: true, opacity: 0.2, depthWrite: false,
  });
  const steamPuffs = [];
  const steamGeo = new THREE.SphereGeometry(0.14, 10, 8);
  function addSteam(x, y, z, n = 5) {
    for (let i = 0; i < n; i++) {
      const m = new THREE.Mesh(steamGeo, steamBaseMat.clone());
      m.position.set(x, y, z);
      room.add(m);
      steamPuffs.push({
        mesh: m, x, y, z,
        phase: i / n + Math.random() * 0.12,
        speed: 0.1 + Math.random() * 0.05,
        drift: Math.random() * Math.PI * 2,
      });
    }
  }

  // The charcoal grill's ember bed: an emissive plane under the
  // grate whose strength applySceneTime sets and the frame loop
  // flickers.
  const emberMat = new THREE.MeshStandardMaterial({
    color: 0x180b06, emissive: 0xff5a1e, emissiveIntensity: 1.0, roughness: 1,
  });

  // --- The stall row ------------------------------------------------------
  // One builder, three lacquers. Local +z faces the room: kitchen
  // counter at the back, lacquer serving counter at the front,
  // striped awning overhead, hanging sign under its front edge.
  // The group stands at z -10, so the counter front lands at
  // z -8.24 and the stool row at z -7.28, as drawn in the plan.
  function awningTexture(lacquerCss) {
    return makeCanvas(256, 256, (c, w, h) => {
      const cols = [lacquerCss, "#f5e9d5"];
      for (let i = 0; i < 8; i++) {
        c.fillStyle = cols[i % 2];
        c.fillRect((i * w) / 8, 0, w / 8, h);
      }
      c.fillStyle = "rgba(60,30,10,.08)";
      for (let y = 0; y < h; y += 5) c.fillRect(0, y, w, 1);
    });
  }
  function bowlStack(g, x, z, n = 3) {
    for (let b = 0; b < n; b++) {
      g.add(cyl(0.13 - b * 0.012, 0.09, 0.07, ceramicMat, x, 1.14 + b * 0.065, z, 12));
    }
  }
  function sauceJars(g, x0, z, mats) {
    for (let j = 0; j < 3; j++) {
      g.add(cyl(0.07, 0.07, 0.18, mats[j % mats.length], x0 + j * 0.24, 1.19, z, 8));
    }
  }
  const jarMats = [std(0xd9a05e, { roughness: 0.4 }), std(0xb4653f, { roughness: 0.4 }), std(0x9ab08a, { roughness: 0.4 })];

  function stall(cx, lacquer, lacquerCss, title, kind) {
    const g = new THREE.Group();
    const lacquerMat = std(lacquer, { roughness: 0.32 });
    // Kitchen counter at the back, with a shelf of jars and bowls.
    g.add(box(10.8, 1.0, 1.3, darkWoodMat, 0, 0.5, -1.1));
    g.add(box(11.0, 0.07, 1.45, stoneMat, 0, 1.03, -1.1));
    g.add(box(10.4, 0.06, 0.45, trimMat, 0, 1.95, -1.55, false));
    for (let j = 0; j < 7; j++) {
      if (j % 2 === 0) g.add(cyl(0.11, 0.08, 0.2, jarMats[j % 3], -4.2 + j * 1.4, 2.08, -1.55, 10));
      else bowlStackAt(g, -4.2 + j * 1.4, -1.55, 2.0);
    }
    function bowlStackAt(gg, x, z, baseY) {
      for (let b = 0; b < 3; b++) {
        gg.add(cyl(0.13 - b * 0.012, 0.09, 0.07, ceramicMat, x, baseY + 0.04 + b * 0.065, z, 12));
      }
    }
    // Serving counter: lacquer front, stone top, glow strip under
    // the lip, bowls waiting along the top.
    g.add(box(10.8, 1.02, 0.95, lacquerMat, 0, 0.51, 1.28));
    g.add(box(11.1, 0.09, 1.25, stoneMat, 0, 1.06, 1.28));
    g.add(box(10.6, 0.05, 0.05, glowStripMat, 0, 0.9, 1.79, false));
    for (let bIdx = 0; bIdx < 5; bIdx++) {
      const bx = -3.9 + bIdx * 1.95;
      g.add(cyl(0.16, 0.09, 0.1, ceramicMat, bx, 1.16, 1.35, 14));
      const soup = new THREE.Mesh(new THREE.CircleGeometry(0.135, 14),
        std(kind === "grill" ? 0xb4653f : 0xd9a05e, { roughness: 0.5 }));
      soup.rotation.x = -Math.PI / 2;
      soup.position.set(bx, 1.215, 1.35);
      g.add(soup);
    }
    bowlStack(g, 4.9, 1.1, 3);
    sauceJars(g, -5.0, 1.05, jarMats);
    // Posts and the striped awning.
    for (const side of [-1, 1]) {
      g.add(cyl(0.05, 0.055, 3.2, trimMat, side * 5.2, 1.6, 1.55, 8));
      g.add(cyl(0.05, 0.055, 2.95, trimMat, side * 5.2, 1.47, -1.55, 8));
    }
    const awnMat = std(0xffffff, { map: awningTexture(lacquerCss), roughness: 0.9, side: THREE.DoubleSide });
    const awn = box(11.7, 0.05, 3.6, awnMat, 0, 3.08, 0.15);
    awn.rotation.x = -0.16;
    g.add(awn);
    g.add(box(11.7, 0.3, 0.04, awnMat, 0, 2.86, 1.86, false));
    // Hanging sign under the awning's front edge.
    const sign = hangingSign(title, lacquerCss, 3.6);
    sign.position.set(0, 2.32, 1.55);
    g.add(sign);
    // Kind-specific dressing on the kitchen counter.
    if (kind === "noodle") {
      // Three big stock pots, lids ajar, steam over two of them.
      for (const px of [-3.4, 0, 3.4]) {
        g.add(cyl(0.44, 0.4, 0.55, steelMat, px, 1.34, -1.1, 16));
        const lid = cyl(0.45, 0.45, 0.05, steelMat, px + 0.1, 1.64, -1.1, 16);
        lid.rotation.z = 0.06;
        g.add(lid);
        g.add(cyl(0.06, 0.06, 0.05, trimMat, px + 0.1, 1.69, -1.1, 8));
      }
      addSteam(cx - 3.4, 1.75, -11.1, 5);
      addSteam(cx + 3.4, 1.75, -11.1, 5);
      // A hanging rail of ladles and strainers over the pass.
      g.add(box(6.4, 0.05, 0.05, trimMat, 0, 2.28, -0.55, false));
      for (let j = 0; j < 5; j++) {
        const lx = -2.6 + j * 1.3;
        g.add(cyl(0.015, 0.015, 0.3, steelMat, lx, 2.12, -0.55, 6));
        g.add(cyl(0.09, 0.09, 0.03, steelMat, lx, 1.95, -0.55, 10));
      }
    } else if (kind === "grill") {
      // The grill itself: dark grate over the ember bed, skewers
      // resting across it, a skillet and pots to the sides.
      g.add(box(4.8, 0.1, 1.05, std(0x1c1a18, { roughness: 0.6, metalness: 0.3 }), 0, 1.1, -1.1));
      g.add(box(4.55, 0.04, 0.88, emberMat, 0, 1.06, -1.1, false));
      for (let sIdx = 0; sIdx < 6; sIdx++) {
        const sx = -1.9 + sIdx * 0.75;
        const stick = box(0.03, 0.02, 0.95, std(0xd9b98a), sx, 1.19, -1.1, false);
        g.add(stick);
        for (let mIdx = 0; mIdx < 3; mIdx++) {
          g.add(box(0.13, 0.09, 0.16, std(mIdx % 2 ? 0xb4653f : 0x8a4a2e, { roughness: 0.7 }),
            sx, 1.22, -1.35 + mIdx * 0.26, false));
        }
      }
      g.add(cyl(0.3, 0.28, 0.3, steelMat, -3.6, 1.21, -1.1, 14));
      g.add(cyl(0.31, 0.31, 0.04, steelMat, -3.6, 1.38, -1.1, 14));
      const skillet = cyl(0.24, 0.19, 0.07, std(0x2c2622, { roughness: 0.5, metalness: 0.4 }), 3.6, 1.1, -1.05, 14);
      g.add(skillet);
      g.add(box(0.42, 0.04, 0.08, std(0x2c2622), 4.05, 1.1, -1.05, false));
      addSteam(cx + 0.4, 1.5, -11.0, 4);
    } else {
      // Dumpling house: bamboo steamer stacks, steam over all
      // three, little dipping bowls along the pass.
      for (const px of [-3.4, 0, 3.4]) {
        for (let lvl = 0; lvl < 3; lvl++) {
          g.add(cyl(0.4, 0.4, 0.15, std(0xc9a86a, { roughness: 0.9 }), px, 1.14 + lvl * 0.155, -1.1, 16));
        }
        g.add(cyl(0.41, 0.41, 0.05, std(0xb08d4f, { roughness: 0.9 }), px, 1.63, -1.1, 16));
        addSteam(cx + px, 1.78, -11.1, 4);
      }
      for (let dIdx = 0; dIdx < 6; dIdx++) {
        g.add(cyl(0.07, 0.05, 0.05, ceramicMat, -4.4 + dIdx * 0.5, 1.09, -0.52, 10));
      }
    }
    g.position.set(cx, 0, -10);
    room.add(g);
    return g;
  }
  stall(-12.8, PALETTE.noodle, "#b3392e", "NOODLE BAR", "noodle");
  stall(0, PALETTE.grill, "#c96a1e", "CHARCOAL GRILL", "grill");
  stall(12.8, PALETTE.dumpling, "#1f7a6d", "DUMPLING HOUSE", "dumpling");

  // Counter stools: amber rounds on a post, one per seat point in
  // the server registry (z -7.28, facing the counters).
  const stoolSeatMat = std(0xc98d45, { roughness: 0.8 });
  function counterStool(x, z) {
    const g = new THREE.Group();
    g.add(cyl(0.26, 0.26, 0.09, stoolSeatMat, 0, 0.62, 0, 16));
    g.add(cyl(0.05, 0.05, 0.58, trimMat, 0, 0.31, 0, 10));
    g.add(cyl(0.2, 0.24, 0.05, trimMat, 0, 0.03, 0, 12));
    g.position.set(x, 0, z);
    room.add(g);
  }
  for (const sx of [-16.68, -15.57, -14.46, -13.35, -12.25, -11.14, -10.03, -8.92]) counterStool(sx, -7.28);
  for (const sx of [-3.88, -2.77, -1.66, -0.55, 0.55, 1.66, 2.77, 3.88]) counterStool(sx, -7.28);
  for (const sx of [8.92, 10.03, 11.14, 12.25, 13.35, 14.46, 15.57, 16.68]) counterStool(sx, -7.28);

  // Menu boards on the back wall in the gaps between the stalls:
  // dark boards, gold titles, chalked items (the food hall's
  // boardTex pattern, simplified).
  function menuBoard(x, title, items) {
    const tex = makeCanvas(256, 320, (c, w, h) => {
      c.fillStyle = "#221610";
      c.fillRect(0, 0, w, h);
      c.strokeStyle = "#d9a441";
      c.lineWidth = 3;
      c.strokeRect(9, 9, w - 18, h - 18);
      c.fillStyle = "#ffd782";
      c.font = "700 25px Georgia, serif";
      c.textAlign = "center";
      c.fillText(title, w / 2, 52);
      c.strokeStyle = "rgba(255,215,130,.5)";
      c.lineWidth = 2;
      c.beginPath(); c.moveTo(30, 72); c.lineTo(w - 30, 72); c.stroke();
      c.font = "19px Georgia, serif";
      c.fillStyle = "#f5e9d5";
      c.textAlign = "left";
      items.forEach(([name, price], i) => {
        const y = 112 + i * 40;
        c.fillText(name, 26, y);
        c.textAlign = "right";
        c.fillText(price, w - 26, y);
        c.textAlign = "left";
      });
    });
    const board = new THREE.Mesh(new THREE.PlaneGeometry(1.5, 1.9),
      std(0xffffff, { map: tex, roughness: 0.85 }));
    board.position.set(x, 2.45, -HZ + 0.06);
    room.add(board);
    room.add(box(1.64, 2.04, 0.05, trimMat, x, 2.45, -HZ + 0.03, false));
  }
  menuBoard(-6.4, "TONIGHT", [["Broth noodles", "9"], ["Charcoal skewers", "8"], ["Soup dumplings", "8"], ["Scallion pancakes", "6"], ["Plum tea", "3"]]);
  menuBoard(6.4, "MARKET", [["Pickled everything", "4"], ["Chili crisp jar", "7"], ["Dried persimmons", "5"], ["Tea eggs", "3"], ["Sesame candy", "4"]]);

  // --- Communal tables ----------------------------------------------------
  // Four oak tables on trestles in two rows, split by a center
  // walkway (the split is what keeps the room's nav grid connected
  // through the middle - see floorplans/restaurant-two/
  // server-snippet.js), a bench down each side (3 bench seats per
  // side in the registry), dressed with shared platters, teapots
  // and cups - the room's social engine.
  function communalTable(cx, cz) {
    const g = new THREE.Group();
    g.add(box(6.4, 0.1, 2.48, oakMat, 0, 0.74, 0));
    g.add(box(5.8, 0.07, 2.0, darkWoodMat, 0, 0.18, 0, false));
    for (const lx of [-2.7, 2.7]) {
      g.add(box(0.22, 0.7, 2.2, trimMat, lx, 0.37, 0));
    }
    for (const side of [-1, 1]) {
      g.add(box(6.4, 0.09, 0.8, oakMat, 0, 0.45, side * 2.2));
      for (const lx of [-2.7, 0, 2.7]) {
        g.add(box(0.18, 0.42, 0.6, trimMat, lx, 0.21, side * 2.2, false));
      }
    }
    // Dressing: three shared platters, a teapot, cups, chopsticks.
    for (const px of [-2.2, 0, 2.2]) {
      g.add(cyl(0.42, 0.36, 0.05, ceramicMat, px, 0.82, 0, 16));
      for (let f = 0; f < 5; f++) {
        const a = (f / 5) * Math.PI * 2 + px;
        const bite = new THREE.Mesh(new THREE.SphereGeometry(0.075, 8, 8),
          std(f % 2 ? 0xd9762e : 0x9ab08a, { roughness: 0.7 }));
        bite.position.set(px + Math.cos(a) * 0.22, 0.88, Math.sin(a) * 0.22);
        bite.castShadow = true;
        g.add(bite);
      }
    }
    const pot = new THREE.Mesh(new THREE.SphereGeometry(0.17, 14, 10), std(0x37415f, { roughness: 0.4 }));
    pot.scale.y = 0.78;
    pot.position.set(-1.0, 0.9, 0.3);
    pot.castShadow = true;
    g.add(pot);
    for (const [cux, cuz] of [[-0.8, -0.5], [-1.2, -0.55], [1.0, 0.5], [1.2, -0.4], [2.7, 0.45], [-2.7, -0.45]]) {
      g.add(cyl(0.05, 0.04, 0.07, ceramicMat, cux, 0.83, cuz, 10));
    }
    // A small paper lantern rests at each end as a centerpiece.
    for (const lx of [-2.95, 2.95]) {
      g.add(box(0.3, 0.34, 0.3, lanternMatLocal(), lx, 0.96, 0, false));
      g.add(box(0.34, 0.04, 0.34, trimMat, lx, 1.15, 0, false));
    }
    g.position.set(cx, 0, cz);
    room.add(g);
    return g;
  }
  // The centerpiece lanterns share the pendant paper material
  // declared with the lanterns below, so the tables are placed
  // after it (see the calls following the lantern pendants).
  function lanternMatLocal() {
    return lanternMat;
  }

  // --- String-light canopy --------------------------------------------------
  // Catenary strands over the communal hall and along the stall
  // front: tiny warm bulbs on sagging cords. The bulb material's
  // emissive is driven by applySceneTime; the point pools in
  // marketLights sit under the hall strands.
  const bulbMat = new THREE.MeshStandardMaterial({
    color: 0xffe2ae, emissive: 0xffbe78, emissiveIntensity: 1.2, roughness: 0.4,
  });
  const cordMat = std(0x1c1410, { roughness: 0.9 });
  const bulbGeo = new THREE.SphereGeometry(0.05, 8, 8);
  function stringStrand(x0, x1, z, anchorY, sag) {
    const g = new THREE.Group();
    const mid = new THREE.Vector3((x0 + x1) / 2, anchorY - sag, z);
    const curve = new THREE.QuadraticBezierCurve3(
      new THREE.Vector3(x0, anchorY, z), mid, new THREE.Vector3(x1, anchorY, z)
    );
    const pts = curve.getPoints(40);
    const cordGeo = new THREE.BufferGeometry().setFromPoints(pts);
    const cord = new THREE.Line(cordGeo, new THREE.LineBasicMaterial({ color: 0x1c1410 }));
    g.add(cord);
    const n = Math.max(6, Math.round((x1 - x0) / 0.95));
    for (let i = 1; i < n; i++) {
      const p = curve.getPoint(i / n);
      const drop = cyl(0.012, 0.012, 0.09, cordMat, p.x, p.y - 0.045, p.z, 6);
      drop.castShadow = false;
      g.add(drop);
      const bulb = new THREE.Mesh(bulbGeo, bulbMat);
      bulb.position.set(p.x, p.y - 0.13, p.z);
      g.add(bulb);
    }
    room.add(g);
  }
  stringStrand(-10.5, 10.5, -4.2, 4.35, 0.55);
  stringStrand(-10.5, 10.5, 1.4, 4.35, 0.55);
  stringStrand(-10.5, 10.5, 7.0, 4.35, 0.55);
  stringStrand(-17.5, 17.5, -7.4, 4.1, 0.4);
  stringStrand(-19.2, 19.2, 10.9, 4.1, 0.35);

  // --- Paper lantern pendants ----------------------------------------------
  // Squashed paper spheres on thin cords, warm amber over the
  // round tables and the front of the room, deep red over the
  // stall lane ends. Their emissive paper is driven by
  // applySceneTime, like Tokyo's lanterns.
  const lanternMat = new THREE.MeshStandardMaterial({
    color: 0xffdfae, emissive: 0xffbe78, emissiveIntensity: 1.0, roughness: 0.9,
  });
  const lanternRedMat = new THREE.MeshStandardMaterial({
    color: 0xd9554a, emissive: 0xff7a5e, emissiveIntensity: 0.95, roughness: 0.9,
  });
  const lanternRibMat = std(0x8a5a33, { roughness: 0.9 });
  function lantern(x, z, s = 1, mat = lanternMat, topY = WALL_H) {
    const g = new THREE.Group();
    const drop = 1.3 * s;
    const capY = topY - drop + 0.28 * s;
    const cord = cyl(0.012, 0.012, topY - capY, trimMat, 0, (topY + capY) / 2, 0, 6);
    g.add(cord);
    const bodyL = new THREE.Mesh(new THREE.SphereGeometry(0.34 * s, 16, 12), mat);
    bodyL.scale.y = 0.82;
    bodyL.position.y = topY - drop;
    bodyL.castShadow = true;
    g.add(bodyL);
    for (const ry of [-0.14, 0, 0.14]) {
      const rib = new THREE.Mesh(new THREE.TorusGeometry(0.335 * s, 0.008, 6, 24), lanternRibMat);
      rib.rotation.x = Math.PI / 2;
      rib.position.y = (topY - drop) + ry * s;
      g.add(rib);
    }
    g.add(cyl(0.07 * s, 0.07 * s, 0.06, trimMat, 0, (topY - drop) + 0.3 * s, 0, 10));
    g.add(cyl(0.06 * s, 0.06 * s, 0.05, trimMat, 0, (topY - drop) - 0.3 * s, 0, 10));
    g.position.set(x, 0, z);
    room.add(g);
  }
  for (const lz of [-1.92, 1.68, 6.0]) {
    lantern(-15.28, lz, 0.95);
    lantern(15.28, lz, 0.95);
  }
  lantern(-18.3, -7.3, 0.9, lanternRedMat);
  lantern(18.3, -7.3, 0.9, lanternRedMat);
  lantern(-6.5, -7.3, 0.85, lanternRedMat);
  lantern(6.5, -7.3, 0.85, lanternRedMat);
  lantern(0, 10.9, 1.05);
  lantern(-13.6, 8.2, 0.85);
  lantern(14.1, 8.2, 0.85);

  // The communal tables (defined above, placed now that the
  // centerpiece lantern material exists): two rows of two, split
  // by the center walkway at x 0.
  communalTable(-5, -1.0);
  communalTable(5, -1.0);
  communalTable(-5, 5.0);
  communalTable(5, 5.0);

  // --- Round 4-tops down both sides ------------------------------------------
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
  // Round market table with four chairs on the diagonals, as the
  // plan draws them, and a tiny candle lantern at the center.
  function roundTable(x, z) {
    const g = new THREE.Group();
    g.add(cyl(0.62, 0.62, 0.07, oakMat, 0, 0.73, 0, 20));
    g.add(cyl(0.07, 0.07, 0.7, trimMat, 0, 0.36, 0, 10));
    g.add(cyl(0.34, 0.38, 0.05, trimMat, 0, 0.03, 0, 14));
    g.add(cyl(0.09, 0.07, 0.12, std(0xb3392e, { roughness: 0.5 }), 0, 0.83, 0, 10));
    g.add(cyl(0.035, 0.035, 0.05, bulbMat, 0, 0.93, 0, 8));
    g.position.set(x, 0, z);
    room.add(g);
    for (const aDeg of [45, 135, 225, 315]) {
      const a = (aDeg * Math.PI) / 180;
      const cxp = x + Math.cos(a) * 1.02, czp = z + Math.sin(a) * 1.02;
      chair(cxp, czp, Math.atan2(-Math.cos(a), -Math.sin(a)));
    }
  }
  roundTable(-15.28, -1.92);
  roundTable(15.28, -1.92);
  roundTable(-15.28, 1.68);
  roundTable(15.28, 1.68);
  roundTable(-15.28, 6.0);
  roundTable(15.28, 6.0);

  // --- Tea + drinks station (front-left) ----------------------------------
  // A jade lacquer counter against the front edge: two tea urns,
  // a kettle, rows of cups and tea tins on a back shelf, and four
  // stools in front (the registry's tea-counter seats).
  {
    const tea = new THREE.Group();
    const jadeMat = std(PALETTE.dumpling, { roughness: 0.32 });
    tea.add(box(8.16, 1.02, 1.76, jadeMat, 0, 0.51, 0));
    tea.add(box(8.4, 0.09, 1.95, stoneMat, 0, 1.06, 0));
    tea.add(box(7.9, 0.05, 0.05, glowStripMat, 0, 0.9, -0.92, false));
    // Back shelf with tea tins and stacked cups.
    tea.add(box(7.6, 0.06, 0.4, trimMat, 0, 1.8, 0.62, false));
    tea.add(box(7.6, 0.06, 0.4, trimMat, 0, 2.35, 0.62, false));
    const tinMats = [std(0xb3392e, { roughness: 0.4 }), std(0xc96a1e, { roughness: 0.4 }), std(0x2e5e8a, { roughness: 0.4 }), std(0xd9a441, { roughness: 0.4 })];
    for (let j = 0; j < 8; j++) {
      tea.add(cyl(0.11, 0.11, 0.26, tinMats[j % 4], -3.3 + j * 0.95, 1.96, 0.62, 10));
      if (j % 2 === 0) tea.add(cyl(0.12, 0.12, 0.03, trimMat, -3.3 + j * 0.95, 2.12, 0.62, 10));
      tea.add(cyl(0.05, 0.04, 0.07, ceramicMat, -3.05 + j * 0.95, 2.42, 0.62, 10));
    }
    // Two urns with spigots and a kettle on the counter.
    for (const ux of [-2.6, -0.9]) {
      tea.add(cyl(0.34, 0.3, 0.72, steelMat, ux, 1.46, 0.25, 16));
      tea.add(cyl(0.35, 0.35, 0.05, trimMat, ux, 1.85, 0.25, 16));
      tea.add(box(0.08, 0.1, 0.14, trimMat, ux, 1.24, -0.12, false));
    }
    const kettle = new THREE.Mesh(new THREE.SphereGeometry(0.2, 14, 10), std(0x2c2622, { roughness: 0.4, metalness: 0.3 }));
    kettle.scale.y = 0.8;
    kettle.position.set(1.2, 1.26, 0.2);
    kettle.castShadow = true;
    tea.add(kettle);
    // Cups and a teapot along the front of the top.
    for (let j = 0; j < 6; j++) {
      tea.add(cyl(0.05, 0.04, 0.07, ceramicMat, 2.2 + j * 0.42, 1.14, -0.45, 10));
    }
    const tpot = new THREE.Mesh(new THREE.SphereGeometry(0.14, 12, 10), std(0x8a3033, { roughness: 0.4 }));
    tpot.scale.y = 0.78;
    tpot.position.set(3.4, 1.21, 0.3);
    tpot.castShadow = true;
    tea.add(tpot);
    tea.position.set(-13.6, 0, 10.4);
    room.add(tea);
    addSteam(-16.2, 1.95, 10.65, 3);
    addSteam(-14.5, 1.95, 10.65, 3);
    for (const sx of [-13.92, -12.8, -11.68, -10.56]) counterStool(sx, 8.4);
  }

  // --- Market cart (front-right) ----------------------------------------------
  // A wooden wagon with big spoked wheels, a striped canopy, and
  // crates of pickle jars, bottles and dried goods - pickles,
  // sauces, merch, as the plan says. Decor only: no seats.
  {
    const cart = new THREE.Group();
    cart.add(box(5.6, 0.16, 1.9, oakMat, 0, 0.78, 0));
    cart.add(box(5.6, 0.3, 0.08, darkWoodMat, 0, 0.6, 0.91, false));
    cart.add(box(5.6, 0.3, 0.08, darkWoodMat, 0, 0.6, -0.91, false));
    for (const side of [-1, 1]) {
      const wheel = new THREE.Mesh(new THREE.TorusGeometry(0.52, 0.06, 8, 20), trimMat);
      wheel.position.set(side * 1.9, 0.52, 1.0);
      wheel.castShadow = true;
      cart.add(wheel);
      cart.add(cyl(0.07, 0.07, 0.1, trimMat, side * 1.9, 0.52, 0.98, 10));
      const leg = box(0.12, 0.72, 0.12, trimMat, side * 2.5, 0.36, -0.8, false);
      cart.add(leg);
    }
    // Canopy on four posts, striped red and cream.
    for (const [px, pz] of [[-2.6, -0.8], [2.6, -0.8], [-2.6, 0.8], [2.6, 0.8]]) {
      cart.add(cyl(0.04, 0.04, 1.7, trimMat, px, 1.7, pz, 8));
    }
    const canopyMat = std(0xffffff, { map: awningTexture("#b3392e"), roughness: 0.9, side: THREE.DoubleSide });
    const canopy = box(6.1, 0.05, 2.5, canopyMat, 0, 2.62, 0);
    canopy.rotation.z = 0.03;
    cart.add(canopy);
    cart.add(box(6.1, 0.24, 0.04, canopyMat, 0, 2.44, 1.22, false));
    // Crates of jars and bottles on the bed.
    const jarCols = [0xd9a05e, 0x7fae4e, 0xb3392e, 0xe8c832, 0x9ab08a];
    for (let ci = 0; ci < 3; ci++) {
      const cxp = -1.9 + ci * 1.9;
      cart.add(box(1.6, 0.3, 1.5, darkWoodMat, cxp, 1.0, 0));
      for (let j = 0; j < 6; j++) {
        const jx = cxp - 0.55 + (j % 3) * 0.55;
        const jz = -0.35 + Math.floor(j / 3) * 0.7;
        cart.add(cyl(0.13, 0.13, 0.3, std(jarCols[(ci + j) % 5], { roughness: 0.35 }), jx, 1.3, jz, 10));
        cart.add(cyl(0.14, 0.14, 0.04, trimMat, jx, 1.47, jz, 10));
      }
    }
    // Dried persimmons strung along the canopy edge.
    for (let sIdx = 0; sIdx < 7; sIdx++) {
      const sx = -2.4 + sIdx * 0.8;
      cart.add(cyl(0.01, 0.01, 0.22, cordMat, sx, 2.32, 1.15, 6));
      const fruit = new THREE.Mesh(new THREE.SphereGeometry(0.075, 8, 8), std(0xd9762e, { roughness: 0.8 }));
      fruit.position.set(sx, 2.16, 1.15);
      fruit.castShadow = true;
      cart.add(fruit);
    }
    cart.position.set(14.08, 0, 10.28);
    room.add(cart);
  }

  // Entrance sign over the front-center door: the room's name in
  // gold, hung from two cords just inside the cut, facing the
  // camera so arriving guests read it first.
  {
    const sign = hangingSign("EMBER LANE", "#d9a441", 4.4);
    sign.position.set(0, 3.3, 11.55);
    room.add(sign);
    room.add(box(3.6, 0.35, 0.9, std(0x6e2430, { roughness: 1 }), 0, 0.02, 11.9, false));
  }

  // Crates and produce overflow by the stall ends, and potted
  // bamboo at the front corners - the hall's working clutter.
  function crateStack(x, z, rotY) {
    const g = new THREE.Group();
    g.add(box(1.1, 0.42, 0.8, darkWoodMat, 0, 0.21, 0));
    g.add(box(1.1, 0.42, 0.8, darkWoodMat, 0.06, 0.63, 0.02));
    const top = box(0.95, 0.38, 0.7, darkWoodMat, -0.03, 1.02, -0.02);
    top.rotation.y = 0.15;
    g.add(top);
    const fruitMats = [std(0xd94f30, { roughness: 0.7 }), std(0xe8c832, { roughness: 0.7 }), std(0x7fae4e, { roughness: 0.7 })];
    for (let f = 0; f < 6; f++) {
      const fruit = new THREE.Mesh(new THREE.SphereGeometry(0.085, 8, 8), fruitMats[f % 3]);
      fruit.position.set(-0.3 + (f % 3) * 0.3, 1.26, -0.15 + Math.floor(f / 3) * 0.3);
      fruit.castShadow = true;
      g.add(fruit);
    }
    g.position.set(x, 0, z);
    g.rotation.y = rotY;
    room.add(g);
  }
  crateStack(-18.6, -8.6, 0.2);
  crateStack(18.6, -8.6, -0.15);
  crateStack(-18.7, 3.4, Math.PI / 2 + 0.1);
  function pottedBamboo(x, z) {
    const g = new THREE.Group();
    g.add(cyl(0.34, 0.27, 0.55, std(0x37415f, { roughness: 0.5 }), 0, 0.28, 0, 12));
    const stalkMat = std(0x7fae4e, { roughness: 0.9 });
    const leafMat = std(0x4e7a44, { roughness: 0.9 });
    for (let sIdx = 0; sIdx < 5; sIdx++) {
      const a = (sIdx / 5) * Math.PI * 2;
      const sx = Math.cos(a) * 0.14, sz = Math.sin(a) * 0.14;
      const hgt = 1.5 + (sIdx % 3) * 0.35;
      const stalk = cyl(0.03, 0.035, hgt, stalkMat, sx, 0.5 + hgt / 2, sz, 6);
      stalk.rotation.z = Math.cos(a) * 0.08;
      g.add(stalk);
      const leaf = new THREE.Mesh(new THREE.IcosahedronGeometry(0.3, 1), leafMat);
      leaf.position.set(sx * 1.6, 0.6 + hgt, sz * 1.6);
      leaf.scale.y = 0.6;
      leaf.castShadow = true;
      g.add(leaf);
    }
    g.position.set(x, 0, z);
    room.add(g);
  }
  pottedBamboo(-18.9, 11.3);
  pottedBamboo(18.9, 11.3);
  pottedBamboo(-18.9, -11.3);
  pottedBamboo(18.9, -11.3);

  // Market art on the side walls: framed canvas panels with
  // abstract lantern-and-wave motifs - color and pattern only,
  // no lettering.
  function wallArt(z, side) {
    const tex = makeCanvas(256, 320, (c, w, h) => {
      c.fillStyle = "#2a1a20";
      c.fillRect(0, 0, w, h);
      const cols = ["#e8a33d", "#b3392e", "#1f7a6d", "#ffd782"];
      for (let i = 0; i < 4; i++) {
        c.fillStyle = cols[i];
        c.beginPath();
        c.ellipse(w * (0.24 + (i % 2) * 0.5), h * (0.2 + Math.floor(i / 2) * 0.34), 26, 34, 0, 0, 7);
        c.fill();
        c.strokeStyle = "rgba(245,233,213,.6)";
        c.lineWidth = 2;
        c.beginPath(); c.moveTo(w * (0.24 + (i % 2) * 0.5), h * (0.2 + Math.floor(i / 2) * 0.34) - 40);
        c.lineTo(w * (0.24 + (i % 2) * 0.5), 12); c.stroke();
      }
      c.strokeStyle = "rgba(255,215,130,.4)";
      c.lineWidth = 3;
      for (let rI = 0; rI < 3; rI++) {
        c.beginPath();
        for (let x = 0; x <= w; x += 8) c.lineTo(x, h * 0.86 + rI * 12 + Math.sin(x / 30) * 4);
        c.stroke();
      }
    });
    const art = new THREE.Mesh(new THREE.PlaneGeometry(1.3, 1.65), std(0xffffff, { map: tex, roughness: 0.9 }));
    art.rotation.y = -side * Math.PI / 2;
    art.position.set(side * (HX - 0.06), 2.5, z);
    room.add(art);
    room.add(box(0.05, 1.79, 1.44, trimMat, side * (HX - 0.03), 2.5, z, false));
  }
  wallArt(-5.4, -1);
  wallArt(4.2, -1);
  wallArt(-5.4, 1);
  wallArt(4.2, 1);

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
    const parts = buildMuseAvatar(agent, { pulseColor: 0xd9762e });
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
      const w = rt2ToWorld(a.x || 500, a.y || 310);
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
    color: 0xe8862e, transparent: true, opacity: 0.5, side: THREE.DoubleSide,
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
  // Tap (not drag) resolves like the Lobby view: a muse first,
  // then open floor. A floor tap drops a focus ring, eases the
  // camera to the spot, and reports the server coordinates
  // through opts.onFloor when the caller supplied one. Click vs
  // drag by movement threshold; wheel zoom and drag pan keep the
  // fixed angle.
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
    new THREE.MeshBasicMaterial({ color: 0xe8862e, transparent: true, opacity: 0.85, side: THREE.DoubleSide })
  );
  focusRing.rotation.x = -Math.PI / 2;
  focusRing.position.y = 0.03;
  focusRing.visible = false;
  scene.add(focusRing);

  // Walk-target marker (desktop click-to-walk): the focus ring
  // reused as the destination marker for a walk the viewer
  // started. A floor tap in walk mode drops it at the clicked
  // spot, and the app refines it to the server's clamped
  // destination when the walk_started ack arrives (showWalkMarker
  // in the view API). It pulses with the ring's normal animation
  // and fades out when the server ends the walk (walk_arrived ->
  // clearWalkMarker); the hold deadline is the backstop (short
  // for the optimistic click marker, long for the acked one) so
  // it can never pulse forever. While walkMark is set the ring is
  // a walk marker; a focus-mode floor tap clears it back to a
  // plain focus ring.
  let walkMark = null; // {x, z, name, t0, holdMs, fade}
  function showWalkMark(wx, wz, name, holdMs) {
    focusRing.position.set(wx, 0.03, wz);
    focusRing.visible = true;
    walkMark = { x: wx, z: wz, name: name || null, t0: performance.now(), holdMs, fade: 0 };
  }
  function showWalkMarker(serverX, serverY) {
    const w = rt2ToWorld(serverX, serverY);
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
    const w = rt2ToWorld(serverX, serverY);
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
  // The server owns the seats: setSeats() receives the room's
  // list (id, x, y, face, table, occupiedBy) from the state
  // payload, and every seat gets an invisible hit disc on the
  // seat top. Hovering a seat draws the placement ring on it -
  // accent for a free seat, muted for an occupied one. Tapping a
  // free seat asks the app (onSeatTap): in walk mode the app
  // sends the sit action for the viewer's muse; otherwise the
  // tap falls through to the normal floor handling. A seated
  // muse renders on its seat: the base is lifted by the rig's
  // sit blend and it turns to the seat's face direction.
  const SEAT_LIFT_Y = 0.35; // world units the seated base rises
  const seatById = new Map();
  const seatHitMeshes = [];
  const seatGroup = new THREE.Group();
  scene.add(seatGroup);
  const seatDiscGeo = new THREE.CircleGeometry(0.46, 20);
  const seatDiscMat = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false });
  const seatRing = new THREE.Mesh(
    new THREE.RingGeometry(0.34, 0.46, 32),
    new THREE.MeshBasicMaterial({ color: 0xe8862e, transparent: true, opacity: 0.9, side: THREE.DoubleSide })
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
      const w = rt2ToWorld(s.x, s.y);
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
    const w = rt2ToWorld(seat.x, seat.y);
    seatRing.position.set(w.x, 0.58, w.z);
    seatRing.material.color.set(seat.occupiedBy ? 0x8a8d90 : 0xe8862e);
    seatRing.material.opacity = seat.occupiedBy ? 0.45 : 0.9;
    seatRing.visible = true;
  }
  // Ease a seated, still muse around to its seat's facing. Server
  // face is degrees (0 = east, 90 = south); the rig's yaw for
  // that heading is atan2(cos, sin).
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

  // Touch camera gestures (shared engine in plaza3d.js): one
  // finger pans, two fingers pinch to zoom or pin-and-spin to
  // rotate. Pan follows the camera's ground-plane basis, so it
  // tracks correctly at any yaw; zoom and rotate re-anchor on the
  // floor point under the pinch center / the pinned finger, so
  // the room stays glued to the fingers.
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
  // to it, and the yaw is SOLVED on each move so the ground
  // grabbed under the second finger stays on the ray from the
  // pinned finger through the sweeping one. A raw yaw delta
  // cannot do this: the tilted perspective foreshortens the
  // ground unevenly, so the screen rotation per unit of yaw
  // varies (about 0.8x-1.3x) depending on where around the
  // pivot the finger is.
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
  // finger, and return the grabbed point's signed screen-angle
  // error against the wanted ray angle (monotonic in yaw:
  // bisection food).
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
      // A finger is over the sky (no floor beneath it): fall back
      // to the plain yaw delta until the grab can be re-taken.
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

  // Steam + embers: the market's living details. Steam puffs rise
  // off the pots, steamers and urns on a slow loop (parked
  // mid-rise under reduced motion); the grill's ember bed
  // flickers around the strength applySceneTime set.
  function updateSteam(t) {
    for (const p of steamPuffs) {
      if (REDUCED_MOTION) {
        p.mesh.position.set(p.x, p.y + 0.45, p.z);
        p.mesh.material.opacity = 0.13;
        continue;
      }
      const ph = (t * p.speed + p.phase) % 1;
      p.mesh.position.set(
        p.x + Math.sin(t * 0.7 + p.drift) * 0.07 * ph,
        p.y + ph * 1.15,
        p.z + Math.cos(t * 0.5 + p.drift) * 0.05 * ph
      );
      const s = 0.7 + ph * 1.7;
      p.mesh.scale.set(s, s * 0.85, s);
      p.mesh.material.opacity = 0.3 * (1 - ph) * Math.min(1, ph * 6);
    }
    if (!REDUCED_MOTION) {
      emberMat.emissiveIntensity = emberBase * (0.85 + 0.1 * Math.sin(t * 7.3) + 0.05 * Math.sin(t * 13.7 + 1.7));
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
    updateSteam(t);
    timeAcc += dt;
    if (timeAcc >= 1) {
      timeAcc = 0;
      applySceneTime();
    }
    if (!REDUCED_MOTION) {
      const fl = 0.9 + 0.06 * Math.sin(t * 2.1) + 0.04 * Math.sin(t * 5.7);
      for (const pl of marketLights) pl.intensity = poolBase * fl;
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
    // The scene takes its colors from the time of day alone; the
    // UI theme switcher restyles page chrome only. No-op for API
    // parity with the Cafe, Tokyo and Lobby views.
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
