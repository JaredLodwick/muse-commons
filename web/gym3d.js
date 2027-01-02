// gym3d.js - isometric 3D gym view (room "gym").
// The Sunrise Club: a boutique wellness club inside the hotel,
// organized around the morning light. A full-width sunrise stretch
// terrace with two staggered rows of mats presses against
// floor-to-ceiling skyline windows along the north wall; the open
// training floor (dumbbell rack, workout benches, bikes, treadmills)
// fills the center; a glass-walled studio with a mirror wall sits
// east; the thermal corner (cedar sauna, round cold plunge,
// loungers) warms the south-east; reception, towel shelves and the
// juice bar greet you by the west entrance. Fixed dollhouse camera,
// procedural furniture, little Muse avatar characters - the same
// construction as plaza3d.js (the Cafe) and tokyo3d.js (the Tokyo
// lounge), which this module mirrors on purpose.
// Server world (1000x620, y-down) maps to floor units at this room's
// own scale: 1 unit = 25px (PX below, with gymToWorld inside
// createGymView) - the same 4x-floor treatment as the Cafe and
// Tokyo, so the shared serverToWorld mapping stays in force for
// the other rooms.
// Furniture footprints are mirrored in GYM_RECTS / GYM_CIRCLES in
// server/lobby.js (world size x 25) - keep them in sync.
import * as THREE from "./three.module.min.js";
import { plazaTimeOfDay } from "./plaza3d.js";
import { attachGestures, GESTURE_YAW_MAX, wrapAngleDelta } from "./plaza3d.js";
import { buildMuseAvatar, animateMuseRig, applyMuseColor, MUSE_PILL_Y, MUSE_ANCHOR_Y } from "./plaza3d.js";

const PX = 1 / 25; // server px -> world units (Gym's own scale)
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

// Sunrise Club palette: warm dawn - cream plaster, pale oak,
// terracotta, sage, brass-brown, with the thermal corner's cool
// stone and plunge teal as the one cool accent. Material colors
// never change: light and dark come from the time of day
// (plazaTimeOfDay), and the pendant glass and skyline emissives
// burn harder after dark.
const PALETTE = {
  bg: 0xf3ead9,
  floor: 0xe9dcc0, wall: 0xf7efdd, trim: 0x5a4a33,
  terra: 0xc96f4a, terraDeep: 0xa04e2c,
  sage: 0x8fa583, sageDeep: 0x5c7a4e,
  brass: 0xa8845c, stone: 0x9fb4ba, curb: 0x6a5138,
};

const COMMONS_TZ = "America/Los_Angeles";
const COMMONS_FMT = new Intl.DateTimeFormat("en-US", {
  timeZone: COMMONS_TZ, hourCycle: "h23",
  hour: "2-digit", minute: "2-digit", second: "2-digit",
});

