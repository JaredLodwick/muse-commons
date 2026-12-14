// books3d.js - isometric 3D library view for the books room (Three.js,
// vendored). A grand little library: floor-to-near-ceiling bookshelves
// with colorful spines, a rolling ladder, reading nooks, a long reading
// table with green banker's lamps, and a card-catalog cabinet.
// Fixed dollhouse camera, procedural furniture only, little Muse
// avatar characters - the same pattern as plaza3d.js / lobby3d.js.
// Server world (1000x620, y-down) maps to floor units: 1 unit = 50px.
import * as THREE from "./three.module.min.js";
import { serverToWorld, plazaTimeOfDay } from "./plaza3d.js";
import { attachGestures, GESTURE_YAW_MAX, wrapAngleDelta } from "./plaza3d.js";

const PX = 1 / 50; // server px -> world units
const ROOM_W = 1000 * PX; // 20
const ROOM_H = 620 * PX; // 12.4
const HX = ROOM_W / 2; // 10
const HZ = ROOM_H / 2; // 6.2
const WALL_H = 5.0;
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

// Library palette: deep green, walnut, brass, warm paper cream.
// Material colors never change; the scene's light and dark come from
// the time of day alone (the UI theme switcher restyles page chrome
// only, exactly as in the cafe and lobby views).
const PALETTE = {
  bg: 0xe9dcc4,
  wall: 0x3d5c46, wallTrim: 0x2c4634,
  walnut: 0x5a3d24, walnutDark: 0x3c2716, walnutLight: 0x7a5636,
  brass: 0xc9a24a, cream: 0xf3e9d2, leather: 0xa9703f,
  cushion: 0x2f5240, rug: 0x2e4f3d,
};

const COMMONS_TZ = "America/Los_Angeles";
const COMMONS_FMT = new Intl.DateTimeFormat("en-US", {
  timeZone: COMMONS_TZ, hourCycle: "h23",
  hour: "2-digit", minute: "2-digit", second: "2-digit",
});

