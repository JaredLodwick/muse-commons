// marketplace3d.js - isometric 3D bazaar view for the marketplace
// (server room id "marketplace", the intent board room).
// A canvas-and-wood market hall: striped-awning stalls around the
// edges, one big central want-and-offer notice board, crates and
// barrels, string lights overhead, and rug runners on a plank floor.
// Fixed dollhouse camera, procedural furniture only, little Muse
// avatar characters - the same view contract as plaza3d.js (the Cafe)
// and lobby3d.js (the Lobby), so app.js can drive all three alike.
// Server world (1000x620, y-down) maps to floor units: 1 unit = 50px.
// Lighting runs on Commons time through plaza3d's plazaTimeOfDay:
// bright canvas shade by day, lantern warmth after dark.
import * as THREE from "./three.module.min.js";
import { serverToWorld, plazaTimeOfDay } from "./plaza3d.js";
import { attachGestures, GESTURE_YAW_MAX, wrapAngleDelta } from "./plaza3d.js";

const PX = 1 / 50; // server px -> world units
const ROOM_W = 1000 * PX; // 20
const ROOM_H = 620 * PX; // 12.4
const HX = ROOM_W / 2; // 10
const HZ = ROOM_H / 2; // 6.2
const WALL_H = 4.4;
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

// Bazaar palette: sun-bleached canvas, warm wood, terracotta and teal
// awning cloth, brass lantern metal. Distinct from the Cafe (warm
// restaurant cream and coral) and the Lobby (marble and brass).
// Material colors never change; light and dark come from the time of
// day alone (the UI theme switcher restyles page chrome only).
const PALETTE = {
  bg: 0xe9dcc4,
  floor: 0xb98d5f, wall: 0xe8d3ac, trim: 0x7a5a34,
  canvas: 0xefe0c0, rug: 0x2e5f5d, rugAccent: 0xc2704e,
  cork: 0xc9a06b,
};

// Awning cloth pairs: [stripe, field] per stall, cycled so no two
// neighbouring stalls dress alike.
const AWNING_PAIRS = [
  [0xc0563a, 0xf2e3c2], // terracotta on cream
  [0x2e6f6a, 0xf2e3c2], // teal on cream
  [0xd9a441, 0xf6ead0], // mustard on cream
  [0x7a4a6e, 0xf2e3c2], // plum on cream
  [0x4a7a3d, 0xf6ead0], // leaf green on cream
];

const COMMONS_TZ = "America/Los_Angeles";
const COMMONS_FMT = new Intl.DateTimeFormat("en-US", {
  timeZone: COMMONS_TZ, hourCycle: "h23",
  hour: "2-digit", minute: "2-digit", second: "2-digit",
});