export function createGymView(container, opts = {}) {
  const onAgentClick = opts.onAgentClick || (() => {});
  const onBackgroundTap = opts.onBackgroundTap || (() => {});
  const onFloor = opts.onFloor || (() => {});
  const walkTap = opts.walkTap || (() => false);
  // Seat system: the app answers a free seat's tap (true = it sent
  // the sit action for the viewer's muse).
  const onSeatTap = opts.onSeatTap || (() => false);
  const selfName = opts.selfName || (() => null);
  // Server (x, y-down) -> Gym world (x, z) at this room's own
  // render scale (PX): the room is 4x the floor area of the shared
  // 50px/unit mapping, which stays in force for every other room view.
  function gymToWorld(x, y) {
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

  // Lights: hemisphere + ambient fill, the sun/moon directional from
  // plazaTimeOfDay, warm point pools under the pendants and sconces,
  // and one steady warm light inside the sauna.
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
  for (const [lx, lz] of [[-16, -9.6], [0, -9.2], [16, -9.6], [0, 1.2],
    [14, -0.3], [-13.6, 9.4], [14.5, 8.6], [-15.2, 1.9]]) {
    const pl = new THREE.PointLight(0xffc98a, 12, 14, 1.8);
    pl.position.set(lx, 2.9, lz);
    scene.add(pl);
    lanternLights.push(pl);
  }
  const saunaLight = new THREE.PointLight(0xff9a4d, 3, 6, 1.8);
  saunaLight.position.set(11.6, 1.9, 7.36);
  scene.add(saunaLight);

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
  // plazaTimeOfDay() function. Day: the room is dawn-bright and the
  // skyline sits in morning gold. Night: the room dims, the pendant
  // glass warms up, the juice-bar strip comes on, and the sauna
  // glows like a coal.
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
    // Night legibility floor (pass four): the night ends of
    // hemi / ambient and the pendant pools lift with
    // (1 - dayFactor) so the terrace, studio and training floor
    // read after dark; daytime values are untouched.
    hemi.intensity = st.hemiInt + 0.14 * (1 - st.dayFactor);
    amb.color.setHex(st.ambColor);
    amb.intensity = st.ambInt + 0.08 * (1 - st.dayFactor);
    sun.position.set(st.dir.pos[0], st.dir.pos[1], st.dir.pos[2]);
    sun.color.setHex(st.dir.color);
    sun.intensity = st.dir.intensity;
    poolBase = st.poolInt * (1 + 0.25 * (1 - st.dayFactor));
    if (REDUCED_MOTION) {
      for (const pl of lanternLights) pl.intensity = poolBase;
    }
    const night = 1 - st.dayFactor;
    // Materials built further down; they exist by the time this is
    // first called (end of construction), as in plaza3d.js.
    skylineMat.emissiveIntensity = 0.5 + 0.8 * night;
    lanternMat.emissiveIntensity = 0.75 + 0.85 * night;
    sunDiscMat.emissiveIntensity = 0.3 + 0.9 * night;
    stripMat.emissiveIntensity = 0.3 + 2.0 * night;
    saunaLight.intensity = 3 + 5 * night;
  }

  const room = new THREE.Group();
  scene.add(room);

  // Floor: pale oak planks from a procedural canvas texture - long
  // boards, fine grain, a soft sheen variation per plank.
  const floorTex = makeCanvas(1024, 640, (c, w, h) => {
    c.fillStyle = "#e9dcc0";
    c.fillRect(0, 0, w, h);
    let seed = 17;
    const rnd = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    const pw = 128, ph = 64;
    for (let py = 0; py < h / ph; py++) {
      for (let px = 0; px < w / pw; px++) {
        const v = rnd() * 14 - 7;
        c.fillStyle = `rgb(${233 + v},${220 + v},${192 + v})`;
        c.fillRect(px * pw + 2, py * ph + 2, pw - 4, ph - 4);
        c.strokeStyle = "rgba(140,110,70,.16)";
        c.lineWidth = 1;
        for (let i = 0; i < 4; i++) {
          const gy = py * ph + 8 + rnd() * (ph - 16);
          c.beginPath();
          c.moveTo(px * pw + 5, gy);
          c.bezierCurveTo(px * pw + pw * 0.3, gy + rnd() * 3 - 1.5, px * pw + pw * 0.7, gy + rnd() * 3 - 1.5, px * pw + pw - 5, gy + rnd() * 2 - 1);
          c.stroke();
        }
      }
    }
    for (let s = 0; s < 1600; s++) {
      c.fillStyle = rnd() > 0.5 ? "rgba(150,120,80,.06)" : "rgba(255,252,240,.07)";
      c.fillRect(rnd() * w, rnd() * h, 1.6, 1.6);
    }
  });
  floorTex.wrapS = floorTex.wrapT = THREE.RepeatWrapping;
  floorTex.repeat.set(4, 2.5);
  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(ROOM_W, ROOM_H),
    std(PALETTE.floor, { map: floorTex, roughness: 0.9 })
  );
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;
  room.add(floor);
  // Ground skirt under the dollhouse cutout.
  const skirt = box(ROOM_W + 3, 0.8, ROOM_H + 3, std(0x6a5138), 0, -0.42, 0, false);
  skirt.receiveShadow = true;
  room.add(skirt);

  // Zone inlays: the terrace deck (warm boards), the studio floor
  // (sage), and the thermal corner (cool stone tiles) - thin planes
  // over the oak, the way Tokyo lays its tatami field.
  const deckTex = makeCanvas(512, 256, (c, w, h) => {
    c.fillStyle = "#f0dcb2";
    c.fillRect(0, 0, w, h);
    let seed = 23;
    const rnd = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    for (let x = 0; x < w; x += 32) {
      const v = rnd() * 12 - 6;
      c.fillStyle = `rgb(${240 + v},${220 + v},${178 + v})`;
      c.fillRect(x + 1.5, 0, 29, h);
    }
    c.strokeStyle = "rgba(150,118,74,.25)";
    c.lineWidth = 1;
    for (let s = 0; s < 300; s++) {
      const x = rnd() * w, y = rnd() * h;
      c.beginPath(); c.moveTo(x, y); c.lineTo(x + 12 + rnd() * 20, y); c.stroke();
    }
  });
  deckTex.wrapS = deckTex.wrapT = THREE.RepeatWrapping;
  deckTex.repeat.set(6, 1);
  const deck = new THREE.Mesh(
    new THREE.PlaneGeometry(38.6, 5.6),
    std(0xf6dcae, { map: deckTex, roughness: 0.95 })
  );
  deck.rotation.x = -Math.PI / 2;
  deck.position.set(0, 0.012, -8.76);
  deck.receiveShadow = true;
  room.add(deck);
  // Deck edge trim: a brass-brown nosing along the terrace step.
  room.add(box(38.6, 0.05, 0.12, std(PALETTE.trim), 0, 0.025, -5.93, false));

  const studioFloor = new THREE.Mesh(
    new THREE.PlaneGeometry(10.96, 10.48),
    std(0xdde7cf, { roughness: 1 })
  );
  studioFloor.rotation.x = -Math.PI / 2;
  studioFloor.position.set(13.96, 0.008, -0.28);
  studioFloor.receiveShadow = true;
  room.add(studioFloor);

  const tileTex = makeCanvas(512, 384, (c, w, h) => {
    c.fillStyle = "#b9cdd2";
    c.fillRect(0, 0, w, h);
    let seed = 31;
    const rnd = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    const tw = 64, th = 64;
    for (let ty = 0; ty < h / th; ty++) {
      for (let tx = 0; tx < w / tw; tx++) {
        const v = rnd() * 12 - 6;
        c.fillStyle = `rgb(${185 + v},${205 + v},${210 + v})`;
        c.fillRect(tx * tw + 2, ty * th + 2, tw - 4, th - 4);
      }
    }
    for (let s = 0; s < 1200; s++) {
      c.fillStyle = rnd() > 0.5 ? "rgba(90,120,128,.10)" : "rgba(255,255,255,.10)";
      c.fillRect(rnd() * w, rnd() * h, 1.6, 1.6);
    }
  });
  tileTex.wrapS = tileTex.wrapT = THREE.RepeatWrapping;
  tileTex.repeat.set(3, 2);
  const thermalFloor = new THREE.Mesh(
    new THREE.PlaneGeometry(10.96, 6.4),
    std(0xcfdde0, { map: tileTex, roughness: 0.6 })
  );
  thermalFloor.rotation.x = -Math.PI / 2;
  thermalFloor.position.set(13.96, 0.008, 8.64);
  thermalFloor.receiveShadow = true;
  room.add(thermalFloor);

  // Walls: warm cream plaster, brass-brown trim. The north wall is
  // built in segments around eight wide window openings; the dawn
  // skyline backdrop plane sits just behind it, outside the room.
  const plasterTex = makeCanvas(512, 512, (c, w, h) => {
    c.fillStyle = "#f9f2e2";
    c.fillRect(0, 0, w, h);
    let seed = 43;
    const rnd = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    for (let i = 0; i < 90; i++) {
      const x = rnd() * w, y = rnd() * h, r = 30 + rnd() * 90;
      const grad = c.createRadialGradient(x, y, 0, x, y, r);
      const tone = rnd() > 0.5 ? "224,208,176" : "255,252,244";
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
  const brassMat = std(PALETTE.brass, { roughness: 0.45, metalness: 0.45 });

  // Stylized skyline at dawn: gradient sky from deep plum to gold,
  // a low sun disc, layered tower silhouettes with warm lit windows.
  // Plain shapes only - no letters, no logos, no fake text.
  function skylineTexture(seedStart) {
    return makeCanvas(1024, 320, (c, w, h) => {
      const grad = c.createLinearGradient(0, 0, 0, h);
      grad.addColorStop(0, "#3a3f66");
      grad.addColorStop(0.4, "#8a5a74");
      grad.addColorStop(0.72, "#e8956d");
      grad.addColorStop(1, "#f7c873");
      c.fillStyle = grad;
      c.fillRect(0, 0, w, h);
      // The rising sun, low and left of center, with its halo.
      c.fillStyle = "rgba(255,224,150,.28)";
      c.beginPath(); c.arc(w * 0.36, h * 0.86, 74, 0, 7); c.fill();
      c.fillStyle = "rgba(255,236,175,.95)";
      c.beginPath(); c.arc(w * 0.36, h * 0.86, 40, 0, 7); c.fill();
      let seed = seedStart;
      const rnd = () => {
        seed = (seed * 16807) % 2147483647;
        return seed / 2147483647;
      };
      // Last stars fading in the upper sky.
      c.fillStyle = "rgba(255,252,240,.55)";
      for (let s = 0; s < 40; s++) c.fillRect(rnd() * w, rnd() * h * 0.3, 1.6, 1.6);
      // Two silhouette layers: far towers, then near towers.
      for (const layer of [{ base: 0.99, min: 0.3, max: 0.58, col: "#4a3a56" },
                           { base: 1.0, min: 0.2, max: 0.46, col: "#2c2438" }]) {
        let x = -10;
        while (x < w + 10) {
          const bw = 34 + rnd() * 58;
          const bh = h * (layer.min + rnd() * (layer.max - layer.min));
          c.fillStyle = layer.col;
          c.fillRect(x, h * layer.base - bh, bw, bh);
          // Lit windows, mostly warm.
          for (let wy = h * layer.base - bh + 8; wy < h * layer.base - 10; wy += 11) {
            for (let wx = x + 5; wx < x + bw - 6; wx += 10) {
              if (rnd() > 0.5) continue;
              c.fillStyle = rnd() > 0.85 ? "rgba(190,230,220,.9)" : "rgba(255,205,130,.92)";
              c.fillRect(wx, wy, 4.5, 6);
            }
          }
          x += bw + 4 + rnd() * 14;
        }
      }
    });
  }
  const skylineMat = new THREE.MeshStandardMaterial({
    color: 0x11131f, emissive: 0xffffff, roughness: 1,
    emissiveMap: skylineTexture(59), emissiveIntensity: 0.9,
  });
  const skyline = new THREE.Mesh(new THREE.PlaneGeometry(46, 6.4), skylineMat);
  skyline.position.set(0, 2.6, -HZ - 1.15);
  room.add(skyline);

  // North wall segments around the windows: a low sill strip, a
  // header strip, and the slim pillars between openings. Openings
  // run y 0.45 to 4.05 (nearly floor-to-ceiling), centered at
  // x -17.5, -12.5, ..., 17.5, each 4.5 wide.
  room.add(box(ROOM_W + 2 * WALL_T, 0.45, WALL_T, wallMat, 0, 0.225, -HZ - WALL_T / 2));
  room.add(box(ROOM_W + 2 * WALL_T, WALL_H - 4.05, WALL_T, wallMat, 0, (WALL_H + 4.05) / 2, -HZ - WALL_T / 2));
  for (const px of [-20, -15, -10, -5, 0, 5, 10, 15, 20]) {
    room.add(box(0.5, 3.6, WALL_T, wallMat, px, 2.25, -HZ - WALL_T / 2));
  }
  // East wall (solid; the studio mirror hangs inside it), the front
  // curb, cap trim and baseboards.
  room.add(box(WALL_T, WALL_H, ROOM_H, wallMat, HX + WALL_T / 2, WALL_H / 2, 0));
  room.add(box(ROOM_W + 2 * WALL_T, 0.9, WALL_T, std(PALETTE.curb), 0, 0.45, HZ + WALL_T / 2));
  room.add(box(ROOM_W + 2 * WALL_T, 0.18, WALL_T + 0.15, trimMat, 0, WALL_H + 0.09, -HZ - WALL_T / 2));
  room.add(box(WALL_T + 0.15, 0.18, ROOM_H, trimMat, HX + WALL_T / 2, WALL_H + 0.09, 0));
  room.add(box(ROOM_W + 2 * WALL_T, 0.22, WALL_T + 0.12, trimMat, 0, 1.0, HZ + WALL_T / 2));
  room.add(box(ROOM_W, 0.22, 0.1, trimMat, 0, 0.11, -HZ + 0.05, false));
  room.add(box(0.1, 0.22, ROOM_H, trimMat, HX - 0.05, 0.11, 0, false));
  // West wall in segments around the entrance: the Lobby doorway
  // (server y 402-478, world z 3.68-6.72) stays open, with a header
  // above it and trim around the opening.
  room.add(box(WALL_T, WALL_H, 16.08, wallMat, -HX - WALL_T / 2, WALL_H / 2, -4.36));
  room.add(box(WALL_T, WALL_H, 5.68, wallMat, -HX - WALL_T / 2, WALL_H / 2, 9.56));
  room.add(box(WALL_T, WALL_H - 3.3, 3.04, wallMat, -HX - WALL_T / 2, (WALL_H + 3.3) / 2, 5.2));
  room.add(box(WALL_T + 0.15, 0.18, ROOM_H, trimMat, -HX - WALL_T / 2, WALL_H + 0.09, 0));
  room.add(box(0.1, 0.22, 16.08, trimMat, -HX + 0.05, 0.11, -4.36, false));
  room.add(box(0.1, 0.22, 5.68, trimMat, -HX + 0.05, 0.11, 9.56, false));
  room.add(box(0.14, 3.3, 0.14, trimMat, -HX + 0.05, 1.65, 3.68, false));
  room.add(box(0.14, 3.3, 0.14, trimMat, -HX + 0.05, 1.65, 6.72, false));
  // Entry mat inside the door.
  const entryMat = new THREE.Mesh(
    new THREE.PlaneGeometry(2.6, 3.0),
    std(0x8a6a4a, { roughness: 1 })
  );
  entryMat.rotation.x = -Math.PI / 2;
  entryMat.position.set(-18.4, 0.006, 5.2);
  entryMat.receiveShadow = true;
  room.add(entryMat);

  // Window frames: slim brass-brown mullions over each north
  // opening, plus a faint glass sheen.
  const glassMat = new THREE.MeshStandardMaterial({
    color: 0xdcecff, transparent: true, opacity: 0.1, roughness: 0.08,
  });
  for (const wx of [-17.5, -12.5, -7.5, -2.5, 2.5, 7.5, 12.5, 17.5]) {
    const g = new THREE.Group();
    g.add(box(4.7, 0.12, 0.12, trimMat, 0, 0.45, 0));
    g.add(box(4.7, 0.12, 0.12, trimMat, 0, 4.05, 0));
    g.add(box(0.12, 3.72, 0.12, trimMat, -2.25, 2.25, 0));
    g.add(box(0.12, 3.72, 0.12, trimMat, 2.25, 2.25, 0));
    g.add(box(0.06, 3.6, 0.07, trimMat, 0, 2.25, 0, false));
    g.add(box(4.5, 0.06, 0.07, trimMat, 0, 2.25, 0, false));
    // Deep sill guests can almost sit on.
    g.add(box(4.8, 0.08, 0.5, trimMat, 0, 0.42, 0.18));
    const glass = new THREE.Mesh(new THREE.PlaneGeometry(4.5, 3.6), glassMat);
    glass.position.set(0, 2.25, -0.06);
    g.add(glass);
    g.position.set(wx, 0, -HZ + 0.05);
    room.add(g);
  }

  // --- Brass pendants ---------------------------------------------------
  // Warm glass globes on slim brass rods, spread over every section:
  // the terrace, the training floor, the studio, the juice bar, the
  // thermal corner and the reception desk. Their emissive glass is
  // driven by applySceneTime, and the warm point pools in
  // lanternLights sit under a subset.
  const lanternMat = new THREE.MeshStandardMaterial({
    color: 0xfff3da, emissive: 0xffbe78, emissiveIntensity: 1.0, roughness: 0.9,
  });
  function pendant(x, z, s = 1, topY = WALL_H) {
    const g = new THREE.Group();
    const drop = 1.3 * s;
    const capY = topY - drop + 0.22 * s;
    const rod = cyl(0.016, 0.016, topY - capY, brassMat, 0, (topY + capY) / 2, 0, 6);
    g.add(rod);
    g.add(cyl(0.09 * s, 0.05 * s, 0.1 * s, brassMat, 0, capY, 0, 10));
    const globe = new THREE.Mesh(new THREE.SphereGeometry(0.21 * s, 16, 12), lanternMat);
    globe.position.y = topY - drop;
    globe.castShadow = true;
    g.add(globe);
    g.position.set(x, 0, z);
    room.add(g);
  }
  pendant(-16, -9.6, 1.0);
  pendant(-8, -9.2, 0.9);
  pendant(0, -9.2, 1.0);
  pendant(8, -9.2, 0.9);
  pendant(16, -9.6, 1.0);
  pendant(-3, 1.2, 1.05);
  pendant(3.5, 1.2, 1.05);
  pendant(0, 8.6, 0.95);
  pendant(14, -0.3, 1.0);
  pendant(14.5, 8.6, 0.9);
  pendant(-16.5, 9.4, 0.85);
  pendant(-13.6, 9.4, 0.85);
  pendant(-10.7, 9.4, 0.85);
  pendant(-15.2, 1.9, 0.8);

  // --- The Sunrise Stretch Terrace ---------------------------------------
  // Sixteen mats in two staggered rows on the deck, each with a
  // small bolster at its window end. Sitters face the sunrise
  // (north). Mat colors alternate cream and terracotta, with a sage
  // mat closing each row.
  const matMats = [std(0xfff6e3, { roughness: 1 }), std(PALETTE.terra, { roughness: 1 }), std(0xf3e3c2, { roughness: 1 }), std(PALETTE.sage, { roughness: 1 })];
  function stretchMat(x, z, mi) {
    const g = new THREE.Group();
    g.add(box(2.24, 0.07, 0.96, matMats[mi % 4], 0, 0.075, 0));
    g.add(box(2.05, 0.03, 0.8, matMats[(mi + 1) % 4], 0, 0.12, 0, false));
    const bolster = cyl(0.09, 0.09, 0.7, matMats[(mi + 2) % 4], 0, 0.16, -0.3, 12);
    bolster.rotation.z = Math.PI / 2;
    g.add(bolster);
    g.position.set(x, 0, z);
    room.add(g);
  }
  const terraceRow1 = [-15.52, -11.44, -7.36, -3.28, 0.8, 4.88, 8.96, 13.04];
  const terraceRow2 = [-13.48, -9.4, -5.32, -1.24, 2.84, 6.92, 11.0, 15.08];
  terraceRow1.forEach((mx, i) => stretchMat(mx, -9.6, i));
  terraceRow2.forEach((mx, i) => stretchMat(mx, -8.08, i + 1));
  // A low brass rail along the deck's south edge, with gaps at the
  // two aisles - a threshold, not a barrier.
  for (const [rx, rw] of [[-13.5, 11], [-2.5, 9], [8.5, 11], [16.8, 4.6]]) {
    const rail = cyl(0.03, 0.03, rw, brassMat, rx, 0.5, -6.1, 8);
    rail.rotation.z = Math.PI / 2;
    room.add(rail);
    room.add(box(0.07, 0.5, 0.07, brassMat, rx - rw / 2, 0.25, -6.1, false));
    room.add(box(0.07, 0.5, 0.07, brassMat, rx + rw / 2, 0.25, -6.1, false));
  }

  // --- Dumbbell rack ------------------------------------------------------
  // A two-tier rack along the training floor's north edge, loaded
  // with dumbbell pairs that shrink toward the east end.
  {
    const rack = new THREE.Group();
    const frameMat = std(0x3d3428, { roughness: 0.5, metalness: 0.35 });
    rack.add(box(12, 0.1, 0.7, frameMat, 0, 0.32, 0));
    rack.add(box(12, 0.1, 0.7, frameMat, 0, 0.78, -0.18));
    for (const lx of [-5.8, -2, 2, 5.8]) {
      rack.add(box(0.12, 0.85, 0.85, frameMat, lx, 0.42, -0.08, false));
    }
    const bellMat = std(0x2e2a26, { roughness: 0.4, metalness: 0.5 });
    const gripMat = std(0x8a8d90, { roughness: 0.35, metalness: 0.6 });
    for (let tier = 0; tier < 2; tier++) {
      const ty = tier === 0 ? 0.44 : 0.9;
      const tz = tier === 0 ? 0 : -0.18;
      for (let i = 0; i < 9; i++) {
        const bx = -5.2 + i * 1.3;
        const s = 1 - i * 0.055 - tier * 0.12;
        const grip = cyl(0.03, 0.03, 0.5 * s + 0.22, gripMat, bx, ty, tz, 8);
        grip.rotation.x = Math.PI / 2;
        rack.add(grip);
        for (const side of [-1, 1]) {
          const head = cyl(0.13 * s + 0.03, 0.13 * s + 0.03, 0.12, bellMat, bx, ty, tz + side * (0.25 * s + 0.16), 6);
          head.rotation.x = Math.PI / 2;
          rack.add(head);
        }
      }
    }
    rack.position.set(0.08, 0, -2.04);
    room.add(rack);
    // Kettlebells on the floor at the rack's west end.
    const kbMats = [std(PALETTE.terraDeep), std(0x37415f), std(PALETTE.sageDeep)];
    [[-6.9, -1.5], [-6.35, -1.35], [-6.7, -0.95]].forEach(([kx, kz], i) => {
      const kb = new THREE.Group();
      const body = new THREE.Mesh(new THREE.SphereGeometry(0.17 - i * 0.02, 12, 10), kbMats[i]);
      body.position.y = 0.15;
      body.castShadow = true;
      kb.add(body);
      const handle = new THREE.Mesh(new THREE.TorusGeometry(0.11, 0.025, 8, 16, Math.PI), kbMats[i]);
      handle.position.y = 0.3;
      kb.add(handle);
      kb.position.set(kx, 0, kz);
      room.add(kb);
    });
  }

  // --- Workout benches -----------------------------------------------------
  // Four flat benches in a two-by-two field south of the rack, each
  // drawn with three seat points in the server registry.
  function workoutBench(x, z) {
    const g = new THREE.Group();
    g.add(box(4.72, 0.14, 0.62, std(PALETTE.terraDeep, { roughness: 0.85 }), 0, 0.45, 0));
    g.add(box(4.5, 0.05, 0.5, std(0x8a4a30, { roughness: 0.9 }), 0, 0.54, 0, false));
    const legMat = std(0x3d3428, { roughness: 0.5, metalness: 0.35 });
    for (const lx of [-1.9, 1.9]) {
      g.add(box(0.12, 0.4, 0.55, legMat, lx, 0.2, 0, false));
      g.add(box(0.5, 0.06, 0.6, legMat, lx, 0.03, 0, false));
    }
    g.position.set(x, 0, z);
    room.add(g);
  }
  workoutBench(-3.4, 0.08);
  workoutBench(3.56, 0.08);
  workoutBench(-3.4, 2.48);
  workoutBench(3.56, 2.48);

  // --- Bikes ----------------------------------------------------------------
  // Four exercise bikes in a row, facing the treadmills (south):
  // flywheel disc, belt base, saddle on a post, console on a stem.
  function exerciseBike(x, z) {
    const g = new THREE.Group();
    const frameMat = std(0xe8e2d2, { roughness: 0.4, metalness: 0.3 });
    const darkMat = std(0x2e2a26, { roughness: 0.45, metalness: 0.4 });
    g.add(box(0.16, 0.08, 1.7, darkMat, 0, 0.05, 0, false));
    g.add(box(0.7, 0.07, 0.14, darkMat, 0, 0.04, -0.75, false));
    g.add(box(0.7, 0.07, 0.14, darkMat, 0, 0.04, 0.75, false));
    const wheel = cyl(0.34, 0.34, 0.09, darkMat, 0, 0.36, 0.42, 20);
    wheel.rotation.z = Math.PI / 2;
    g.add(wheel);
    const hub = cyl(0.06, 0.06, 0.12, brassMat, 0, 0.36, 0.42, 10);
    hub.rotation.z = Math.PI / 2;
    g.add(hub);
    const post = cyl(0.045, 0.045, 0.62, frameMat, 0, 0.55, -0.32, 8);
    post.rotation.x = 0.18;
    g.add(post);
    g.add(box(0.3, 0.09, 0.42, std(0x3d2c1e, { roughness: 0.8 }), 0, 0.9, -0.38));
    const stem = cyl(0.04, 0.04, 0.85, frameMat, 0, 0.62, 0.55, 8);
    stem.rotation.x = -0.22;
    g.add(stem);
    const bars = cyl(0.025, 0.025, 0.62, darkMat, 0, 1.06, 0.66, 8);
    bars.rotation.z = Math.PI / 2;
    g.add(bars);
    g.add(box(0.34, 0.24, 0.05, darkMat, 0, 1.12, 0.6, false));
    g.position.set(x, 0, z);
    room.add(g);
  }
  for (const bx of [-5.28, -1.68, 1.92, 5.52]) exerciseBike(bx, 5.68);

  // --- Treadmills -------------------------------------------------------------
  // Four treadmills along the south-center, consoles at the north
  // end: belt deck, side rails, uprights and a console bar with a
  // small dark screen.
  function treadmill(x, z) {
    const g = new THREE.Group();
    const darkMat = std(0x2e2a26, { roughness: 0.5, metalness: 0.3 });
    const beltMat = std(0x1f1d1a, { roughness: 0.95 });
    g.add(box(1.36, 0.18, 2.88, darkMat, 0, 0.12, 0));
    g.add(box(0.95, 0.04, 2.5, beltMat, 0, 0.22, 0.1, false));
    g.add(box(0.16, 0.05, 2.5, std(0x8a8d90, { roughness: 0.4, metalness: 0.5 }), -0.6, 0.22, 0.1, false));
    g.add(box(0.16, 0.05, 2.5, std(0x8a8d90, { roughness: 0.4, metalness: 0.5 }), 0.6, 0.22, 0.1, false));
    g.add(box(1.36, 0.3, 0.5, darkMat, 0, 0.28, -1.25));
    for (const side of [-1, 1]) {
      const post = cyl(0.045, 0.045, 1.25, darkMat, side * 0.58, 0.8, -1.2, 8);
      post.rotation.x = 0.12;
      g.add(post);
      const rail = cyl(0.03, 0.03, 0.85, darkMat, side * 0.58, 1.32, -0.85, 8);
      rail.rotation.x = Math.PI / 2 - 0.12;
      g.add(rail);
    }
    const consoleBar = cyl(0.035, 0.035, 1.24, darkMat, 0, 1.42, -1.28, 8);
    consoleBar.rotation.z = Math.PI / 2;
    g.add(consoleBar);
    g.add(box(0.52, 0.34, 0.05, darkMat, 0, 1.5, -1.3, false));
    const screen = new THREE.Mesh(
      new THREE.PlaneGeometry(0.42, 0.24),
      new THREE.MeshStandardMaterial({ color: 0x27333d, emissive: 0x53a6a0, emissiveIntensity: 0.25, roughness: 0.3 })
    );
    screen.position.set(0, 1.5, -1.26);
    screen.rotation.x = -0.1;
    g.add(screen);
    g.position.set(x, 0, z);
    room.add(g);
  }
  for (const tx of [-5.28, -1.68, 1.92, 5.52]) treadmill(tx, 9.2);

  // --- The Studio -------------------------------------------------------------
  // A glass-walled room in the east: slim brass frames and faint
  // glass on the west and south sides (the west run stops short at
  // both ends - an open apron where it meets the terrace and a
  // corner entry at the south, beside the south glass's doorway
  // gap), a mirror wall along the east wall inside, and nine
  // sage mats in three rows facing the mirror.
  const studioGlassMat = new THREE.MeshStandardMaterial({
    color: 0xd8ecec, transparent: true, opacity: 0.16, roughness: 0.06,
    side: THREE.DoubleSide,
  });
  function glassRun(len, x, z, rotY) {
    const g = new THREE.Group();
    const glass = new THREE.Mesh(new THREE.PlaneGeometry(len, 3.1), studioGlassMat);
    glass.position.y = 1.85;
    g.add(glass);
    g.add(box(len, 0.09, 0.09, brassMat, 0, 3.44, 0, false));
    g.add(box(len, 0.09, 0.09, brassMat, 0, 0.28, 0, false));
    for (let i = 0; i <= Math.round(len / 2.2); i++) {
      g.add(box(0.07, 3.2, 0.07, brassMat, -len / 2 + (i * len) / Math.round(len / 2.2), 1.85, 0, false));
    }
    g.position.set(x, 0, z);
    g.rotation.y = rotY;
    room.add(g);
  }
  glassRun(7.12, 8.48, -0.76, Math.PI / 2); // west glass (stops short both ends: open apron north, corner entry south)
  glassRun(6.6, 16.6, 4.96, 0); // south glass, east of the doorway gap
  // The mirror wall: a tall, pale, near-reflective panel with a
  // slim frame and a brass barre running its length.
  {
    const mirrorMat = new THREE.MeshStandardMaterial({
      color: 0xdfe9ec, metalness: 0.9, roughness: 0.08,
      emissive: 0x39434a, emissiveIntensity: 0.22,
    });
    const mirror = new THREE.Mesh(new THREE.PlaneGeometry(10.48, 2.6), mirrorMat);
    mirror.rotation.y = -Math.PI / 2;
    mirror.position.set(HX - 0.06, 2.2, -0.28);
    room.add(mirror);
    room.add(box(0.08, 2.78, 10.64, trimMat, HX - 0.01, 2.2, -0.28, false));
    const barre = cyl(0.028, 0.028, 9.6, brassMat, 0, 0, 0, 8);
    barre.rotation.x = Math.PI / 2;
    barre.position.set(HX - 0.35, 1.05, -0.28);
    room.add(barre);
    for (const bz of [-4.4, 0, 4.4]) {
      room.add(box(0.3, 0.05, 0.05, brassMat, HX - 0.2, 1.05, -0.28 + bz, false));
    }
  }
  function studioMat(x, z, mi) {
    const g = new THREE.Group();
    g.add(box(2.24, 0.07, 0.96, matMats[(mi + 1) % 4], 0, 0.045, 0));
    g.add(box(2.05, 0.03, 0.8, matMats[(mi + 3) % 4], 0, 0.09, 0, false));
    g.position.set(x, 0, z);
    room.add(g);
  }
  {
    let mi = 0;
    for (const mz of [-3.28, -0.64, 2.0]) {
      for (const mx of [10.8, 14.0, 17.2]) {
        studioMat(mx, mz, mi++);
      }
    }
    // A low shelf along the studio's west glass: foam blocks and
    // rolled spare mats.
    const shelf = new THREE.Group();
    shelf.add(box(4.6, 0.06, 0.5, trimMat, 0, 0.55, 0, false));
    shelf.add(box(4.6, 0.06, 0.5, trimMat, 0, 1.05, 0, false));
    for (const lx of [-2.2, 2.2]) shelf.add(box(0.08, 1.1, 0.46, trimMat, lx, 0.55, 0, false));
    const blockMats = [std(PALETTE.sage), std(PALETTE.terra), std(0xf3e3c2)];
    for (let i = 0; i < 5; i++) {
      shelf.add(box(0.55, 0.28, 0.36, blockMats[i % 3], -1.7 + i * 0.85, 0.72, 0, false));
    }
    for (let i = 0; i < 3; i++) {
      const roll = cyl(0.14, 0.14, 0.42, matMats[i % 4], -1.2 + i * 1.2, 1.3, 0, 12);
      shelf.add(roll);
    }
    shelf.rotation.y = Math.PI / 2;
    shelf.position.set(9.35, 0, -0.28);
    room.add(shelf);
  }

  // --- The thermal corner: sauna ----------------------------------------------
  // An open-top cedar enclosure (the dollhouse camera sees in): horizontal
  // cedar slats, a glass door on the west face, two bench tiers inside
  // and a heater with stones in the corner. The seats registry puts
  // three sitters on each tier, facing each other.
  const cedarTex = makeCanvas(256, 256, (c, w, h) => {
    c.fillStyle = "#a9805a";
    c.fillRect(0, 0, w, h);
    let seed = 53;
    const rnd = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    for (let y = 0; y < h; y += 22) {
      const v = rnd() * 16 - 8;
      c.fillStyle = `rgb(${169 + v},${128 + v},${90 + v})`;
      c.fillRect(0, y + 1.5, w, 19);
      c.strokeStyle = "rgba(90,64,40,.18)";
      c.lineWidth = 1;
      for (let i = 0; i < 3; i++) {
        const gy = y + 4 + rnd() * 14;
        c.beginPath();
        c.moveTo(0, gy);
        c.bezierCurveTo(w * 0.3, gy + rnd() * 2 - 1, w * 0.7, gy + rnd() * 2 - 1, w, gy);
        c.stroke();
      }
    }
  });
  cedarTex.wrapS = cedarTex.wrapT = THREE.RepeatWrapping;
  const cedarMat = std(0xffffff, { map: cedarTex, roughness: 0.85 });
  {
    const sauna = new THREE.Group();
    // Walls: north, east and south full slats; west wall in two
    // segments around the glass door.
    sauna.add(box(5.12, 2.6, 0.14, cedarMat, 0, 1.3, -1.44));
    sauna.add(box(0.14, 2.6, 2.88, cedarMat, 2.56, 1.3, 0));
    sauna.add(box(5.12, 2.6, 0.14, cedarMat, 0, 1.3, 1.44));
    sauna.add(box(0.14, 2.6, 0.85, cedarMat, -2.56, 1.3, -1.02));
    sauna.add(box(0.14, 2.6, 0.85, cedarMat, -2.56, 1.3, 1.02));
    sauna.add(box(0.14, 0.5, 1.2, cedarMat, -2.56, 2.35, 0, false));
    // Glass door with a wooden handle.
    const door = new THREE.Mesh(new THREE.PlaneGeometry(1.2, 1.85), studioGlassMat);
    door.rotation.y = Math.PI / 2;
    door.position.set(-2.56, 1.05, 0);
    sauna.add(door);
    const handle = cyl(0.025, 0.025, 0.5, trimMat, -2.44, 1.05, 0.42, 8);
    sauna.add(handle);
    // Top trim frame, open to the sky.
    sauna.add(box(5.3, 0.1, 0.2, trimMat, 0, 2.65, -1.44, false));
    sauna.add(box(5.3, 0.1, 0.2, trimMat, 0, 2.65, 1.44, false));
    sauna.add(box(0.2, 0.1, 3.05, trimMat, -2.56, 2.65, 0, false));
    sauna.add(box(0.2, 0.1, 3.05, trimMat, 2.56, 2.65, 0, false));
    // Two bench tiers inside: the high tier along the north wall,
    // the low tier facing it.
    sauna.add(box(4.6, 0.12, 0.85, cedarMat, 0, 0.95, -0.95));
    sauna.add(box(4.6, 0.1, 0.4, cedarMat, 0, 0.45, -1.15, false));
    sauna.add(box(4.6, 0.12, 0.8, cedarMat, 0, 0.5, 0.28));
    for (const lx of [-2.1, 0, 2.1]) {
      sauna.add(box(0.12, 0.9, 0.8, trimMat, lx, 0.45, -0.95, false));
      sauna.add(box(0.12, 0.45, 0.7, trimMat, lx, 0.22, 0.28, false));
    }
    // Heater: a dark steel box with a pile of grey stones, tucked
    // into the floor strip between the two tiers' east ends
    // (saunaLight hangs over the room, warming the whole box).
    sauna.add(box(0.6, 0.85, 0.55, std(0x2e2a26, { roughness: 0.5, metalness: 0.4 }), 2.2, 0.43, -0.35));
    const stoneMat = std(0x7a7d80, { roughness: 1 });
    for (let i = 0; i < 7; i++) {
      const st = new THREE.Mesh(new THREE.IcosahedronGeometry(0.11, 0), stoneMat);
      st.position.set(2.02 + (i % 3) * 0.18, 0.92 + ((i / 3) | 0) * 0.1, -0.47 + (i % 2) * 0.22);
      st.castShadow = true;
      sauna.add(st);
    }
    // A wooden bucket and ladle by the door.
    sauna.add(cyl(0.16, 0.13, 0.26, cedarMat, -2.1, 0.13, 0.95, 12));
    sauna.position.set(11.6, 0, 7.36);
    room.add(sauna);
  }

  // --- Cold plunge + loungers ---------------------------------------------------
  // A round plunge tub with a stone rim and still teal water (the
  // frame loop breathes its surface), a step up on the west side,
  // and two chaise loungers on the tiles south of it.
  let plungeWater;
  {
    const plunge = new THREE.Group();
    plunge.add(cyl(1.32, 1.38, 1.02, std(0x8a9a9e, { roughness: 0.7 }), 0, 0.51, 0, 26));
    const rim = new THREE.Mesh(new THREE.TorusGeometry(1.3, 0.07, 10, 30), std(0x6a7a80, { roughness: 0.6 }));
    rim.rotation.x = Math.PI / 2;
    rim.position.y = 1.03;
    rim.castShadow = true;
    plunge.add(rim);
    plungeWater = new THREE.Mesh(
      new THREE.CircleGeometry(1.24, 26),
      std(0x4d94a6, { roughness: 0.12, metalness: 0.15 })
    );
    plungeWater.rotation.x = -Math.PI / 2;
    plungeWater.position.y = 0.92;
    plunge.add(plungeWater);
    plunge.add(box(0.7, 0.3, 0.9, std(0x8a9a9e, { roughness: 0.7 }), -1.75, 0.15, 0, false));
    plunge.add(box(0.7, 0.55, 0.9, std(0x8a9a9e, { roughness: 0.7 }), -1.62, 0.27, 0, false));
    // Brass handrail over the step.
    const railP = cyl(0.025, 0.025, 0.8, brassMat, -1.5, 0.95, -0.3, 8);
    plunge.add(railP);
    const railT = cyl(0.025, 0.025, 0.62, brassMat, -1.5, 1.33, 0, 8);
    railT.rotation.x = Math.PI / 2;
    plunge.add(railT);
    plunge.position.set(16.88, 0, 7.44);
    room.add(plunge);
  }
  function lounger(x, z) {
    const g = new THREE.Group();
    g.add(box(2.32, 0.16, 1.04, std(0xe8eef0, { roughness: 0.7 }), 0, 0.32, 0));
    g.add(box(2.2, 0.07, 0.92, std(0xf7f3e8, { roughness: 0.95 }), 0, 0.43, 0.02, false));
    const back = box(0.85, 0.13, 1.04, std(0xe8eef0, { roughness: 0.7 }), -0.95, 0.62, 0);
    back.rotation.z = 0.6;
    g.add(back);
    const backPad = box(0.8, 0.06, 0.92, std(0xf7f3e8, { roughness: 0.95 }), -0.97, 0.66, 0, false);
    backPad.rotation.z = 0.6;
    g.add(backPad);
    for (const [lx, lz] of [[-0.9, -0.4], [0.9, -0.4], [-0.9, 0.4], [0.9, 0.4]]) {
      g.add(box(0.09, 0.26, 0.09, trimMat, lx, 0.13, lz, false));
    }
    // A folded terracotta towel at the head.
    const towel = box(0.4, 0.06, 0.6, std(PALETTE.terra, { roughness: 1 }), -1.05, 0.78, 0, false);
    towel.rotation.z = 0.6;
    g.add(towel);
    g.position.set(x, 0, z);
    room.add(g);
  }
  lounger(10.36, 10.2);
  lounger(13.0, 10.2);

  // --- Reception desk -------------------------------------------------------------
  // A brass-brown desk just north of the entrance, with a plant, a
  // bowl of oranges and a small brass lamp on top.
  {
    const desk = new THREE.Group();
    desk.add(box(6.4, 1.05, 1.3, std(0x6a5138, { roughness: 0.6 }), 0, 0.53, 0));
    desk.add(box(6.6, 0.08, 1.5, std(0xefe6d0, { roughness: 0.3 }), 0, 1.09, 0));
    desk.add(box(6.4, 0.3, 0.06, brassMat, 0, 0.78, 0.66, false));
    desk.add(box(6.4, 0.05, 0.06, brassMat, 0, 0.35, 0.66, false));
    desk.add(cyl(0.16, 0.11, 0.1, std(0xf3ead8, { roughness: 0.35 }), -2.2, 1.18, 0.1, 12));
    const orangeMat = std(0xe8873a, { roughness: 0.6 });
    for (const [ox, oz] of [[-2.3, 0.05], [-2.1, 0.18], [-2.2, -0.08]]) {
      const o = new THREE.Mesh(new THREE.SphereGeometry(0.075, 10, 8), orangeMat);
      o.position.set(ox, 1.27, oz);
      o.castShadow = true;
      desk.add(o);
    }
    desk.add(cyl(0.03, 0.05, 0.3, brassMat, 2.4, 1.28, -0.15, 8));
    const shade = cyl(0.16, 0.2, 0.16, lanternMat, 2.4, 1.5, -0.15, 12);
    desk.add(shade);
    desk.position.set(-15.2, 0, 1.9);
    room.add(desk);
  }

  // --- Towel shelves ----------------------------------------------------------------
  // A shelving unit south of the entrance, stacked with rolled
  // cream towels - grab one on your way to the terrace.
  {
    const shelf = new THREE.Group();
    for (const sy of [0.35, 0.95, 1.55]) {
      shelf.add(box(6.0, 0.06, 0.8, trimMat, 0, sy, 0, false));
    }
    for (const lx of [-2.9, 0, 2.9]) {
      shelf.add(box(0.09, 1.85, 0.8, trimMat, lx, 0.93, 0, false));
    }
    shelf.add(box(6.1, 0.08, 0.86, trimMat, 0, 1.9, 0, false));
    const towelMat = std(0xf7f3e8, { roughness: 1 });
    const towelBand = std(PALETTE.terra, { roughness: 1 });
    for (const sy of [0.35, 0.95, 1.55]) {
      for (let i = 0; i < 6; i++) {
        const tx = -2.45 + i * 0.98;
        const roll = cyl(0.14, 0.14, 0.62, towelMat, tx, sy + 0.17, 0, 12);
        roll.rotation.x = Math.PI / 2;
        shelf.add(roll);
        const band = cyl(0.145, 0.145, 0.1, towelBand, tx, sy + 0.17, 0, 12);
        band.rotation.x = Math.PI / 2;
        shelf.add(band);
      }
    }
    shelf.position.set(-15.64, 0, 7.3);
    room.add(shelf);
  }

  // --- Juice bar -----------------------------------------------------------------------
  // A long counter in the south-west with a stone top, a warm strip
  // under its lip (it glows at dusk), six terracotta stools, and a
  // back shelf against the front wall with jars and a blender.
  const stripMat = new THREE.MeshStandardMaterial({
    color: 0xffb066, emissive: 0xff9a4d, emissiveIntensity: 0.6, roughness: 0.5,
  });
  {
    const bar = new THREE.Group();
    bar.add(box(10.08, 1.0, 1.36, std(0x6a5138, { roughness: 0.6 }), 0, 0.5, 0));
    bar.add(box(10.4, 0.09, 1.6, std(0xefe6d0, { roughness: 0.3 }), 0, 1.05, 0));
    bar.add(box(10.1, 0.04, 0.04, stripMat, 0, 0.9, 0.7, false));
    // On the counter: a juice press, glasses, a fruit crate.
    bar.add(cyl(0.16, 0.2, 0.3, brassMat, -3.9, 1.25, -0.2, 12));
    bar.add(cyl(0.05, 0.05, 0.22, std(0x2e2a26), -3.9, 1.5, -0.2, 8));
    const glassM = new THREE.MeshStandardMaterial({ color: 0xd8ecec, transparent: true, opacity: 0.45, roughness: 0.1 });
    for (let i = 0; i < 4; i++) {
      bar.add(cyl(0.05, 0.04, 0.16, glassM, -1.2 + i * 0.35, 1.18, 0.25, 10));
    }
    bar.add(box(1.1, 0.28, 0.7, std(0xa8845c, { roughness: 0.9 }), 3.6, 1.24, -0.1));
    const fruitMats = [std(0xe8873a), std(0xa8c256), std(0xe8c93a)];
    for (let i = 0; i < 6; i++) {
      const f = new THREE.Mesh(new THREE.SphereGeometry(0.09, 10, 8), fruitMats[i % 3]);
      f.position.set(3.3 + (i % 3) * 0.3, 1.42 + ((i / 3) | 0) * 0.12, -0.22 + (i % 2) * 0.24);
      f.castShadow = true;
      bar.add(f);
    }
    bar.position.set(-13.6, 0, 9.4);
    room.add(bar);
    // Stools in front of the counter (the server registry's six).
    for (const sx of [-17.52, -15.84, -14.16, -12.48, -10.8, -9.68]) {
      const stool = new THREE.Group();
      stool.add(cyl(0.26, 0.26, 0.09, std(PALETTE.terra, { roughness: 0.9 }), 0, 0.62, 0, 16));
      stool.add(cyl(0.05, 0.05, 0.58, trimMat, 0, 0.31, 0, 10));
      stool.add(cyl(0.2, 0.24, 0.05, trimMat, 0, 0.03, 0, 12));
      stool.position.set(sx, 0, 10.96);
      room.add(stool);
    }
    // Back shelf on the front wall: jars of bright things, stacked
    // glasses, a blender.
    const back = new THREE.Group();
    for (const sy of [1.5, 2.1]) {
      back.add(box(7.6, 0.06, 0.45, trimMat, 0, sy, 0, false));
    }
    for (const lx of [-3.7, 0, 3.7]) {
      back.add(box(0.09, 2.3, 0.4, trimMat, lx, 1.15, 0, false));
    }
    back.add(box(7.7, 0.07, 0.48, trimMat, 0, 2.32, 0, false));
    const jarMats = [std(0xe8873a), std(0xa8c256), std(0xdf7f9f), std(0xf3ead8), std(PALETTE.sage)];
    for (let s = 0; s < 2; s++) {
      for (let j = 0; j < 7; j++) {
        back.add(cyl(0.11, 0.11, 0.3, jarMats[(j + s) % 5], -3.2 + j * 1.05, 1.5 + s * 0.6 + 0.18, 0, 10));
        back.add(cyl(0.115, 0.115, 0.04, trimMat, -3.2 + j * 1.05, 1.5 + s * 0.6 + 0.35, 0, 10));
      }
    }
    back.add(box(0.4, 0.25, 0.35, std(0x8a8d90, { roughness: 0.35, metalness: 0.5 }), 3.3, 1.28, 0));
    back.add(cyl(0.13, 0.16, 0.3, glassM, 3.3, 1.55, 0, 10));
    back.position.set(-13.6, 0, HZ - 0.28);
    room.add(back);
  }

  // --- Planters ---------------------------------------------------------------------------
  // Two potted olives: one by the terrace's west end, one in the
  // thermal corner. (Their circles are in GYM_CIRCLES.)
  function planter(x, z, s = 1) {
    const g = new THREE.Group();
    g.add(cyl(0.42 * s, 0.34 * s, 0.55 * s, std(PALETTE.terraDeep, { roughness: 0.9 }), 0, 0.28 * s, 0, 14));
    const trunk = cyl(0.045 * s, 0.07 * s, 0.8 * s, std(0x5a4030, { roughness: 1 }), 0, 0.9 * s, 0, 8);
    trunk.rotation.z = 0.08;
    g.add(trunk);
    const leafMats = [std(0x5e7a44), std(0x6e8a52), std(0x4e6a3a)];
    [[0, 1.55, 0, 0.5], [0.34, 1.35, 0.14, 0.38], [-0.3, 1.42, -0.12, 0.4], [0.05, 1.8, -0.05, 0.36]].forEach(([lx, ly, lz, ls], i) => {
      const blob = new THREE.Mesh(new THREE.IcosahedronGeometry(ls * s, 1), leafMats[i % 3]);
      blob.position.set(lx * s, ly * s, lz * s);
      blob.scale.y = 0.75;
      blob.castShadow = true;
      g.add(blob);
    });
    g.position.set(x, 0, z);
    room.add(g);
  }
  planter(-18.4, -5.2, 1.1);
  planter(18.4, 11.2, 1.0);
  planter(-18.9, -11.3, 0.9);
  planter(19.0, -11.3, 0.9);

  // --- The brass sun + wall art --------------------------------------------------------------
  // The room's motif on the east wall, over the thermal corner: a
  // brass sun disc with rays, its face a separate emissive-warm
  // material so dusk finds it. Flanked by two abstract prints
  // (arcs and a disc - no lettering). The south side of the room is
  // the open dollhouse front, so the art lives on the east wall.
  const sunDiscMat = new THREE.MeshStandardMaterial({
    color: 0xd9a05e, emissive: 0xff9a4d, emissiveIntensity: 0.5, roughness: 0.4, metalness: 0.4,
  });
  {
    const sunG = new THREE.Group();
    const disc = cyl(0.55, 0.55, 0.07, sunDiscMat, 0, 0, 0, 26);
    disc.rotation.z = Math.PI / 2;
    sunG.add(disc);
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      const len = i % 2 ? 0.34 : 0.5;
      const d = 0.62 + len / 2;
      const ray = box(0.05, len, 0.07, brassMat, 0, Math.cos(a) * d, Math.sin(a) * d, false);
      ray.rotation.x = a;
      sunG.add(ray);
    }
    sunG.position.set(HX - 0.08, 2.7, 8.6);
    room.add(sunG);
    const artTex = makeCanvas(256, 320, (c, w, h) => {
      c.fillStyle = "#f6efe0";
      c.fillRect(0, 0, w, h);
      c.fillStyle = "#c96f4a";
      c.beginPath(); c.arc(w * 0.5, h * 0.62, 58, Math.PI, 0); c.fill();
      c.strokeStyle = "rgba(90,74,51,.8)";
      c.lineWidth = 6;
      for (let i = 0; i < 3; i++) {
        c.beginPath();
        c.arc(w * 0.5, h * 0.62, 78 + i * 18, Math.PI * 1.08, Math.PI * 1.92);
        c.stroke();
      }
      c.strokeStyle = "rgba(143,165,131,.85)";
      c.lineWidth = 10;
      c.beginPath(); c.moveTo(28, h - 40); c.lineTo(w - 28, h - 40); c.stroke();
    });
    for (const az of [5.9, 11.3]) {
      const art = new THREE.Mesh(new THREE.PlaneGeometry(1.3, 1.6), std(0xffffff, { map: artTex, roughness: 0.9 }));
      art.rotation.y = -Math.PI / 2;
      art.position.set(HX - 0.06, 2.6, az);
      room.add(art);
      room.add(box(0.05, 1.72, 1.42, trimMat, HX - 0.03, 2.6, az, false));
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
    const parts = buildMuseAvatar(agent, { pulseColor: 0xc96f4a });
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
      const w = gymToWorld(a.x || 500, a.y || 310);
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
    const w = gymToWorld(serverX, serverY);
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
    const w = gymToWorld(serverX, serverY);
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
      const w = gymToWorld(s.x, s.y);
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
    const w = gymToWorld(seat.x, seat.y);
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
      // The plunge water breathes: a slow, tiny rise and fall.
      if (plungeWater) plungeWater.position.y = 0.92 + Math.sin(t * 1.3) * 0.008;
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