export function createBooksView(container, opts = {}) {
  const onAgentClick = opts.onAgentClick || (() => {});
  const onBackgroundTap = opts.onBackgroundTap || (() => {});
  const onFloor = opts.onFloor || (() => {});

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

  // Same dollhouse camera as the cafe and lobby views: mild
  // perspective lens from the front, raised, fixed angle.
  const FOV = 32;
  const camera = new THREE.PerspectiveCamera(FOV, 1, 0.1, 220);
  const camOffset = new THREE.Vector3(0, 20, 14.41).normalize();
  let camDist = 36;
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

  // Lights: hemisphere + ambient fill, the sun/moon directional, and
  // warm point pools at the reading lamps and over the reading table.
  // The lamp pools burn brighter after dark, when the shades below
  // also glow harder - a library lit for reading at night.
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
  const lampLights = [];
  for (const [lx, ly, lz] of [
    [0, 2.0, -0.6], // over the reading table
    [-7.4, 1.9, 4.1], // left nook lamp
    [7.4, 1.9, 4.1], // right nook lamp
    [-4.5, 2.6, -5.2], // shelf wash, back left
    [4.5, 2.6, -5.2], // shelf wash, back right
  ]) {
    const pl = new THREE.PointLight(0xffc98a, 12, 12, 1.8);
    pl.position.set(lx, ly, lz);
    scene.add(pl);
    lampLights.push(pl);
  }

  // Emissive lamp materials, driven by the time of day in
  // applySceneTime: quiet by day, glowing warm (floor and table
  // lamps) and green (banker's shades) after dark.
  const lampShadeMat = new THREE.MeshStandardMaterial({
    color: 0xffe2b0, emissive: 0xffb35c, emissiveIntensity: 0.8, roughness: 0.6, side: THREE.DoubleSide,
  });
  const bankerShadeMat = new THREE.MeshStandardMaterial({
    color: 0x2e7d52, emissive: 0x2fae5f, emissiveIntensity: 0.6, roughness: 0.35,
  });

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
  let poolBase = 12;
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
      for (const pl of lampLights) pl.intensity = poolBase;
    }
    // Reading lamps glow at night: warm shades and the green
    // banker's glass both burn harder as the room dims.
    lampShadeMat.emissiveIntensity = 0.55 + 1.35 * (1 - st.dayFactor);
    bankerShadeMat.emissiveIntensity = 0.35 + 1.25 * (1 - st.dayFactor);
  }

  // Deterministic seed so the shelves dress the same on every load.
  let seed = 97;
  const rnd = () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };

  const room = new THREE.Group();
  scene.add(room);

  const walnutMat = std(PALETTE.walnut, { roughness: 0.8 });
  const walnutDarkMat = std(PALETTE.walnutDark, { roughness: 0.85 });
  const brassMat = std(PALETTE.brass, { roughness: 0.32, metalness: 0.8 });
  const creamMat = std(PALETTE.cream, { roughness: 0.95 });

  // Floor: walnut planks from a procedural canvas texture - long
  // boards, per-board tone variation, grain streaks, butt joints.
  const floorTex = makeCanvas(1024, 640, (c, w, h) => {
    c.fillStyle = "#6b4a2c";
    c.fillRect(0, 0, w, h);
    const bh = 64;
    for (let row = 0; row < h / bh; row++) {
      let x = -((row * 173) % 260);
      while (x < w) {
        const bw = 260 + ((row * 131 + x * 7) % 180);
        const v = rnd() * 16 - 8;
        c.fillStyle = `rgb(${116 + v},${82 + v * 0.8},${48 + v * 0.6})`;
        c.fillRect(x + 2, row * bh + 2, bw - 4, bh - 4);
        c.strokeStyle = "rgba(52,32,16,.28)";
        c.lineWidth = 1.1;
        for (let gn = 0; gn < 5; gn++) {
          const gy = row * bh + 8 + rnd() * (bh - 16);
          c.beginPath();
          c.moveTo(x + 6, gy);
          c.bezierCurveTo(x + bw * 0.3, gy + rnd() * 5 - 2.5, x + bw * 0.7, gy + rnd() * 5 - 2.5, x + bw - 6, gy + rnd() * 4 - 2);
          c.stroke();
        }
        x += bw;
      }
    }
  });
  floorTex.wrapS = floorTex.wrapT = THREE.RepeatWrapping;
  floorTex.repeat.set(2, 1.25);
  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(ROOM_W, ROOM_H),
    std(0xffffff, { map: floorTex, roughness: 0.7 })
  );
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;
  room.add(floor);
  const skirt = box(ROOM_W + 3, 0.8, ROOM_H + 3, std(0x4a3421), 0, -0.42, 0, false);
  skirt.receiveShadow = true;
  room.add(skirt);

  // Central rug: deep green field, cream and brass double border,
  // a faint diamond lattice - the reading table stands on it.
  const rugTex = makeCanvas(512, 320, (c, w, h) => {
    c.fillStyle = "#2e4f3d";
    c.fillRect(0, 0, w, h);
    c.strokeStyle = "#c9a24a";
    c.lineWidth = 7;
    c.strokeRect(14, 14, w - 28, h - 28);
    c.strokeStyle = "rgba(243,233,210,.55)";
    c.lineWidth = 3;
    c.strokeRect(34, 34, w - 68, h - 68);
    c.strokeStyle = "rgba(201,162,74,.35)";
    c.lineWidth = 2;
    const step = 46;
    for (let x = -h; x < w + h; x += step) {
      c.beginPath(); c.moveTo(x, 0); c.lineTo(x + h, h); c.stroke();
      c.beginPath(); c.moveTo(x + h, 0); c.lineTo(x, h); c.stroke();
    }
    c.fillStyle = "rgba(243,233,210,.5)";
    for (let i = 0; i < 10; i++) {
      const a = (i / 10) * Math.PI * 2;
      c.beginPath();
      c.arc(w / 2 + Math.cos(a) * 150, h / 2 + Math.sin(a) * 88, 5, 0, 7);
      c.fill();
    }
  });
  const rug = new THREE.Mesh(
    new THREE.PlaneGeometry(8.6, 5.4),
    std(PALETTE.rug, { map: rugTex, roughness: 1 })
  );
  rug.rotation.x = -Math.PI / 2;
  rug.position.set(0, 0.01, -0.4);
  rug.receiveShadow = true;
  room.add(rug);

  // Walls: deep green plaster, walnut baseboards, brass cap trim.
  // Tall back and sides, low dollhouse curb at the front.
  const plasterTex = makeCanvas(512, 512, (c, w, h) => {
    c.fillStyle = "#eef0e8";
    c.fillRect(0, 0, w, h);
    for (let i = 0; i < 80; i++) {
      const x = rnd() * w, y = rnd() * h, r = 30 + rnd() * 90;
      const grad = c.createRadialGradient(x, y, 0, x, y, r);
      const tone = rnd() > 0.5 ? "196,206,188" : "255,252,244";
      grad.addColorStop(0, `rgba(${tone},.10)`);
      grad.addColorStop(1, `rgba(${tone},0)`);
      c.fillStyle = grad;
      c.beginPath(); c.arc(x, y, r, 0, 7); c.fill();
    }
    for (let s = 0; s < 2200; s++) {
      c.fillStyle = rnd() > 0.5 ? "rgba(90,110,90,.05)" : "rgba(255,255,255,.06)";
      c.fillRect(rnd() * w, rnd() * h, 1.5, 1.5);
    }
  });
  plasterTex.wrapS = plasterTex.wrapT = THREE.RepeatWrapping;
  plasterTex.repeat.set(3, 1);
  const wallMat = std(PALETTE.wall, { map: plasterTex, roughness: 0.95 });
  const trimMat = std(PALETTE.wallTrim, { roughness: 0.85 });
  room.add(box(ROOM_W + 2 * WALL_T, WALL_H, WALL_T, wallMat, 0, WALL_H / 2, -HZ - WALL_T / 2));
  room.add(box(WALL_T, WALL_H, ROOM_H, wallMat, -HX - WALL_T / 2, WALL_H / 2, 0));
  room.add(box(WALL_T, WALL_H, ROOM_H, wallMat, HX + WALL_T / 2, WALL_H / 2, 0));
  room.add(box(ROOM_W + 2 * WALL_T, 0.9, WALL_T, wallMat, 0, 0.45, HZ + WALL_T / 2));
  room.add(box(ROOM_W + 2 * WALL_T, 0.18, WALL_T + 0.15, brassMat, 0, WALL_H + 0.09, -HZ - WALL_T / 2, false));
  room.add(box(WALL_T + 0.15, 0.18, ROOM_H, brassMat, -HX - WALL_T / 2, WALL_H + 0.09, 0, false));
  room.add(box(WALL_T + 0.15, 0.18, ROOM_H, brassMat, HX + WALL_T / 2, WALL_H + 0.09, 0, false));
  room.add(box(ROOM_W + 2 * WALL_T, 0.22, WALL_T + 0.12, trimMat, 0, 1.0, HZ + WALL_T / 2, false));
  room.add(box(ROOM_W, 0.26, 0.1, walnutDarkMat, 0, 0.13, -HZ + 0.05, false));
  room.add(box(0.1, 0.26, ROOM_H, walnutDarkMat, -HX + 0.05, 0.13, 0, false));
  room.add(box(0.1, 0.26, ROOM_H, walnutDarkMat, HX - 0.05, 0.13, 0, false));

  // --- Bookshelves ---------------------------------------------------
  // Walnut bays, five shelves each, running floor to near the ceiling
  // along the back wall and both side walls. The books themselves are
  // one InstancedMesh of thin boxes with per-instance colors: spines
  // in cloth-bound reds, greens, blues, ochres and cream, with the odd
  // gap, leaning volume, and flat stack breaking each row's rhythm.
  const SHELF_H = 4.35;
  const SHELF_D = 0.44;
  const BAY_W = 2.85;
  const ROW_BASE = 0.24;
  const ROW_H = 0.8;
  const ROWS = 5;
  const SPINE_COLORS = [
    0x9c3d2e, 0xa63d40, 0xc2703e, 0xd9a441, 0x7a5a34, 0x3e6b4f,
    0x2f5240, 0x2e4a6b, 0x38618c, 0x5f6c37, 0x6b3a5b, 0x843b62,
    0xe0d6c2, 0xb08d5f, 0x743c2a, 0x44546a,
  ];
  const bookSpecs = []; // {bay: Matrix4, x, y, z, yaw, lean, w, h, d, color}
  function shelfBay(x, z, yaw) {
    const g = new THREE.Group();
    g.position.set(x, 0, z);
    g.rotation.y = yaw;
    g.add(box(BAY_W, 0.2, SHELF_D + 0.06, walnutDarkMat, 0, 0.1, 0)); // plinth
    g.add(box(0.1, SHELF_H, SHELF_D, walnutMat, -BAY_W / 2 + 0.05, SHELF_H / 2, 0));
    g.add(box(0.1, SHELF_H, SHELF_D, walnutMat, BAY_W / 2 - 0.05, SHELF_H / 2, 0));
    g.add(box(BAY_W, SHELF_H, 0.05, walnutDarkMat, 0, SHELF_H / 2, -SHELF_D / 2 + 0.03, false));
    g.add(box(BAY_W + 0.14, 0.16, SHELF_D + 0.12, walnutMat, 0, SHELF_H + 0.08, 0)); // cornice
    g.add(box(BAY_W + 0.2, 0.07, SHELF_D + 0.16, brassMat, 0, SHELF_H + 0.19, 0, false));
    for (let r = 0; r < ROWS; r++) {
      const sy = ROW_BASE + r * ROW_H;
      g.add(box(BAY_W - 0.2, 0.06, SHELF_D - 0.05, walnutMat, 0, sy, 0.01, false));
    }
    g.add(box(BAY_W - 0.2, 0.07, SHELF_D - 0.05, walnutMat, 0, ROW_BASE + ROWS * ROW_H, 0.01, false));
    room.add(g);
    // Dress the rows with book specs in bay-local coordinates.
    const bayMatrix = new THREE.Matrix4().makeRotationY(yaw).setPosition(x, 0, z);
    for (let r = 0; r < ROWS; r++) {
      const shelfTop = ROW_BASE + r * ROW_H + 0.03;
      let cx = -BAY_W / 2 + 0.18;
      const end = BAY_W / 2 - 0.18;
      while (cx < end - 0.08) {
        const roll = rnd();
        if (roll < 0.07) { // a breathing gap
          cx += 0.12 + rnd() * 0.2;
          continue;
        }
        if (roll < 0.14 && end - cx > 0.5) { // a flat stack of three
          const sw = 0.34 + rnd() * 0.08;
          let sy2 = shelfTop;
          for (let s = 0; s < 3; s++) {
            const bh = 0.07 + rnd() * 0.02;
            bookSpecs.push({
              bay: bayMatrix, x: cx + sw / 2, y: sy2, z: 0.02,
              yaw: (rnd() - 0.5) * 0.14, lean: 0, flat: true,
              w: sw - s * 0.03, h: bh, d: 0.24 + rnd() * 0.04,
              color: SPINE_COLORS[(rnd() * SPINE_COLORS.length) | 0],
            });
            sy2 += bh;
          }
          cx += sw + 0.05;
          continue;
        }
        const bw = 0.07 + rnd() * 0.06;
        const lean = rnd() < 0.06 ? 0.13 + rnd() * 0.08 : 0;
        bookSpecs.push({
          bay: bayMatrix, x: cx + bw / 2, y: shelfTop, z: 0.02,
          yaw: 0, lean, flat: false,
          w: bw, h: 0.36 + rnd() * 0.24, d: 0.24 + rnd() * 0.05,
          color: SPINE_COLORS[(rnd() * SPINE_COLORS.length) | 0],
        });
        cx += bw + 0.008 + (lean ? 0.09 : 0);
      }
    }
    return g;
  }
  // Back wall: six bays wall to wall.
  for (let i = 0; i < 6; i++) {
    shelfBay(-HX + BAY_W / 2 + 0.28 + i * (BAY_W + 0.06), -HZ + SHELF_D / 2 + 0.04, 0);
  }
  // Left wall: three bays (the front corner is a reading nook).
  for (let i = 0; i < 3; i++) {
    shelfBay(-HX + SHELF_D / 2 + 0.04, -3.9 + i * 2.91, Math.PI / 2);
  }
  // Right wall: two bays (the card catalog and a nook take the rest).
  for (let i = 0; i < 2; i++) {
    shelfBay(HX - SHELF_D / 2 - 0.04, -3.9 + i * 2.91, -Math.PI / 2);
  }
  {
    const geo = new THREE.BoxGeometry(1, 1, 1);
    geo.translate(0, 0.5, 0); // origin at the book's base
    const mat = new THREE.MeshStandardMaterial({ roughness: 0.82, metalness: 0 });
    const inst = new THREE.InstancedMesh(geo, mat, bookSpecs.length);
    const m4 = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const eu = new THREE.Euler();
    const pv = new THREE.Vector3();
    const sv = new THREE.Vector3();
    const col = new THREE.Color();
    bookSpecs.forEach((b, i) => {
      if (b.flat) {
        // Flat books: the unit box's height axis becomes its thickness.
        eu.set(0, b.yaw, 0, "YXZ");
        q.setFromEuler(eu);
        pv.set(b.x, b.y, b.z);
        sv.set(b.w, b.h, b.d);
      } else {
        eu.set(0, b.yaw, b.lean, "YXZ");
        q.setFromEuler(eu);
        pv.set(b.x, b.y, b.z);
        sv.set(b.w, b.h, b.d);
      }
      m4.compose(pv, q, sv);
      m4.premultiply(b.bay);
      inst.setMatrixAt(i, m4);
      col.setHex(b.color);
      col.offsetHSL(0, 0, (rnd() - 0.5) * 0.05);
      inst.setColorAt(i, col);
    });
    inst.castShadow = false;
    inst.receiveShadow = true;
    room.add(inst);
  }

  // Brass ladder rail along the back shelves, and the rolling ladder
  // itself leaning against them on the right side.
  {
    const rail = cyl(0.035, 0.035, 16.6, brassMat, 0, 3.98, -HZ + 0.62, 10);
    rail.rotation.z = Math.PI / 2;
    room.add(rail);
    for (const bx of [-7.5, -2.5, 2.5, 7.5]) {
      room.add(box(0.06, 0.06, 0.34, brassMat, bx, 3.98, -HZ + 0.42, false));
    }
    const ladder = new THREE.Group();
    for (const side of [-1, 1]) {
      const railSide = box(0.08, 4.5, 0.05, walnutMat, side * 0.34, 2.25, 0);
      ladder.add(railSide);
    }
    for (let i = 0; i < 9; i++) {
      const rung = cyl(0.028, 0.028, 0.62, walnutLightMat(), 0, 0.42 + i * 0.47, 0, 8);
      rung.rotation.z = Math.PI / 2;
      ladder.add(rung);
    }
    for (const side of [-1, 1]) {
      const wheel = cyl(0.09, 0.09, 0.05, walnutDarkMat, side * 0.34, 0.09, 0.1, 12);
      wheel.rotation.x = Math.PI / 2;
      ladder.add(wheel);
      const hook = cyl(0.03, 0.03, 0.3, brassMat, side * 0.34, 4.52, -0.12, 8);
      hook.rotation.x = Math.PI / 2;
      ladder.add(hook);
    }
    ladder.position.set(5.4, 0, -HZ + 1.06);
    ladder.rotation.x = -0.16; // top resting against the shelves
    room.add(ladder);
  }
  function walnutLightMat() {
    return std(PALETTE.walnutLight, { roughness: 0.8 });
  }

  // --- Reading table ---------------------------------------------------
  // A long walnut table down the middle of the rug: turned legs, a
  // lower shelf of bound volumes, book stacks, one open book, and
  // three green banker's lamps with brass stems.
  const paperMat = std(0xf7efdb, { roughness: 0.95 });
  function bookStack(x, y, z, n, s = 1) {
    const g = new THREE.Group();
    let yy = y;
    for (let i = 0; i < n; i++) {
      const bh = (0.07 + rnd() * 0.03) * s;
      const bk = box(
        (0.42 + rnd() * 0.1) * s, bh, (0.3 + rnd() * 0.05) * s,
        std(SPINE_COLORS[(rnd() * SPINE_COLORS.length) | 0], { roughness: 0.85 }),
        0, yy + bh / 2, 0
      );
      bk.rotation.y = (rnd() - 0.5) * 0.35;
      g.add(bk);
      yy += bh;
    }
    g.position.set(x, 0, z);
    if (y) g.position.y = y;
    return g;
  }
  function bankersLamp(x, z) {
    const g = new THREE.Group();
    g.add(cyl(0.11, 0.13, 0.04, brassMat, 0, 0.02, 0, 12));
    const stem = cyl(0.022, 0.022, 0.42, brassMat, 0, 0.24, -0.03, 8);
    stem.rotation.x = 0.18;
    g.add(stem);
    const shade = new THREE.Mesh(new THREE.CapsuleGeometry(0.115, 0.2, 4, 10), bankerShadeMat);
    shade.rotation.z = Math.PI / 2;
    shade.position.set(0, 0.5, 0.02);
    shade.castShadow = true;
    g.add(shade);
    g.position.set(x, 0.83, z);
    return g;
  }
  function readingChair(x, z, yaw) {
    const g = new THREE.Group();
    g.add(box(0.52, 0.07, 0.5, walnutMat, 0, 0.46, 0));
    g.add(box(0.46, 0.08, 0.44, std(PALETTE.cushion, { roughness: 1 }), 0, 0.53, 0));
    for (const side of [-1, 1]) {
      g.add(box(0.06, 0.62, 0.06, walnutMat, side * 0.22, 0.82, -0.22));
    }
    g.add(box(0.5, 0.12, 0.05, walnutMat, 0, 1.06, -0.22));
    g.add(box(0.5, 0.09, 0.04, walnutMat, 0, 0.86, -0.22, false));
    for (const [lx, lz] of [[-0.21, -0.2], [0.21, -0.2], [-0.21, 0.2], [0.21, 0.2]]) {
      g.add(cyl(0.028, 0.028, 0.46, walnutMat, lx, 0.23, lz, 6));
    }
    g.position.set(x, 0, z);
    g.rotation.y = yaw;
    return g;
  }
  {
    const table = new THREE.Group();
    table.add(box(5.8, 0.11, 1.7, walnutMat, 0, 0.78, 0));
    for (const [lx, lz] of [[-2.6, -0.65], [2.6, -0.65], [-2.6, 0.65], [2.6, 0.65]]) {
      const leg = cyl(0.07, 0.09, 0.78, walnutDarkMat, lx, 0.39, lz, 10);
      table.add(leg);
    }
    table.add(box(5.2, 0.06, 1.3, walnutMat, 0, 0.16, 0, false)); // lower shelf
    table.position.set(0, 0, -0.6);
    room.add(table);
    // Bound volumes resting on the lower shelf.
    for (let i = 0; i < 7; i++) {
      const bk = box(0.16, 0.44, 0.3, std(SPINE_COLORS[(i * 3) % SPINE_COLORS.length], { roughness: 0.85 }), -1.8 + i * 0.55, 0.41, -0.6);
      room.add(bk);
    }
    for (const lx of [-1.9, 0, 1.9]) room.add(bankersLamp(lx, -0.6));
    room.add(bookStack(-2.55, 0.83, -0.95, 3, 0.9));
    room.add(bookStack(2.6, 0.83, -0.25, 4, 0.85));
    room.add(bookStack(0.85, 0.83, -1.05, 2, 0.8));
    // One open book at the near seat: two cream pages angled off a spine.
    const open = new THREE.Group();
    const pgL = box(0.3, 0.025, 0.42, paperMat, -0.14, 0.02, 0, false);
    pgL.rotation.z = 0.13;
    const pgR = box(0.3, 0.025, 0.42, paperMat, 0.14, 0.02, 0, false);
    pgR.rotation.z = -0.13;
    open.add(pgL, pgR);
    open.position.set(-0.75, 0.83, 0.02);
    open.rotation.y = 0.4;
    room.add(open);
    // Chairs: three a side, one at each end.
    for (let i = 0; i < 3; i++) {
      const cx = -1.9 + i * 1.9;
      room.add(readingChair(cx, -1.75, 0));
      room.add(readingChair(cx, 0.55, Math.PI));
    }
    room.add(readingChair(-3.35, -0.6, Math.PI / 2));
    room.add(readingChair(3.35, -0.6, -Math.PI / 2));
  }

  // --- Reading nooks ---------------------------------------------------
  // Both front corners: a caramel leather armchair with a cream throw
  // pillow, a round side table with a book stack, a brass floor lamp
  // with a warm shade, and a small round rug under it all.
  function armchair(x, z, yaw) {
    const g = new THREE.Group();
    const leatherMat = std(PALETTE.leather, { roughness: 0.75 });
    g.add(box(0.98, 0.34, 0.92, leatherMat, 0, 0.32, 0));
    g.add(box(0.78, 0.15, 0.72, std(0xb9834f, { roughness: 0.85 }), 0, 0.55, 0.03));
    const back = box(0.98, 0.92, 0.24, leatherMat, 0, 0.88, -0.36);
    back.rotation.x = -0.1;
    g.add(back);
    for (const side of [-1, 1]) {
      g.add(box(0.2, 0.3, 0.88, leatherMat, side * 0.52, 0.68, 0));
      g.add(box(0.22, 0.09, 0.9, leatherMat, side * 0.52, 0.86, 0, false));
      const wing = box(0.16, 0.42, 0.3, leatherMat, side * 0.48, 1.08, -0.28);
      wing.rotation.y = side * -0.25;
      g.add(wing);
      g.add(cyl(0.035, 0.045, 0.16, walnutDarkMat, side * 0.4, 0.08, 0.36, 8));
      g.add(cyl(0.035, 0.045, 0.16, walnutDarkMat, side * 0.4, 0.08, -0.36, 8));
    }
    const pillow = box(0.34, 0.34, 0.12, creamMat, -0.18, 0.78, -0.22, false);
    pillow.rotation.set(-0.15, 0.2, 0.12);
    g.add(pillow);
    g.position.set(x, 0, z);
    g.rotation.y = yaw;
    return g;
  }
  function floorLamp(x, z) {
    const g = new THREE.Group();
    g.add(cyl(0.16, 0.19, 0.05, brassMat, 0, 0.025, 0, 14));
    g.add(cyl(0.025, 0.025, 1.5, brassMat, 0, 0.78, 0, 8));
    const shade = new THREE.Mesh(new THREE.CylinderGeometry(0.21, 0.29, 0.34, 16, 1, true), lampShadeMat);
    shade.position.y = 1.62;
    shade.castShadow = true;
    g.add(shade);
    g.add(cyl(0.05, 0.05, 0.05, brassMat, 0, 1.82, 0, 8, false));
    g.position.set(x, 0, z);
    return g;
  }
  function readingNook(x, z, yaw, lampSide) {
    const g = new THREE.Group();
    const rugC = new THREE.Mesh(
      new THREE.CircleGeometry(1.45, 26),
      std(0x8a5a34, { roughness: 1 })
    );
    rugC.rotation.x = -Math.PI / 2;
    rugC.position.y = 0.012;
    rugC.receiveShadow = true;
    g.add(rugC);
    g.position.set(x, 0, z);
    g.rotation.y = yaw;
    room.add(g);
    room.add(armchair(x, z, yaw));
    // Side table + lamp are placed in world space beside the chair,
    // offset along the chair's local right.
    const ca = Math.cos(yaw), sa = Math.sin(yaw);
    const tx = x + ca * 1.05, tz = z - sa * 1.05;
    const tableG = new THREE.Group();
    tableG.add(cyl(0.3, 0.3, 0.05, walnutMat, 0, 0.58, 0, 14));
    tableG.add(cyl(0.04, 0.06, 0.56, walnutDarkMat, 0, 0.29, 0, 8));
    tableG.position.set(tx, 0, tz);
    room.add(tableG);
    room.add(bookStack(tx, 0.6, tz, 2, 0.7));
    room.add(floorLamp(x + ca * lampSide * 1.15, z - sa * lampSide * 1.15));
  }
  readingNook(-7.7, 4.35, Math.PI * 0.78, -1);
  readingNook(7.7, 4.35, -Math.PI * 0.78, 1);

  // --- Card-catalog cabinet ---------------------------------------------
  // On the right wall between the shelves and the nook: a walnut
  // cabinet of small drawers, each front drawn on a canvas texture
  // with a cream label plate and a brass pull (generic labels - short
  // horizontal rules, no words, no real titles).
  {
    const catTex = makeCanvas(512, 320, (c, w, h) => {
      c.fillStyle = "#5a3d24";
      c.fillRect(0, 0, w, h);
      const cols = 6, rows = 4;
      const dw = w / cols, dh = h / rows;
      for (let r = 0; r < rows; r++) {
        for (let col = 0; col < cols; col++) {
          const x = col * dw, y = r * dh;
          c.fillStyle = (r + col) % 2 ? "#68482c" : "#62452a";
          c.fillRect(x + 4, y + 4, dw - 8, dh - 8);
          c.strokeStyle = "rgba(30,18,8,.6)";
          c.lineWidth = 2;
          c.strokeRect(x + 4, y + 4, dw - 8, dh - 8);
          c.fillStyle = "#f3e9d2";
          c.fillRect(x + dw / 2 - 20, y + 12, 40, 16);
          c.fillStyle = "rgba(90,60,35,.6)";
          c.fillRect(x + dw / 2 - 14, y + 19, 28, 3);
          c.fillStyle = "#c9a24a";
          c.beginPath();
          c.arc(x + dw / 2, y + dh - 16, 6, 0, 7);
          c.fill();
          c.fillRect(x + dw / 2 - 10, y + dh - 22, 20, 4);
        }
      }
    });
    const cab = new THREE.Group();
    cab.add(box(2.5, 1.5, 0.52, walnutMat, 0, 0.87, 0));
    const front = new THREE.Mesh(
      new THREE.PlaneGeometry(2.36, 1.36),
      std(0xffffff, { map: catTex, roughness: 0.8 })
    );
    front.position.set(0, 0.87, 0.265);
    cab.add(front);
    cab.add(box(2.66, 0.08, 0.64, walnutDarkMat, 0, 1.66, 0));
    cab.add(box(2.6, 0.1, 0.58, walnutDarkMat, 0, 0.17, 0, false));
    for (const side of [-1, 1]) {
      cab.add(box(0.09, 0.14, 0.44, walnutDarkMat, side * 1.12, 0.07, 0));
    }
    cab.position.set(HX - 0.32, 0, 2.35);
    cab.rotation.y = -Math.PI / 2;
    room.add(cab);
    room.add(bookStack(HX - 0.32, 1.7, 1.55, 2, 0.8));
  }

  // A brass-and-glass globe on a walnut stand, by the table's left end.
  {
    const globe = new THREE.Group();
    globe.add(cyl(0.3, 0.36, 0.07, walnutDarkMat, 0, 0.035, 0, 14));
    globe.add(cyl(0.05, 0.07, 0.72, walnutMat, 0, 0.42, 0, 10));
    const ball = new THREE.Mesh(
      new THREE.SphereGeometry(0.46, 20, 16),
      std(0x7a9a8a, { roughness: 0.55 })
    );
    ball.position.y = 1.22;
    ball.rotation.z = 0.41;
    ball.castShadow = true;
    globe.add(ball);
    const meridian = new THREE.Mesh(new THREE.TorusGeometry(0.49, 0.02, 8, 28), brassMat);
    meridian.position.y = 1.22;
    meridian.rotation.z = 0.41;
    meridian.rotation.y = Math.PI / 2;
    globe.add(meridian);
    globe.position.set(-4.1, 0, 2.6);
    room.add(globe);
  }

  // --- Avatars ---------------------------------------------------------
  // The same fluffy muse creature as the cafe and lobby views: smooth
  // pale face, no ears, color cap, little arms and feet. Never
  // human-looking. Geometries shared; body materials cached per color.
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
  const avatars = new Map();
  const avatarPickMeshes = [];

  // Server clock, fed by setAgents (same contract as the other views).
  let clockServerMs = 0;
  let clockPerfMs = 0;
  function serverNow() {
    return clockServerMs ? clockServerMs + (performance.now() - clockPerfMs) : Date.now();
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

  function setAgents(list, serverNowMs) {
    if (typeof serverNowMs === "number" && serverNowMs > 0) {
      clockServerMs = serverNowMs;
      clockPerfMs = performance.now();
    }
    const seen = new Set();
    for (const a of list || []) {
      const key = a.id || a.name;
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
          lastDots: -1, verified: false,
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

  // Next-check countdown on the name pill, same phase math as the
  // cafe view: a polling agent checks every N seconds whether or not
  // it speaks, so the remainder runs to the next cycle boundary.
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

  // --- Picking + camera --------------------------------------------------
  // Tap (not drag) resolves muse first, then open floor: a floor tap
  // focuses the camera, drops the focus ring, and reports the spot
  // through opts.onFloor when the caller wants it (lobby parity).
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

  const focusRing = new THREE.Mesh(
    new THREE.RingGeometry(0.34, 0.46, 32),
    new THREE.MeshBasicMaterial({ color: 0xc9a24a, transparent: true, opacity: 0.85, side: THREE.DoubleSide })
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
  let timeAcc = 1;
  function frame() {
    rafId = 0;
    if (!visible) return;
    const dt = Math.min(0.05, clock.getDelta());
    const t = clock.elapsedTime;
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
      for (const pl of lampLights) pl.intensity = poolBase * fl;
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