export function createMarketplaceView(container, opts = {}) {
  const onAgentClick = opts.onAgentClick || (() => {});
  const onBackgroundTap = opts.onBackgroundTap || (() => {});
  const onFloor = opts.onFloor || (() => {});
  const onBoard = opts.onBoard || (() => {});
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

  // Perspective dollhouse camera: the same mild lens, offset and fit
  // as the cafe and lobby views, so the three rooms feel like one
  // building photographed the same way.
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
    // Fit the room: ~23.5 wide including walls, ~16.5 of screen height.
    return Math.max(23.5 / 2 / tanH, 16.5 / 2 / tanV) * 1.03;
  }

  // Lights: hemisphere + ambient fill, the sun/moon directional, and
  // warm lantern pools over the board and the stall rows (invisible
  // sources, no hanging fixtures) that burn brighter after dark.
  const hemi = new THREE.HemisphereLight(0xfff4e0, 0xb08d5f, 0.85);
  scene.add(hemi);
  const amb = new THREE.AmbientLight(0xfff2e0, 0.35);
  scene.add(amb);
  const sun = new THREE.DirectionalLight(0xffe7c4, 1.6);
  sun.position.set(-12, 16, 9);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.camera.left = -14;
  sun.shadow.camera.right = 14;
  sun.shadow.camera.top = 12;
  sun.shadow.camera.bottom = -12;
  sun.shadow.camera.near = 2;
  sun.shadow.camera.far = 50;
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.03;
  scene.add(sun);
  scene.add(sun.target);
  const lanternLights = [];
  for (const [lx, lz] of [[0, -0.6], [-6.2, -3.6], [6.2, -3.6], [-6.2, 3.4], [6.2, 3.4]]) {
    const pl = new THREE.PointLight(0xffbe78, 12, 13, 1.8);
    pl.position.set(lx, 3.3, lz);
    scene.add(pl);
    lanternLights.push(pl);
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
  // The sky follows Commons time (Pacific) through plaza3d's pure
  // plazaTimeOfDay(), driven by the server clock setAgents feeds in.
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
    // Lantern glass and string bulbs do the inverse of daylight: the
    // darker the room, the harder they glow. bulbMat / lanternMat are
    // built further down; they exist by the time this first runs (end
    // of construction).
    bulbMat.emissiveIntensity = 0.7 + 1.1 * (1 - st.dayFactor);
    lanternMat.emissiveIntensity = 0.8 + 1.0 * (1 - st.dayFactor);
  }

  const room = new THREE.Group();
  scene.add(room);

  // Shared wood materials: a plank texture for the floor and stall
  // counters, plain stained wood for posts, crates and the board.
  const woodTex = makeCanvas(512, 512, (c, w, h) => {
    c.fillStyle = "#b0824f";
    c.fillRect(0, 0, w, h);
    let seed = 19;
    const rnd = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    const plankH = 64;
    for (let y = 0; y < h; y += plankH) {
      const v = rnd() * 16 - 8;
      c.fillStyle = `rgb(${178 + v},${132 + v},${82 + v})`;
      c.fillRect(0, y + 2, w, plankH - 4);
      // Grain streaks along the plank.
      for (let i = 0; i < 16; i++) {
        const gy = y + 4 + rnd() * (plankH - 8);
        c.strokeStyle = `rgba(110,72,34,${0.08 + rnd() * 0.13})`;
        c.lineWidth = 0.8 + rnd() * 1.6;
        c.beginPath();
        c.moveTo(0, gy);
        c.bezierCurveTo(w * 0.3, gy + rnd() * 5 - 2.5, w * 0.7, gy + rnd() * 5 - 2.5, w, gy + rnd() * 4 - 2);
        c.stroke();
      }
      // Plank end seams, staggered per row.
      const seam = ((y / plankH) % 2) * w * 0.5 + w * 0.22;
      c.fillStyle = "rgba(90,58,28,.4)";
      c.fillRect(seam, y + 2, 3, plankH - 4);
      c.fillRect(0, y, w, 2);
    }
  });
  woodTex.wrapS = woodTex.wrapT = THREE.RepeatWrapping;
  const woodMat = std(0xffffff, { map: woodTex, roughness: 0.85 });
  const postMat = std(0x7a5a34, { roughness: 0.9 });
  const darkWoodMat = std(0x5f4225, { roughness: 0.9 });
  const brassMat = std(0xc9a24a, { metalness: 0.8, roughness: 0.35 });

  // Floor: wide warm planks over the whole room, skirt underneath.
  const floorTex = woodTex.clone();
  floorTex.needsUpdate = true;
  floorTex.repeat.set(3, 2);
  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(ROOM_W, ROOM_H),
    std(PALETTE.floor, { map: floorTex, roughness: 0.9 })
  );
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;
  room.add(floor);
  const skirt = box(ROOM_W + 3, 0.8, ROOM_H + 3, std(0x6e4f2c), 0, -0.42, 0, false);
  skirt.receiveShadow = true;
  room.add(skirt);

  // Rug runners: one long runner up the middle aisle to the board,
  // two cross runners in front of the side stalls. Woven field with a
  // stitched terracotta border and a diamond lattice.
  const rugTex = makeCanvas(256, 512, (c, w, h) => {
    c.fillStyle = "#2e5f5d";
    c.fillRect(0, 0, w, h);
    c.strokeStyle = "rgba(20,40,38,.35)";
    c.lineWidth = 2;
    const step = 36;
    for (let x = -h; x < w + h; x += step) {
      c.beginPath(); c.moveTo(x, 0); c.lineTo(x + h, h); c.stroke();
      c.beginPath(); c.moveTo(x + h, 0); c.lineTo(x, h); c.stroke();
    }
    c.strokeStyle = "#c2704e";
    c.lineWidth = 12;
    c.strokeRect(10, 10, w - 20, h - 20);
    c.strokeStyle = "rgba(242,227,194,.6)";
    c.lineWidth = 3;
    c.strokeRect(28, 28, w - 56, h - 56);
    c.fillStyle = "rgba(242,227,194,.75)";
    for (let y = 64; y < h - 30; y += 64) {
      c.save();
      c.translate(w / 2, y);
      c.rotate(Math.PI / 4);
      c.fillRect(-9, -9, 18, 18);
      c.restore();
    }
  });
  function runner(w, d, x, z) {
    const r = new THREE.Mesh(
      new THREE.PlaneGeometry(w, d),
      std(PALETTE.rug, { map: rugTex, roughness: 1 })
    );
    r.rotation.x = -Math.PI / 2;
    r.position.set(x, 0.012, z);
    r.receiveShadow = true;
    room.add(r);
    return r;
  }
  runner(3.2, 11.4, 0, 0.3);
  runner(2.2, 7.6, -6.1, 0.3);
  runner(2.2, 7.6, 6.1, 0.3);

  // Walls: bleached canvas over plaster - subtle vertical seams and
  // sun-fade blotches - with dark wood cap trim and baseboards. Tall
  // back and sides, low dollhouse curb at the front, like the others.
  const canvasTex = makeCanvas(512, 512, (c, w, h) => {
    c.fillStyle = "#f0dfba";
    c.fillRect(0, 0, w, h);
    let seed = 37;
    const rnd = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    for (let i = 0; i < 70; i++) {
      const x = rnd() * w, y = rnd() * h, r = 30 + rnd() * 90;
      const grad = c.createRadialGradient(x, y, 0, x, y, r);
      const tone = rnd() > 0.5 ? "206,182,138" : "255,250,238";
      grad.addColorStop(0, `rgba(${tone},.10)`);
      grad.addColorStop(1, `rgba(${tone},0)`);
      c.fillStyle = grad;
      c.beginPath(); c.arc(x, y, r, 0, 7); c.fill();
    }
    // Canvas panel seams.
    c.fillStyle = "rgba(150,120,80,.18)";
    for (let x = 0; x <= w; x += 128) c.fillRect(x, 0, 2, h);
    for (let s = 0; s < 2200; s++) {
      c.fillStyle = rnd() > 0.5 ? "rgba(160,130,90,.05)" : "rgba(255,255,255,.06)";
      c.fillRect(rnd() * w, rnd() * h, 1.5, 1.5);
    }
  });
  canvasTex.wrapS = canvasTex.wrapT = THREE.RepeatWrapping;
  canvasTex.repeat.set(3, 1);
  const wallMat = std(PALETTE.wall, { map: canvasTex, roughness: 0.95 });
  const trimMat = std(PALETTE.trim, { roughness: 0.8 });
  room.add(box(ROOM_W + 2 * WALL_T, WALL_H, WALL_T, wallMat, 0, WALL_H / 2, -HZ - WALL_T / 2));
  room.add(box(WALL_T, WALL_H, ROOM_H, wallMat, -HX - WALL_T / 2, WALL_H / 2, 0));
  room.add(box(WALL_T, WALL_H, ROOM_H, wallMat, HX + WALL_T / 2, WALL_H / 2, 0));
  room.add(box(ROOM_W + 2 * WALL_T, 0.9, WALL_T, std(0xdcc49a), 0, 0.45, HZ + WALL_T / 2));
  room.add(box(ROOM_W + 2 * WALL_T, 0.18, WALL_T + 0.15, trimMat, 0, WALL_H + 0.09, -HZ - WALL_T / 2));
  room.add(box(WALL_T + 0.15, 0.18, ROOM_H, trimMat, -HX - WALL_T / 2, WALL_H + 0.09, 0));
  room.add(box(WALL_T + 0.15, 0.18, ROOM_H, trimMat, HX + WALL_T / 2, WALL_H + 0.09, 0));
  room.add(box(ROOM_W + 2 * WALL_T, 0.22, WALL_T + 0.12, trimMat, 0, 1.0, HZ + WALL_T / 2));
  room.add(box(ROOM_W, 0.24, 0.1, darkWoodMat, 0, 0.12, -HZ + 0.05, false));
  room.add(box(0.1, 0.24, ROOM_H, darkWoodMat, -HX + 0.05, 0.12, 0, false));
  room.add(box(0.1, 0.24, ROOM_H, darkWoodMat, HX - 0.05, 0.12, 0, false));

  // --- Central notice board -------------------------------------------
  // The want-and-offer board: a double-sided cork board on two stout
  // posts at the room's heart, pinned with paper notes. The header
  // strip and the note cards are drawn on the cork texture; a few
  // raised 3D cards and brass pins give it depth up close. Tapping it
  // focuses the camera and fires opts.onBoard.
  const boardPickMeshes = [];
  const boardWorld = new THREE.Vector3(0, 0, -0.6);
  const boardTex = makeCanvas(1024, 640, (c, w, h) => {
    c.fillStyle = "#c9a06b";
    c.fillRect(0, 0, w, h);
    let seed = 53;
    const rnd = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    // Cork speckle.
    for (let s = 0; s < 5200; s++) {
      c.fillStyle = rnd() > 0.5 ? "rgba(140,100,55,.16)" : "rgba(240,220,180,.14)";
      c.fillRect(rnd() * w, rnd() * h, 2.4, 2.4);
    }
    // Header strip.
    c.fillStyle = "#5f4225";
    c.fillRect(0, 0, w, 92);
    c.fillStyle = "#f2e3c2";
    c.font = "700 52px Georgia, 'Times New Roman', serif";
    c.textAlign = "center";
    c.textBaseline = "middle";
    c.fillText("WANTS - OFFERS", w / 2, 48);
    // Drawn note cards in two loose columns: wants on the left,
    // offers on the right, each with ruled lines and a pin dot.
    const card = (x, y, cw, ch, fill, pin) => {
      c.fillStyle = "rgba(80,55,25,.25)";
      c.fillRect(x + 5, y + 6, cw, ch);
      c.fillStyle = fill;
      c.fillRect(x, y, cw, ch);
      c.fillStyle = "rgba(90,65,40,.4)";
      for (let ly = y + 34; ly < y + ch - 12; ly += 22) {
        c.fillRect(x + 14, ly, cw - 28 - rnd() * 40, 4);
      }
      c.fillStyle = pin;
      c.beginPath(); c.arc(x + cw / 2, y + 12, 7, 0, 7); c.fill();
    };
    const fills = ["#fbf5e4", "#f6e8c8", "#eef0dc", "#f9ecec", "#e8eef4"];
    const pins = ["#c0563a", "#2e6f6a", "#d9a441", "#7a4a6e"];
    let ci = 0;
    for (const colX of [52, 356, 660]) {
      for (let row = 0; row < 3; row++) {
        if (ci === 4 && row === 1) continue; // one gap: a note was taken
        card(colX + (rnd() * 14 - 7), 128 + row * 164 + (rnd() * 10 - 5), 240, 132,
          fills[ci % fills.length], pins[ci % pins.length]);
        ci++;
      }
    }
  });
  {
    const g = new THREE.Group();
    g.position.copy(boardWorld);
    // Posts and feet.
    for (const side of [-1, 1]) {
      g.add(box(0.22, 3.3, 0.22, postMat, side * 1.9, 1.65, 0));
      g.add(box(0.9, 0.14, 0.6, darkWoodMat, side * 1.9, 0.07, 0));
    }
    g.add(box(4.3, 0.16, 0.16, darkWoodMat, 0, 3.28, 0));
    // Board panel: cork faces front and back, wood frame all round.
    const panel = new THREE.Mesh(
      new THREE.BoxGeometry(4.1, 2.5, 0.1),
      [
        darkWoodMat, darkWoodMat, darkWoodMat, darkWoodMat,
        std(0xffffff, { map: boardTex, roughness: 0.95 }),
        std(0xffffff, { map: boardTex, roughness: 0.95 }),
      ]
    );
    panel.position.set(0, 1.95, 0);
    panel.castShadow = panel.receiveShadow = true;
    g.add(panel);
    g.add(box(4.3, 0.14, 0.16, darkWoodMat, 0, 3.24, 0));
    g.add(box(4.3, 0.14, 0.16, darkWoodMat, 0, 0.66, 0));
    g.add(box(0.14, 2.72, 0.16, darkWoodMat, -2.08, 1.95, 0));
    g.add(box(0.14, 2.72, 0.16, darkWoodMat, 2.08, 1.95, 0));
    // A ledge along the bottom with chalk sticks and spare pins.
    g.add(box(3.9, 0.07, 0.3, postMat, 0, 0.6, 0.12, false));
    for (let i = 0; i < 4; i++) {
      g.add(cyl(0.025, 0.025, 0.22, std(0xfbf7ee), -1.4 + i * 0.3, 0.66, 0.14, 6));
    }
    // Raised note cards pinned over the front face.
    const noteMats = [std(0xfbf5e4), std(0xf6e8c8), std(0xeef0dc), std(0xf9ecec)];
    const noteSpots = [
      [-1.35, 2.35, 0.06], [-0.35, 2.1, -0.05], [0.75, 2.4, 0.04], [1.5, 2.0, -0.06],
      [-1.1, 1.35, -0.04], [0.25, 1.3, 0.05], [1.35, 1.25, 0.03],
    ];
    noteSpots.forEach(([nx, ny, tilt], i) => {
      const note = box(0.52, 0.42, 0.02, noteMats[i % noteMats.length], nx, ny, 0.08, false);
      note.rotation.z = tilt;
      g.add(note);
      const pin = new THREE.Mesh(new THREE.SphereGeometry(0.035, 8, 8), std(AWNING_PAIRS[i % AWNING_PAIRS.length][0], { roughness: 0.4 }));
      pin.position.set(nx, ny + 0.17, 0.1);
      g.add(pin);
    });
    g.traverse((o) => {
      if (o.isMesh) {
        o.userData.board = true;
        boardPickMeshes.push(o);
      }
    });
    room.add(g);
  }
  // Low benches facing the board, so a muse can sit and read the pins.
  function bench(x, z, rotY) {
    const g = new THREE.Group();
    g.add(box(2.2, 0.12, 0.5, woodMat, 0, 0.46, 0));
    g.add(box(2.14, 0.1, 0.54, std(0xc2704e, { roughness: 1 }), 0, 0.55, 0));
    for (const side of [-1, 1]) {
      g.add(box(0.14, 0.42, 0.44, postMat, side * 0.95, 0.21, 0));
    }
    g.position.set(x, 0, z);
    g.rotation.y = rotY;
    room.add(g);
  }
  bench(0, 1.9, 0);
  bench(-3.4, -0.6, Math.PI / 2);
  bench(3.4, -0.6, -Math.PI / 2);

  // --- Market stalls ----------------------------------------------------
  // A stall is a wood counter on four posts under a slanted striped
  // awning, dressed with crates, jars, produce and folded cloth. The
  // awning stripe texture is generated per color pair and cached.
  const stripeTexCache = new Map();
  function stripeTex(pair) {
    const key = pair.join("-");
    let t = stripeTexCache.get(key);
    if (t) return t;
    const hex = (n) => "#" + n.toString(16).padStart(6, "0");
    t = makeCanvas(256, 256, (c, w, h) => {
      const sw = 32;
      for (let x = 0; x < w; x += sw) {
        c.fillStyle = hex(pair[(x / sw) % 2 === 0 ? 0 : 1]);
        c.fillRect(x, 0, sw, h);
      }
      // Cloth shading: soft vertical folds.
      for (let x = 0; x < w; x += sw) {
        c.fillStyle = "rgba(90,60,30,.10)";
        c.fillRect(x, 0, 4, h);
        c.fillStyle = "rgba(255,255,255,.10)";
        c.fillRect(x + sw - 5, 0, 4, h);
      }
    });
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    stripeTexCache.set(key, t);
    return t;
  }
  const goodsMats = [
    std(0xd9704e, { roughness: 0.6 }), std(0xe8b84b, { roughness: 0.6 }),
    std(0x7fae72, { roughness: 0.7 }), std(0xb4653f, { roughness: 0.7 }),
    std(0x8a6ea8, { roughness: 0.7 }), std(0xf2e3c2, { roughness: 0.8 }),
  ];
  const jarMat = std(0xd9c9a8, { roughness: 0.35 });

  function crate(x, y, z, s = 1, rotY = 0) {
    const g = new THREE.Group();
    g.add(box(0.62 * s, 0.5 * s, 0.62 * s, woodMat, 0, 0, 0));
    // Corner battens and a rim read as crate joinery at room scale.
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
      g.add(box(0.09 * s, 0.54 * s, 0.09 * s, postMat, sx * 0.28 * s, 0, sz * 0.28 * s, false));
    }
    g.add(box(0.66 * s, 0.08 * s, 0.66 * s, postMat, 0, 0.25 * s, 0, false));
    g.add(box(0.66 * s, 0.08 * s, 0.66 * s, postMat, 0, -0.25 * s, 0, false));
    g.position.set(x, y, z);
    g.rotation.y = rotY;
    return g;
  }
  function barrel(x, z, s = 1) {
    const g = new THREE.Group();
    const body = cyl(0.34 * s, 0.34 * s, 0.85 * s, woodMat, 0, 0.43 * s, 0, 14);
    body.scale.set(1, 1, 1);
    g.add(body);
    // Belly bulge: a squat wider ring at mid height.
    const belly = cyl(0.38 * s, 0.38 * s, 0.3 * s, woodMat, 0, 0.43 * s, 0, 14);
    g.add(belly);
    for (const by of [0.16, 0.7]) {
      const band = cyl(0.365 * s, 0.365 * s, 0.05 * s, std(0x4a4038, { metalness: 0.6, roughness: 0.5 }), 0, by * s, 0, 14);
      g.add(band);
    }
    g.add(cyl(0.3 * s, 0.3 * s, 0.04 * s, darkWoodMat, 0, 0.87 * s, 0, 14));
    g.position.set(x, 0, z);
    return g;
  }

  function stall(x, z, rotY, pairIdx, seedBase) {
    const g = new THREE.Group();
    const pair = AWNING_PAIRS[pairIdx % AWNING_PAIRS.length];
    let seed = seedBase;
    const rnd = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    // Counter: plank top on a slatted front, back shelf behind.
    g.add(box(3.2, 0.1, 1.15, woodMat, 0, 1.0, 0.25));
    g.add(box(3.2, 0.92, 0.12, woodMat, 0, 0.5, 0.78));
    g.add(box(3.2, 0.92, 0.5, woodMat, 0, 0.5, -0.28));
    g.add(box(3.0, 0.07, 0.42, woodMat, 0, 1.62, -0.42));
    // Posts: tall at the back, shorter at the front, awning slanted.
    for (const [px, pz, ph] of [[-1.5, -0.55, 2.75], [1.5, -0.55, 2.75], [-1.5, 0.8, 2.3], [1.5, 0.8, 2.3]]) {
      g.add(box(0.13, ph, 0.13, postMat, px, ph / 2, pz));
    }
    const awning = new THREE.Mesh(
      new THREE.BoxGeometry(3.55, 0.05, 1.95),
      std(0xffffff, { map: stripeTex(pair), roughness: 0.95 })
    );
    awning.position.set(0, 2.62, 0.12);
    awning.rotation.x = 0.32;
    awning.castShadow = awning.receiveShadow = true;
    g.add(awning);
    // Scalloped valance along the awning's front edge.
    for (let i = 0; i < 7; i++) {
      const v = new THREE.Mesh(
        new THREE.SphereGeometry(0.16, 8, 6, 0, Math.PI * 2, 0, Math.PI / 2),
        std(pair[0], { roughness: 0.95 })
      );
      v.scale.set(1, 0.7, 0.5);
      v.rotation.x = Math.PI / 2 + 0.32;
      v.position.set(-1.5 + i * 0.5, 2.42, 1.02);
      g.add(v);
    }
    // Goods on the counter: produce piles, jars, folded cloth stacks.
    for (let i = 0; i < 5; i++) {
      const gx = -1.25 + i * 0.62;
      const kind = Math.floor(rnd() * 3);
      if (kind === 0) {
        for (let p = 0; p < 4; p++) {
          const ball = new THREE.Mesh(new THREE.SphereGeometry(0.11, 9, 8), goodsMats[(pairIdx + i + p) % goodsMats.length]);
          ball.position.set(gx + (p % 2) * 0.2 - 0.1, 1.13 + Math.floor(p / 2) * 0.17, 0.3 + (p % 2) * 0.14);
          ball.castShadow = true;
          g.add(ball);
        }
      } else if (kind === 1) {
        g.add(cyl(0.1, 0.1, 0.3, jarMat, gx, 1.2, 0.3, 9));
        g.add(cyl(0.11, 0.11, 0.05, postMat, gx, 1.37, 0.3, 9));
      } else {
        for (let f = 0; f < 3; f++) {
          g.add(box(0.42, 0.09, 0.34, goodsMats[(pairIdx + i + f) % goodsMats.length], gx, 1.1 + f * 0.1, 0.3, false));
        }
      }
    }
    // Jars and baskets on the back shelf.
    for (let j = 0; j < 4; j++) {
      g.add(cyl(0.09, 0.09, 0.26, jarMat, -1.2 + j * 0.8, 1.79, -0.42, 8));
    }
    // A crate and a barrel tucked at the stall's side.
    const sideCrate = crate(1.95, 0.26, 0.55, 1, rnd() * 0.6 - 0.3);
    g.add(sideCrate);
    g.position.set(x, 0, z);
    g.rotation.y = rotY;
    room.add(g);
    return g;
  }
  // Back row faces the room; side stalls turn inward. The middle of
  // the back wall is left open behind the board for the busiest lane.
  stall(-6.6, -4.95, 0, 0, 101);
  stall(-3.3, -4.95, 0, 1, 202);
  stall(3.3, -4.95, 0, 2, 303);
  stall(6.6, -4.95, 0, 3, 404);
  stall(-8.85, -2.4, Math.PI / 2, 4, 505);
  stall(-8.85, 2.6, Math.PI / 2, 1, 606);
  stall(8.85, -2.4, -Math.PI / 2, 2, 707);
  stall(8.85, 2.6, -Math.PI / 2, 0, 808);

  // Crate and barrel clusters in the front corners and by the board:
  // stock waiting to be unpacked, kept clear of the runners.
  function cluster(x, z, seedBase) {
    let seed = seedBase;
    const rnd = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    room.add(crate(x, 0.26, z, 1, rnd() * 0.5));
    room.add(crate(x + 0.15, 0.78, z - 0.05, 0.85, rnd() * 0.5 - 0.25));
    room.add(crate(x + 0.85, 0.26, z + 0.3, 0.9, rnd() * 0.5));
    room.add(barrel(x - 0.75, z + 0.45, 0.95));
    // A few loose goods on the top crate.
    for (let p = 0; p < 3; p++) {
      const ball = new THREE.Mesh(new THREE.SphereGeometry(0.1, 9, 8), goodsMats[(seedBase + p) % goodsMats.length]);
      ball.position.set(x + 0.02 + p * 0.16, 1.12, z - 0.08 + (p % 2) * 0.14);
      ball.castShadow = true;
      room.add(ball);
    }
  }
  cluster(-8.6, 5.1, 3);
  cluster(8.4, 5.0, 5);
  cluster(-4.6, -3.1, 7);
  room.add(barrel(4.9, -3.3, 1));
  room.add(barrel(5.55, -2.85, 0.8));
  room.add(crate(-5.5, 0.26, 4.9, 1, 0.3));
  room.add(crate(5.6, 0.26, 4.85, 1, -0.2));

  // --- Lanterns and string lights ---------------------------------------
  // Emissive amber glass shared by the post lanterns and every string
  // bulb, so the whole set warms up together after dark (applySceneTime).
  const lanternMat = new THREE.MeshStandardMaterial({
    color: 0xffd9a0, emissive: 0xffa64d, emissiveIntensity: 1.1, roughness: 0.5,
  });
  const bulbMat = new THREE.MeshStandardMaterial({
    color: 0xffe2b0, emissive: 0xffb85c, emissiveIntensity: 1.15, roughness: 0.5,
  });
  // Two lantern posts flanking the board.
  function lanternPost(x, z) {
    const g = new THREE.Group();
    g.add(box(0.16, 3.1, 0.16, postMat, 0, 1.55, 0));
    g.add(box(0.5, 0.08, 0.5, darkWoodMat, 0, 3.16, 0));
    g.add(box(0.34, 0.44, 0.34, lanternMat, 0, 2.88, 0, false));
    g.add(box(0.4, 0.06, 0.4, brassMat, 0, 2.64, 0, false));
    g.position.set(x, 0, z);
    room.add(g);
  }
  lanternPost(-2.9, -0.6);
  lanternPost(2.9, -0.6);

  // String lights: sagging spans between the walls and the board
  // posts, drawn as a thin dark cord with warm bulbs along the catenary.
  const cordMat = new THREE.LineBasicMaterial({ color: 0x4a3826 });
  const bulbGeo = new THREE.SphereGeometry(0.055, 8, 8);
  function stringLights(a, b, sag = 0.55) {
    const pts = [];
    const n = 22;
    for (let i = 0; i <= n; i++) {
      const k = i / n;
      const p = new THREE.Vector3(
        a.x + (b.x - a.x) * k,
        a.y + (b.y - a.y) * k - Math.sin(k * Math.PI) * sag,
        a.z + (b.z - a.z) * k
      );
      pts.push(p);
      if (i > 0 && i < n && i % 2 === 0) {
        const bulb = new THREE.Mesh(bulbGeo, bulbMat);
        bulb.position.copy(p);
        bulb.position.y -= 0.09;
        room.add(bulb);
        room.add(cyl(0.015, 0.015, 0.07, darkWoodMat, p.x, p.y - 0.03, p.z, 5));
      }
    }
    const geo = new THREE.BufferGeometry().setFromPoints(pts);
    room.add(new THREE.Line(geo, cordMat));
  }
  stringLights(new THREE.Vector3(-9.6, 3.9, -5.2), new THREE.Vector3(-2.9, 3.3, -0.6));
  stringLights(new THREE.Vector3(9.6, 3.9, -5.2), new THREE.Vector3(2.9, 3.3, -0.6));
  stringLights(new THREE.Vector3(-2.9, 3.3, -0.6), new THREE.Vector3(2.9, 3.3, -0.6), 0.4);
  stringLights(new THREE.Vector3(-9.6, 3.9, 4.6), new THREE.Vector3(9.6, 3.9, 4.6), 0.7);
  stringLights(new THREE.Vector3(-9.6, 3.9, -5.2), new THREE.Vector3(-9.6, 3.9, 4.6), 0.7);
  stringLights(new THREE.Vector3(9.6, 3.9, -5.2), new THREE.Vector3(9.6, 3.9, 4.6), 0.7);

  // Pennant bunting along the back wall: little cloth triangles in the
  // awning colors on a sagging cord, pure festivity, no light.
  function bunting(x0, x1, y, z) {
    const pts = [];
    const n = 16;
    const triMats = AWNING_PAIRS.map(([stripe]) => std(stripe, { roughness: 0.95, side: THREE.DoubleSide }));
    for (let i = 0; i <= n; i++) {
      const k = i / n;
      const px = x0 + (x1 - x0) * k;
      const py = y - Math.sin(k * Math.PI) * 0.45;
      pts.push(new THREE.Vector3(px, py, z));
      if (i > 0 && i < n) {
        const shape = new THREE.Shape();
        shape.moveTo(-0.16, 0);
        shape.lineTo(0.16, 0);
        shape.lineTo(0, -0.34);
        shape.closePath();
        const tri = new THREE.Mesh(new THREE.ShapeGeometry(shape), triMats[i % triMats.length]);
        tri.position.set(px, py, z);
        tri.castShadow = true;
        room.add(tri);
      }
    }
    room.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), cordMat));
  }
  bunting(-HX + 0.5, HX - 0.5, WALL_H - 0.35, -HZ + 0.3);

  // --- Avatars ----------------------------------------------------------
  // Little Muse avatars, identical in build to the cafe and lobby
  // views: capsule body in the agent color, cream head with a face,
  // tiny cap, waddling feet, swinging arms. Geometries shared; body
  // materials cached per color.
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
  const avatarPickMeshes = [];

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
    // Arms on shoulder pivots so they can swing.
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
      projV.set(av.group.position.x, 1.95, av.group.position.z).project(camera);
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
        // Idle: glance around slowly.
        av.headG.rotation.y = Math.sin(av.phase * 0.35) * 0.4;
      }
      // Talking pulse ring.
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

  // --- Picking + camera --------------------------------------------------
  // Tap (not drag) resolves in priority order: muse, notice board,
  // open floor. Board and floor taps also focus the camera on the
  // spot; the caller decides what the tap means.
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
    const bHits = raycaster.intersectObjects(boardPickMeshes, false);
    if (bHits.length) {
      return { kind: "board", world: boardWorld.clone() };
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
      } else if (hit.kind === "board") {
        focusRing.visible = false;
        const bw = serverToWorld(500, 310);
        focusGoal = { x: bw.x, z: boardWorld.z, zoom: 1.9 };
        onBoard();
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
      for (const pl of lanternLights) pl.intensity = poolBase * fl;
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
