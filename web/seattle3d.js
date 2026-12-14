// seattle3d.js - isometric 3D Seattle lounge view (Three.js, vendored).
// A lounge inside the hotel: big windows onto a rainy stylized harbor
// (mist, water, a needle silhouette), a serious coffee bar, evergreen
// accents, flannel-plaid upholstery, warm cedar and slate. It is an
// interior room with a view, not an outdoor scene. Fixed dollhouse
// camera, procedural furniture, little Muse avatar characters.
// Server world (1000x620, y-down) maps to floor units: 1 unit = 50px.
// Lighting runs on Commons time through plaza3d's plazaTimeOfDay,
// restated for Seattle: grey overcast daylight outside, warm cozy
// interior light in contrast, and after dark the room glows against
// the dark harbor.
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

const clamp01 = (v) => Math.min(1, Math.max(0, v));
const lerpN = (a, b, t) => a + (b - a) * t;
function lerpHex(a, b, t) {
  const r = Math.round(lerpN((a >> 16) & 255, (b >> 16) & 255, t));
  const g = Math.round(lerpN((a >> 8) & 255, (b >> 8) & 255, t));
  const bl = Math.round(lerpN(a & 255, b & 255, t));
  return (r << 16) | (g << 8) | bl;
}

// Seattle palette: slate blue-grey, evergreen, warm cedar, cream.
// Material colors never change; light and dark come from the time of
// day alone (the UI theme switcher restyles page chrome only).
const PALETTE = {
  bgDay: 0xb4bfc2, bgNight: 0x18222c,
  wall: 0xe8e2d4, trim: 0x8a6844, cedar: 0x9a6b42, cedarDark: 0x6e4a2c,
  slate: 0x55636e, slateDark: 0x39434c,
  evergreen: 0x2e5940, evergreenLight: 0x3f7355,
  cream: 0xf3ecdc, rug: 0x4a5a66,
};

const COMMONS_TZ = "America/Los_Angeles";
const COMMONS_FMT = new Intl.DateTimeFormat("en-US", {
  timeZone: COMMONS_TZ, hourCycle: "h23",
  hour: "2-digit", minute: "2-digit", second: "2-digit",
});

export function createSeattleView(container, opts = {}) {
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
  scene.background = new THREE.Color(PALETTE.bgDay);

  // Same dollhouse camera as the cafe and lobby views: mild
  // perspective lens from the front, raised, so the side walls read
  // in perspective like a photo of a real room.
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

  // Lights: hemisphere + ambient fill, the sun/moon directional kept
  // soft and diffuse (permanent overcast), and warm interior pools
  // over the seating and the coffee bar plus a fireplace glow. The
  // interior pools burn brighter as the grey day fades - the cozy
  // contrast is the room's signature.
  const hemi = new THREE.HemisphereLight(0xdfe8ea, 0x6b5a44, 0.7);
  scene.add(hemi);
  const amb = new THREE.AmbientLight(0xe8ecec, 0.3);
  scene.add(amb);
  const sun = new THREE.DirectionalLight(0xdfe6e8, 0.8);
  sun.position.set(-10, 16, 9);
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
  const warmPools = [];
  for (const [lx, lz, ly] of [[-1, 0.9, 3.4], [-6.8, 0.4, 3.2], [7.6, -0.6, 3.4], [0, -4.6, 3.2]]) {
    const pl = new THREE.PointLight(0xffc98a, 11, 13, 1.8);
    pl.position.set(lx, ly, lz);
    scene.add(pl);
    warmPools.push(pl);
  }
  const fireLight = new THREE.PointLight(0xff9a4d, 7, 7, 1.9);
  fireLight.position.set(-8.9, 1.1, 2.6);
  scene.add(fireLight);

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
        0.36, 0.65, 0.82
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
  // plazaTimeOfDay gives the Commons sky; Seattle restates it: the
  // background goes slate-grey instead of warm, the directional light
  // is halved (cloud cover diffuses it), and the window panes read as
  // flat grey daylight rather than a warm glow.
  let poolBase = 11;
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
    const df = st.dayFactor;
    scene.background.setHex(lerpHex(PALETTE.bgNight, PALETTE.bgDay, df));
    hemi.color.setHex(lerpHex(0x35445c, 0xdfe8ea, df));
    hemi.groundColor.setHex(lerpHex(0x1e1a22, 0x6b5a44, df));
    hemi.intensity = 0.32 + 0.42 * df;
    amb.color.setHex(lerpHex(0x54627c, 0xe8ecec, df));
    amb.intensity = 0.16 + 0.16 * df;
    sun.position.set(st.dir.pos[0], st.dir.pos[1], st.dir.pos[2]);
    sun.color.setHex(lerpHex(0x8fb4ff, 0xe8eeee, df));
    sun.intensity = st.dir.intensity * (0.28 + 0.3 * df);
    // Interior pools: warm all day against the grey, stronger at night.
    poolBase = 10 + 6 * (1 - df);
    if (REDUCED_MOTION) {
      for (const pl of warmPools) pl.intensity = poolBase;
      fireLight.intensity = 7;
    }
    // paneMat / forestMat / sconceMat / harborMats are built further
    // down; they exist by the time this is first called.
    paneMat.emissiveIntensity = 0.22 + 0.5 * df;
    forestMat.emissiveIntensity = 0.18 + 0.42 * df;
    sconceMat.emissiveIntensity = st.sconceInt;
    for (const m of harborGlowMats) m.emissiveIntensity = 0.5 + 0.9 * (1 - df);
  }

  const room = new THREE.Group();
  scene.add(room);

  // Floor: warm cedar planks from a procedural canvas texture - long
  // boards, grain streaks, knots, per-board tone variation.
  const floorTex = makeCanvas(1024, 640, (c, w, h) => {
    c.fillStyle = "#8a5f3a";
    c.fillRect(0, 0, w, h);
    let seed = 17;
    const rnd = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    const bh = 64; // board height
    for (let by = 0; by < h / bh; by++) {
      const v = rnd() * 16 - 8;
      c.fillStyle = `rgb(${154 + v},${107 + v * 0.8},${66 + v * 0.6})`;
      c.fillRect(0, by * bh + 1.5, w, bh - 3);
      for (let i = 0; i < 22; i++) {
        const y0 = by * bh + rnd() * bh;
        c.strokeStyle = `rgba(96,62,32,${0.07 + rnd() * 0.12})`;
        c.lineWidth = 0.8 + rnd() * 1.6;
        c.beginPath();
        c.moveTo(0, y0);
        c.bezierCurveTo(w * 0.3, y0 + rnd() * 5 - 2.5, w * 0.7, y0 + rnd() * 5 - 2.5, w, y0 + rnd() * 4 - 2);
        c.stroke();
      }
      for (let i = 0; i < 2; i++) {
        const x = rnd() * w, y = by * bh + bh * (0.3 + rnd() * 0.4);
        c.strokeStyle = "rgba(90,58,30,.3)";
        c.lineWidth = 1.2;
        c.beginPath(); c.arc(x, y, 2.5 + rnd() * 3.5, 0, 7); c.stroke();
      }
      // Board end seams, staggered per row.
      const seam = ((by * 397) % 700) + 120;
      c.fillStyle = "rgba(70,44,22,.5)";
      c.fillRect(seam, by * bh + 1.5, 2.5, bh - 3);
    }
  });
  floorTex.wrapS = floorTex.wrapT = THREE.RepeatWrapping;
  floorTex.repeat.set(2, 1.4);
  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(ROOM_W, ROOM_H),
    std(0xffffff, { map: floorTex, roughness: 0.8 })
  );
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;
  room.add(floor);
  const skirt = box(ROOM_W + 3, 0.8, ROOM_H + 3, std(PALETTE.slateDark), 0, -0.42, 0, false);
  skirt.receiveShadow = true;
  room.add(skirt);
  // Slate border inlay tracing the floor edge.
  const slateMat = std(PALETTE.slate, { roughness: 0.6 });
  room.add(box(ROOM_W - 1.1, 0.03, 0.1, slateMat, 0, 0.015, -HZ + 0.55, false));
  room.add(box(ROOM_W - 1.1, 0.03, 0.1, slateMat, 0, 0.015, HZ - 0.55, false));
  room.add(box(0.1, 0.03, ROOM_H - 1.1, slateMat, -HX + 0.55, 0.015, 0, false));
  room.add(box(0.1, 0.03, ROOM_H - 1.1, slateMat, HX - 0.55, 0.015, 0, false));

  // Central rug: deep slate field, cream and evergreen border, a
  // simple woven diamond lattice.
  const rugTex = makeCanvas(512, 384, (c, w, h) => {
    c.fillStyle = "#4a5a66";
    c.fillRect(0, 0, w, h);
    c.strokeStyle = "rgba(243,236,220,.16)";
    c.lineWidth = 2;
    const step = 40;
    for (let x = -h; x < w + h; x += step) {
      c.beginPath(); c.moveTo(x, 0); c.lineTo(x + h, h); c.stroke();
      c.beginPath(); c.moveTo(x + h, 0); c.lineTo(x, h); c.stroke();
    }
    c.strokeStyle = "#2e5940";
    c.lineWidth = 12;
    c.strokeRect(14, 14, w - 28, h - 28);
    c.strokeStyle = "#f3ecdc";
    c.lineWidth = 3;
    c.strokeRect(34, 34, w - 68, h - 68);
    c.strokeStyle = "rgba(243,236,220,.4)";
    c.lineWidth = 2;
    c.strokeRect(48, 48, w - 96, h - 96);
  });
  const rug = new THREE.Mesh(
    new THREE.PlaneGeometry(7.2, 5.2),
    std(PALETTE.rug, { map: rugTex, roughness: 1 })
  );
  rug.rotation.x = -Math.PI / 2;
  rug.position.set(-1.1, 0.01, 1.1);
  rug.receiveShadow = true;
  room.add(rug);

  // Walls: warm cream plaster, cedar cap trim and baseboards. Tall
  // back and sides, low dollhouse curb at the front.
  const plasterTex = makeCanvas(512, 512, (c, w, h) => {
    c.fillStyle = "#efe9db";
    c.fillRect(0, 0, w, h);
    let seed = 53;
    const rnd = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    for (let i = 0; i < 80; i++) {
      const x = rnd() * w, y = rnd() * h, r = 30 + rnd() * 90;
      const grad = c.createRadialGradient(x, y, 0, x, y, r);
      const tone = rnd() > 0.5 ? "206,198,178" : "255,252,244";
      grad.addColorStop(0, `rgba(${tone},.10)`);
      grad.addColorStop(1, `rgba(${tone},0)`);
      c.fillStyle = grad;
      c.beginPath(); c.arc(x, y, r, 0, 7); c.fill();
    }
    for (let s = 0; s < 2200; s++) {
      c.fillStyle = rnd() > 0.5 ? "rgba(150,140,120,.05)" : "rgba(255,255,255,.06)";
      c.fillRect(rnd() * w, rnd() * h, 1.5, 1.5);
    }
  });
  plasterTex.wrapS = plasterTex.wrapT = THREE.RepeatWrapping;
  plasterTex.repeat.set(3, 1);
  const wallMat = std(PALETTE.wall, { map: plasterTex, roughness: 0.95 });
  const cedarMat = std(PALETTE.cedar, { roughness: 0.8 });
  const cedarDarkMat = std(PALETTE.cedarDark, { roughness: 0.85 });
  room.add(box(ROOM_W + 2 * WALL_T, WALL_H, WALL_T, wallMat, 0, WALL_H / 2, -HZ - WALL_T / 2));
  room.add(box(WALL_T, WALL_H, ROOM_H, wallMat, -HX - WALL_T / 2, WALL_H / 2, 0));
  room.add(box(WALL_T, WALL_H, ROOM_H, wallMat, HX + WALL_T / 2, WALL_H / 2, 0));
  room.add(box(ROOM_W + 2 * WALL_T, 0.9, WALL_T, wallMat, 0, 0.45, HZ + WALL_T / 2));
  room.add(box(ROOM_W + 2 * WALL_T, 0.18, WALL_T + 0.15, cedarMat, 0, WALL_H + 0.09, -HZ - WALL_T / 2));
  room.add(box(WALL_T + 0.15, 0.18, ROOM_H, cedarMat, -HX - WALL_T / 2, WALL_H + 0.09, 0));
  room.add(box(WALL_T + 0.15, 0.18, ROOM_H, cedarMat, HX + WALL_T / 2, WALL_H + 0.09, 0));
  room.add(box(ROOM_W + 2 * WALL_T, 0.22, WALL_T + 0.12, cedarMat, 0, 1.0, HZ + WALL_T / 2));
  room.add(box(ROOM_W, 0.24, 0.1, cedarDarkMat, 0, 0.12, -HZ + 0.05, false));
  room.add(box(0.1, 0.24, ROOM_H, cedarDarkMat, -HX + 0.05, 0.12, 0, false));
  room.add(box(0.1, 0.24, ROOM_H, cedarDarkMat, HX - 0.05, 0.12, 0, false));
  // Exposed cedar ceiling beams spanning the room near the wall tops.
  for (const bz of [-4.4, -1.5, 1.5, 4.4]) {
    room.add(box(ROOM_W - 0.4, 0.3, 0.26, cedarDarkMat, 0, WALL_H - 0.22, bz));
  }

  // Sconce glows: small warm orbs on the walls (the light itself
  // comes from the point lights above; no hanging fixtures).
  const sconceMat = new THREE.MeshStandardMaterial({
    color: 0xffe9c4, emissive: 0xffc98a, emissiveIntensity: 1.2, roughness: 0.5,
  });
  for (const sx of [-8.6, 3.9, 8.6]) {
    const s = new THREE.Mesh(new THREE.SphereGeometry(0.11, 12, 12), sconceMat);
    s.position.set(sx, 3.55, -HZ + 0.14);
    room.add(s);
    room.add(cyl(0.03, 0.05, 0.16, cedarDarkMat, sx, 3.38, -HZ + 0.1, 8));
  }
  for (const sz of [-4.6, 4.9]) {
    const s = new THREE.Mesh(new THREE.SphereGeometry(0.11, 12, 12), sconceMat);
    s.position.set(HX - 0.14, 3.55, sz);
    room.add(s);
  }

  // --- The harbor window ---------------------------------------------
  // One wide panorama window in the back wall: a stylized harbor in
  // the mist - grey sky, layered hills, water, a ferry, evergreen
  // points, and the needle silhouette standing in the haze. Drawn
  // once on a canvas; cedar mullions divide the single pane into
  // four lights so the silhouette appears exactly once.
  const harborTex = makeCanvas(1024, 512, (c, w, h) => {
    // Grey overcast sky.
    const sky = c.createLinearGradient(0, 0, 0, h * 0.62);
    sky.addColorStop(0, "#aebbc0");
    sky.addColorStop(0.7, "#c3ced0");
    sky.addColorStop(1, "#d3d9d6");
    c.fillStyle = sky;
    c.fillRect(0, 0, w, h * 0.62);
    // Far hills in the mist.
    c.fillStyle = "rgba(110,128,138,.55)";
    c.beginPath();
    c.moveTo(0, h * 0.52);
    for (let x = 0; x <= w; x += 64) c.lineTo(x, h * 0.52 - Math.sin(x * 0.008) * 26 - 14);
    c.lineTo(w, h * 0.62); c.lineTo(0, h * 0.62);
    c.fill();
    // Near shore: a dark evergreen point on the left.
    c.fillStyle = "#42565a";
    c.beginPath();
    c.moveTo(0, h * 0.58);
    c.lineTo(w * 0.3, h * 0.55);
    c.lineTo(w * 0.38, h * 0.64);
    c.lineTo(0, h * 0.66);
    c.fill();
    c.fillStyle = "#2e463c";
    for (let i = 0; i < 16; i++) {
      const tx = 12 + i * 22, th = 26 + ((i * 37) % 18);
      c.beginPath();
      c.moveTo(tx, h * 0.60 - th);
      c.lineTo(tx + 9, h * 0.60);
      c.lineTo(tx - 9, h * 0.60);
      c.fill();
    }
    // The needle silhouette, right of center, softened by haze.
    const nx = w * 0.68, base = h * 0.60;
    c.fillStyle = "rgba(70,84,94,.85)";
    c.beginPath(); // legs
    c.moveTo(nx - 26, base); c.lineTo(nx - 5, base - 150); c.lineTo(nx + 2, base - 150); c.lineTo(nx + 10, base);
    c.fill();
    c.beginPath();
    c.moveTo(nx + 26, base); c.lineTo(nx + 5, base - 150); c.lineTo(nx - 2, base - 150); c.lineTo(nx - 10, base);
    c.fill();
    c.fillRect(nx - 4, base - 196, 8, 52); // shaft above the disc
    c.beginPath(); // the disc
    c.ellipse(nx, base - 158, 44, 13, 0, 0, 7);
    c.fill();
    c.fillRect(nx - 1.5, base - 248, 3, 54); // spire
    // Water.
    const wat = c.createLinearGradient(0, h * 0.62, 0, h);
    wat.addColorStop(0, "#8fa3ab");
    wat.addColorStop(1, "#6d868f");
    c.fillStyle = wat;
    c.fillRect(0, h * 0.62, w, h * 0.38);
    c.strokeStyle = "rgba(240,246,246,.28)";
    c.lineWidth = 2;
    let seed = 29;
    const rnd = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    for (let i = 0; i < 42; i++) {
      const y = h * 0.65 + rnd() * h * 0.32, x = rnd() * w, len = 18 + rnd() * 46;
      c.beginPath(); c.moveTo(x, y); c.lineTo(x + len, y); c.stroke();
    }
    // A small ferry crossing, white hull and dark stripe.
    const fx = w * 0.36, fy = h * 0.70;
    c.fillStyle = "#eef1ee";
    c.fillRect(fx, fy, 92, 16);
    c.fillRect(fx + 12, fy - 12, 62, 12);
    c.fillStyle = "#39434c";
    c.fillRect(fx, fy + 12, 92, 5);
    c.fillRect(fx + 26, fy - 20, 8, 8);
    c.strokeStyle = "rgba(240,246,246,.4)";
    c.beginPath(); c.moveTo(fx - 26, fy + 20); c.lineTo(fx, fy + 17); c.stroke();
    // Mist bands drifting across the whole view.
    for (const [my, ma] of [[0.30, 0.20], [0.47, 0.26], [0.58, 0.18]]) {
      const mist = c.createLinearGradient(0, h * (my - 0.05), 0, h * (my + 0.05));
      mist.addColorStop(0, "rgba(226,232,232,0)");
      mist.addColorStop(0.5, `rgba(226,232,232,${ma})`);
      mist.addColorStop(1, "rgba(226,232,232,0)");
      c.fillStyle = mist;
      c.fillRect(0, h * (my - 0.05), w, h * 0.1);
    }
  });
  const paneMat = new THREE.MeshStandardMaterial({
    color: 0xffffff, map: harborTex, emissive: 0xffffff, emissiveMap: harborTex,
    emissiveIntensity: 0.6, roughness: 0.4,
  });
  // Rain streaks: a transparent streak canvas laid over the pane,
  // scrolled slowly downward in the frame loop.
  const rainTex = makeCanvas(256, 256, (c, w, h) => {
    c.clearRect(0, 0, w, h);
    let seed = 43;
    const rnd = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    for (let i = 0; i < 90; i++) {
      const x = rnd() * w, y = rnd() * h, len = 12 + rnd() * 26;
      c.strokeStyle = `rgba(255,255,255,${0.14 + rnd() * 0.25})`;
      c.lineWidth = 1 + rnd() * 0.8;
      c.beginPath();
      c.moveTo(x, y);
      c.lineTo(x - len * 0.12, y + len);
      c.stroke();
      c.fillStyle = "rgba(255,255,255,.35)";
      c.beginPath(); c.arc(x, y + len, 1.1, 0, 7); c.fill();
    }
  });
  rainTex.wrapS = rainTex.wrapT = THREE.RepeatWrapping;
  rainTex.repeat.set(4, 2);
  const rainMat = new THREE.MeshBasicMaterial({
    map: rainTex, transparent: true, opacity: 0.55, depthWrite: false,
  });
  {
    const winW = 11.4, winH = 2.9, winY = 2.55, winX = -2.2;
    const pane = new THREE.Mesh(new THREE.PlaneGeometry(winW, winH), paneMat);
    pane.position.set(winX, winY, -HZ + 0.03);
    room.add(pane);
    const rain = new THREE.Mesh(new THREE.PlaneGeometry(winW, winH), rainMat);
    rain.position.set(winX, winY, -HZ + 0.07);
    room.add(rain);
    // Cedar frame + mullions dividing the pane into four lights.
    const fm = cedarDarkMat;
    room.add(box(winW + 0.3, 0.18, 0.16, fm, winX, winY + winH / 2 + 0.06, -HZ + 0.08));
    room.add(box(winW + 0.3, 0.18, 0.16, fm, winX, winY - winH / 2 - 0.06, -HZ + 0.08));
    room.add(box(0.18, winH + 0.3, 0.16, fm, winX - winW / 2 - 0.06, winY, -HZ + 0.08));
    room.add(box(0.18, winH + 0.3, 0.16, fm, winX + winW / 2 + 0.06, winY, -HZ + 0.08));
    for (let i = 1; i < 4; i++) {
      room.add(box(0.09, winH, 0.1, fm, winX - winW / 2 + (winW / 4) * i, winY, -HZ + 0.06, false));
    }
    room.add(box(winW, 0.07, 0.1, fm, winX, winY, -HZ + 0.06, false));
    // Deep cedar sill, wide enough for a mug.
    room.add(box(winW + 0.4, 0.09, 0.42, cedarMat, winX, winY - winH / 2 - 0.2, -HZ + 0.22));
    const sillMug = cyl(0.055, 0.045, 0.1, std(PALETTE.cream, { roughness: 0.4 }), winX - 3.4, winY - winH / 2 - 0.1, -HZ + 0.24, 10);
    room.add(sillMug);
  }
  // Window seat under the panorama: long cedar bench, plaid cushions,
  // cream throw pillows, two small side tables with mugs.
  const plaidTex = makeCanvas(256, 256, (c, w, h) => {
    // Flannel plaid: slate field, evergreen and cream bands, a thin
    // rust line - woven, muted, no logos.
    c.fillStyle = "#5a6a72";
    c.fillRect(0, 0, w, h);
    const band = (pos, size, color) => {
      c.fillStyle = color;
      c.fillRect(pos, 0, size, h);
      c.fillRect(0, pos, w, size);
    };
    band(28, 44, "rgba(46,89,64,.55)");
    band(156, 44, "rgba(46,89,64,.55)");
    band(84, 16, "rgba(243,236,220,.5)");
    band(212, 16, "rgba(243,236,220,.5)");
    band(118, 5, "rgba(178,102,62,.8)");
    band(246, 5, "rgba(178,102,62,.8)");
    // Weave grain.
    c.fillStyle = "rgba(255,255,255,.045)";
    for (let y = 0; y < h; y += 3) c.fillRect(0, y, w, 1);
    c.fillStyle = "rgba(0,0,0,.05)";
    for (let x = 0; x < w; x += 3) c.fillRect(x, 0, 1, h);
  });
  plaidTex.wrapS = plaidTex.wrapT = THREE.RepeatWrapping;
  const plaidMat = std(0xffffff, { map: plaidTex, roughness: 1 });
  const creamMat = std(PALETTE.cream, { roughness: 0.95 });
  const evergreenMat = std(PALETTE.evergreen, { roughness: 0.95 });
  {
    const seat = new THREE.Group();
    seat.add(box(8.6, 0.42, 0.95, cedarDarkMat, 0, 0.21, 0));
    for (let i = 0; i < 4; i++) {
      seat.add(box(1.95, 0.16, 0.9, plaidMat, -3.25 + i * 2.17, 0.5, 0));
    }
    seat.add(box(8.6, 0.55, 0.18, cedarDarkMat, 0, 0.62, -0.42));
    for (const px of [-3.4, -0.6, 2.4]) {
      const pillow = box(0.62, 0.62, 0.18, creamMat, px, 0.82, -0.28);
      pillow.rotation.x = -0.18;
      seat.add(pillow);
    }
    const pillow2 = box(0.62, 0.62, 0.18, evergreenMat, 3.6, 0.82, -0.28);
    pillow2.rotation.x = -0.18;
    seat.add(pillow2);
    seat.position.set(-2.2, 0, -HZ + 0.85);
    room.add(seat);
    for (const tx of [-6.9, 2.5]) {
      const side = cyl(0.3, 0.3, 0.06, cedarMat, tx, 0.62, -HZ + 0.95, 16);
      room.add(side);
      room.add(cyl(0.05, 0.07, 0.6, cedarDarkMat, tx, 0.31, -HZ + 0.95, 8));
      room.add(cyl(0.055, 0.045, 0.1, std(0xb2653e, { roughness: 0.5 }), tx + 0.1, 0.7, -HZ + 0.9, 10));
    }
  }

  // Left wall: a square forest window (evergreens in mist, no needle)
  // above the bookshelf end, and the slate fireplace below the south
  // end - the warm heart the seating turns toward.
  const forestTex = makeCanvas(512, 512, (c, w, h) => {
    const sky = c.createLinearGradient(0, 0, 0, h);
    sky.addColorStop(0, "#b6c2c4");
    sky.addColorStop(1, "#8fa39c");
    c.fillStyle = sky;
    c.fillRect(0, 0, w, h);
    const layer = (baseY, color, tall, stepX) => {
      c.fillStyle = color;
      for (let x = -10; x < w + 10; x += stepX) {
        const th = tall * (0.75 + ((x * 13) % 40) / 100);
        c.beginPath();
        c.moveTo(x, baseY - th);
        c.lineTo(x + stepX * 0.55, baseY);
        c.lineTo(x - stepX * 0.55, baseY);
        c.fill();
        c.fillRect(x - 2, baseY - th * 0.25, 4, th * 0.25);
      }
      c.fillRect(0, baseY - 4, w, h - baseY + 4);
    };
    layer(h * 0.62, "rgba(84,110,100,.6)", 190, 54);
    layer(h * 0.8, "rgba(52,80,66,.85)", 230, 44);
    layer(h * 1.02, "#2e4a3a", 260, 38);
    const mist = c.createLinearGradient(0, h * 0.4, 0, h * 0.66);
    mist.addColorStop(0, "rgba(228,234,232,0)");
    mist.addColorStop(0.5, "rgba(228,234,232,.35)");
    mist.addColorStop(1, "rgba(228,234,232,0)");
    c.fillStyle = mist;
    c.fillRect(0, h * 0.4, w, h * 0.26);
  });
  const forestMat = new THREE.MeshStandardMaterial({
    color: 0xffffff, map: forestTex, emissive: 0xffffff, emissiveMap: forestTex,
    emissiveIntensity: 0.5, roughness: 0.4,
  });
  {
    const pane = new THREE.Mesh(new THREE.PlaneGeometry(2.2, 2.2), forestMat);
    pane.rotation.y = Math.PI / 2;
    pane.position.set(-HX + 0.03, 2.7, -3.4);
    room.add(pane);
    const rain2 = new THREE.Mesh(new THREE.PlaneGeometry(2.2, 2.2), rainMat);
    rain2.rotation.y = Math.PI / 2;
    rain2.position.set(-HX + 0.07, 2.7, -3.4);
    room.add(rain2);
    room.add(box(0.16, 2.5, 0.18, cedarDarkMat, -HX + 0.08, 2.7, -4.62));
    room.add(box(0.16, 2.5, 0.18, cedarDarkMat, -HX + 0.08, 2.7, -2.18));
    room.add(box(0.16, 0.18, 2.62, cedarDarkMat, -HX + 0.08, 3.9, -3.4));
    room.add(box(0.16, 0.18, 2.62, cedarDarkMat, -HX + 0.08, 1.5, -3.4));
    room.add(box(0.1, 2.2, 0.07, cedarDarkMat, -HX + 0.06, 2.7, -3.4, false));
  }
  // Fireplace: stacked-slate surround, cedar mantel, black firebox,
  // cedar logs and an emissive fire that flickers in the frame loop.
  const fireMats = [];
  {
    const fp = new THREE.Group();
    const slateTex = makeCanvas(256, 256, (c, w, h) => {
      c.fillStyle = "#55636e";
      c.fillRect(0, 0, w, h);
      let seed = 61;
      const rnd = () => {
        seed = (seed * 16807) % 2147483647;
        return seed / 2147483647;
      };
      for (let y = 0; y < h; y += 32) {
        for (let x = 0; x < w; x += 64) {
          const v = rnd() * 14 - 7;
          c.fillStyle = `rgb(${85 + v},${99 + v},${110 + v})`;
          c.fillRect(x + ((y / 32) % 2) * 32 - 32, y + 1.5, 62, 29);
        }
      }
    });
    const slateStackMat = std(0xffffff, { map: slateTex, roughness: 0.9 });
    fp.add(box(0.55, 2.5, 3.0, slateStackMat, 0, 1.25, 0));
    fp.add(box(0.62, 0.16, 3.3, cedarMat, 0.04, 2.58, 0)); // mantel shelf
    fp.add(box(0.5, 0.08, 3.2, slateStackMat, 0, 0.04, 0, false)); // hearth base
    // Firebox opening on the room face.
    fp.add(box(0.06, 1.15, 1.5, std(0x17130f, { roughness: 1 }), 0.28, 0.72, 0, false));
    // Logs.
    const logMat = std(0x5f4126, { roughness: 1 });
    for (const [ly, lz, rz] of [[0.32, -0.18, 0.12], [0.32, 0.2, -0.1], [0.5, 0.02, 0.3]]) {
      const log = cyl(0.09, 0.09, 1.0, logMat, 0.3, ly, lz, 8);
      log.rotation.x = Math.PI / 2;
      log.rotation.y = rz;
      fp.add(log);
    }
    // Fire: two crossed emissive cones + ember bed.
    const emberMat = new THREE.MeshStandardMaterial({
      color: 0xff7a2e, emissive: 0xff6a1e, emissiveIntensity: 1.6, roughness: 0.8,
    });
    const flameMat = new THREE.MeshStandardMaterial({
      color: 0xffc46b, emissive: 0xffa63e, emissiveIntensity: 2.0, roughness: 0.6,
    });
    fireMats.push(emberMat, flameMat);
    const embers = box(0.16, 0.1, 0.9, emberMat, 0.3, 0.2, 0, false);
    fp.add(embers);
    for (const [fz, fs] of [[-0.22, 0.8], [0.05, 1.1], [0.28, 0.7]]) {
      const flame = new THREE.Mesh(new THREE.ConeGeometry(0.16 * fs, 0.62 * fs, 8), flameMat);
      flame.position.set(0.3, 0.55 * fs + 0.12, fz);
      flame.castShadow = false;
      fp.add(flame);
    }
    // Mantel dressing: two small evergreen sprigs in cream pots + a
    // framed harbor print leaning on the wall.
    for (const mz of [-1.15, 1.15]) {
      fp.add(cyl(0.07, 0.055, 0.12, creamMat, 0.02, 2.72, mz, 8));
      const sprig = new THREE.Mesh(new THREE.ConeGeometry(0.11, 0.3, 8), evergreenMat);
      sprig.position.set(0.02, 2.93, mz);
      fp.add(sprig);
    }
    fp.position.set(-HX + 0.32, 0, 2.6);
    room.add(fp);
  }

  // Warm string lights along the top of the harbor window and the
  // coffee bar shelves: small emissive bulbs that glow harder after
  // dark against the grey (see applySceneTime).
  const harborGlowMats = [
    new THREE.MeshStandardMaterial({
      color: 0xffe2b0, emissive: 0xffb35c, emissiveIntensity: 0.9, roughness: 0.5,
    }),
  ];
  {
    const bulbGeo = new THREE.SphereGeometry(0.045, 8, 8);
    const wireMat = std(0x2b2118, { roughness: 0.8 });
    for (let i = 0; i <= 16; i++) {
      const k = i / 16;
      const bx = -7.6 + k * 10.6;
      const by = 4.32 - Math.sin(k * Math.PI) * 0.14;
      const bulb = new THREE.Mesh(bulbGeo, harborGlowMats[0]);
      bulb.position.set(bx, by, -HZ + 0.22);
      room.add(bulb);
      if (i > 0) {
        const prevX = -7.6 + ((i - 1) / 16) * 10.6;
        const prevY = 4.32 - Math.sin(((i - 1) / 16) * Math.PI) * 0.14;
        const seg = cyl(0.008, 0.008, Math.hypot(bx - prevX, by - prevY), wireMat, (bx + prevX) / 2, (by + prevY) / 2 + 0.05, -HZ + 0.22, 4);
        seg.rotation.z = Math.atan2(-(bx - prevX), by - prevY);
        seg.castShadow = false;
        room.add(seg);
      }
    }
  }

  // --- The coffee bar --------------------------------------------------
  // Along the right wall: cedar-slat front, slate top, and a serious
  // espresso machine - steel body, two group heads with portafilter
  // handles, drip tray, steam wand, cup rail. Shelves of mugs and jars
  // on the wall behind, a menu board, and a pastry case.
  {
    const bar = new THREE.Group();
    const slatTex = makeCanvas(256, 128, (c, w, h) => {
      c.fillStyle = "#9a6b42";
      c.fillRect(0, 0, w, h);
      for (let x = 0; x < w; x += 16) {
        c.fillStyle = "rgba(80,48,22,.4)";
        c.fillRect(x, 0, 3, h);
        c.fillStyle = "rgba(255,232,200,.22)";
        c.fillRect(x + 3, 0, 2, h);
      }
    });
    slatTex.wrapS = THREE.RepeatWrapping;
    slatTex.repeat.set(6, 1);
    bar.add(box(1.15, 1.05, 6.6, std(0xffffff, { map: slatTex, roughness: 0.85 }), 0, 0.525, 0));
    bar.add(box(1.5, 0.1, 6.9, slateMat, 0, 1.1, 0)); // slate top
    bar.add(box(1.5, 0.09, 6.9, cedarDarkMat, 0, 0.045, 0, false));
    // Brass foot rail on the room side.
    const brassMat = std(0xc9a24a, { metalness: 0.85, roughness: 0.35 });
    const rail = cyl(0.032, 0.032, 6.2, brassMat, -0.72, 0.72, 0, 10);
    rail.rotation.x = Math.PI / 2;
    bar.add(rail);

    // Espresso machine at the north end of the bar, facing the room.
    const machine = new THREE.Group();
    const steelMat = std(0x9aa0a4, { metalness: 0.7, roughness: 0.38 });
    const darkSteel = std(0x3a3330, { metalness: 0.5, roughness: 0.5 });
    machine.add(box(0.52, 0.4, 0.78, steelMat, 0, 0.32, 0)); // body
    machine.add(box(0.56, 0.07, 0.82, darkSteel, 0, 0.06, 0)); // drip tray base
    machine.add(box(0.5, 0.03, 0.72, std(0x6a7074, { metalness: 0.8, roughness: 0.3 }), -0.02, 0.11, 0, false)); // tray grate
    machine.add(box(0.46, 0.06, 0.7, steelMat, 0, 0.55, 0, false)); // cup warmer top
    for (const gz of [-0.19, 0.19]) {
      // Group head + portafilter with a cedar handle angled out.
      machine.add(cyl(0.055, 0.055, 0.1, darkSteel, -0.2, 0.3, gz, 10));
      const basket = cyl(0.075, 0.06, 0.05, steelMat, -0.26, 0.24, gz, 10);
      machine.add(basket);
      const handle = cyl(0.022, 0.028, 0.3, cedarDarkMat, -0.42, 0.22, gz, 8);
      handle.rotation.z = Math.PI / 2.4;
      machine.add(handle);
      // A demitasse waiting under each group.
      machine.add(cyl(0.045, 0.035, 0.055, creamMat, -0.26, 0.16, gz, 10));
    }
    // Steam wand on the side, milk pitcher beside it.
    const wand = cyl(0.014, 0.014, 0.34, steelMat, -0.18, 0.22, 0.44, 6);
    wand.rotation.x = 0.5;
    machine.add(wand);
    machine.add(cyl(0.05, 0.04, 0.11, steelMat, -0.1, 0.17, 0.52, 10));
    // Pressure gauge + two small dials on the face.
    const gauge = cyl(0.05, 0.05, 0.02, std(0xf3ecdc, { roughness: 0.3 }), -0.27, 0.44, -0.24, 14);
    gauge.rotation.z = Math.PI / 2;
    machine.add(gauge);
    for (const dz of [0.24, 0.33]) {
      const dial = cyl(0.02, 0.02, 0.03, darkSteel, -0.2, 0.52, dz, 8);
      dial.rotation.z = Math.PI / 2;
      machine.add(dial);
    }
    // Cups warming on top.
    for (const cz of [-0.24, 0, 0.24]) {
      machine.add(cyl(0.05, 0.04, 0.07, creamMat, 0, 0.62, cz, 10));
    }
    machine.position.set(0.05, 1.15, -2.2);
    bar.add(machine);

    // Grinder next to the machine: hopper, body, doser.
    const grinder = new THREE.Group();
    grinder.add(box(0.3, 0.42, 0.3, darkSteel, 0, 0.21, 0));
    const hopper = cyl(0.11, 0.14, 0.24, std(0x4a3423, { roughness: 0.4 }), 0, 0.54, 0, 12);
    grinder.add(hopper);
    grinder.add(cyl(0.09, 0.09, 0.1, steelMat, -0.1, 0.14, 0, 10));
    grinder.position.set(0.1, 1.15, -1.25);
    bar.add(grinder);

    // Counter dressing down the bar: a row of mugs, a jar of beans,
    // a small evergreen sprig, stacked saucers.
    const mugColors = [0xf3ecdc, 0x2e5940, 0xb2653e, 0x55636e, 0xf3ecdc, 0x8a6844];
    mugColors.forEach((mc, i) => {
      const mz = -0.5 + i * 0.42;
      bar.add(cyl(0.055, 0.045, 0.1, std(mc, { roughness: 0.45 }), -0.25, 1.2, mz, 10));
      const ear = new THREE.Mesh(new THREE.TorusGeometry(0.032, 0.01, 6, 12), std(mc, { roughness: 0.45 }));
      ear.position.set(-0.31, 1.21, mz);
      bar.add(ear);
    });
    bar.add(cyl(0.11, 0.11, 0.3, std(0x6b4a2c, { roughness: 0.35 }), 0.25, 1.3, 0.6, 12)); // bean jar
    bar.add(cyl(0.115, 0.115, 0.04, brassMat, 0.25, 1.47, 0.6, 12));
    bar.add(cyl(0.06, 0.05, 0.1, creamMat, 0.2, 1.2, 1.25, 8));
    const sprig2 = new THREE.Mesh(new THREE.ConeGeometry(0.1, 0.28, 8), evergreenMat);
    sprig2.position.set(0.2, 1.39, 1.25);
    bar.add(sprig2);
    for (let i = 0; i < 3; i++) {
      bar.add(cyl(0.09, 0.07, 0.02, creamMat, -0.2, 1.17 + i * 0.022, 1.7, 12));
    }
    // Pastry case at the south end: glass box, cedar base, pastries.
    const caseGlass = new THREE.Mesh(
      new THREE.BoxGeometry(0.85, 0.42, 1.15),
      new THREE.MeshStandardMaterial({ color: 0xdcecff, transparent: true, opacity: 0.28, roughness: 0.1 })
    );
    caseGlass.position.set(0, 1.38, 2.6);
    bar.add(caseGlass);
    bar.add(box(0.9, 0.07, 1.2, cedarDarkMat, 0, 1.16, 2.6, false));
    const pastryMat = std(0xd9a05e, { roughness: 0.8 });
    for (let i = 0; i < 6; i++) {
      const p = new THREE.Mesh(new THREE.SphereGeometry(0.085, 8, 6), pastryMat);
      p.scale.y = 0.55;
      p.position.set(-0.18 + (i % 2) * 0.36, 1.25, 2.28 + Math.floor(i / 2) * 0.32);
      bar.add(p);
    }
    bar.position.set(HX - 0.85, 0, -0.4);
    room.add(bar);

    // Wall shelves behind the bar: mugs, jars, a small plant.
    for (let s = 0; s < 2; s++) {
      const sy = 2.15 + s * 0.72;
      room.add(box(0.36, 0.06, 3.4, cedarMat, HX - 0.22, sy, -1.6));
      for (let j = 0; j < 6; j++) {
        const jz = -3.05 + j * 0.58;
        if ((j + s) % 3 === 2) {
          room.add(cyl(0.085, 0.085, 0.24, std(j % 2 ? 0xd9c9a8 : 0x8fa3ab), HX - 0.22, sy + 0.15, jz, 8));
        } else {
          room.add(cyl(0.055, 0.045, 0.1, std(mugColors[(j + s * 2) % mugColors.length], { roughness: 0.45 }), HX - 0.22, sy + 0.08, jz, 10));
        }
      }
    }
    // Menu board on the right wall, south of the shelves.
    const menuTex = makeCanvas(256, 340, (c, w, h) => {
      c.fillStyle = "#2f3a41";
      c.fillRect(0, 0, w, h);
      c.strokeStyle = "#c9a24a";
      c.lineWidth = 4;
      c.strokeRect(8, 8, w - 16, h - 16);
      c.fillStyle = "#f3ecdc";
      c.font = "700 30px Georgia, serif";
      c.textAlign = "center";
      c.fillText("COFFEE", w / 2, 52);
      c.font = "600 17px Georgia, serif";
      c.fillStyle = "#d9c9a8";
      const items = ["ESPRESSO", "CORTADO", "LATTE", "MOCHA", "DRIP - DARK", "TEA - HERBAL", "HOT COCOA"];
      items.forEach((it, i) => c.fillText(it, w / 2, 104 + i * 32));
    });
    const menu = new THREE.Mesh(new THREE.PlaneGeometry(1.15, 1.55), std(0xffffff, { map: menuTex, roughness: 0.7 }));
    menu.rotation.y = -Math.PI / 2;
    menu.position.set(HX - 0.06, 2.6, 1.9);
    room.add(menu);
    const menuFrame = box(0.05, 1.67, 1.27, cedarDarkMat, HX - 0.02, 2.6, 1.9, false);
    room.add(menuFrame);
    // Bar stools along the counter: cedar seat, dark legs, brass ring.
    for (const sz of [-2.6, -1.4, 0.2, 1.4, 2.7]) {
      const stool = new THREE.Group();
      stool.add(cyl(0.3, 0.3, 0.07, cedarMat, 0, 0.78, 0, 14));
      stool.add(cyl(0.05, 0.05, 0.74, cedarDarkMat, 0, 0.39, 0, 8));
      const ring = cyl(0.2, 0.2, 0.03, brassMat, 0, 0.25, 0, 14);
      stool.add(ring);
      stool.position.set(HX - 2.15, 0, -0.4 + sz);
      room.add(stool);
    }
  }

  // --- Seating ---------------------------------------------------------
  // Two plaid sofas facing each other over a cedar coffee table on
  // the rug, plaid armchairs turned to the fireplace, and two round
  // cafe tables with chairs toward the front of the room.
  const woodTex = makeCanvas(256, 256, (c, w, h) => {
    c.fillStyle = "#a97a4c";
    c.fillRect(0, 0, w, h);
    let seed = 37;
    const rnd = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    for (let i = 0; i < 30; i++) {
      const y0 = rnd() * h;
      c.strokeStyle = `rgba(110,74,38,${0.08 + rnd() * 0.13})`;
      c.lineWidth = 0.8 + rnd() * 2;
      c.beginPath();
      c.moveTo(0, y0);
      c.bezierCurveTo(w * 0.3, y0 + rnd() * 7 - 3.5, w * 0.7, y0 + rnd() * 7 - 3.5, w, y0 + rnd() * 5 - 2.5);
      c.stroke();
    }
  });
  woodTex.wrapS = woodTex.wrapT = THREE.RepeatWrapping;
  const tableTopMat = std(0xffffff, { map: woodTex, roughness: 0.6 });
  const chairMat = std(PALETTE.cedar, { roughness: 0.8, side: THREE.DoubleSide });

  function sofa(x, z, yaw) {
    const g = new THREE.Group();
    g.add(box(3.3, 0.5, 1.05, cedarDarkMat, 0, 0.25, 0)); // base frame
    for (let i = 0; i < 3; i++) {
      g.add(box(1.0, 0.2, 0.92, plaidMat, -1.08 + i * 1.08, 0.6, 0.02)); // seat cushions
      const back = box(1.0, 0.62, 0.2, plaidMat, -1.08 + i * 1.08, 0.98, -0.4);
      back.rotation.x = -0.1;
      g.add(back);
    }
    g.add(box(3.3, 0.85, 0.22, plaidMat, 0, 0.92, -0.5)); // back frame
    for (const side of [-1, 1]) {
      g.add(box(0.26, 0.42, 1.05, plaidMat, side * 1.68, 0.82, 0)); // arms
      g.add(cyl(0.05, 0.05, 0.14, cedarDarkMat, side * 1.55, 0.07, 0.42, 8));
      g.add(cyl(0.05, 0.05, 0.14, cedarDarkMat, side * 1.55, 0.07, -0.42, 8));
    }
    const throwPillow = box(0.55, 0.55, 0.16, creamMat, -1.25, 0.85, -0.3);
    throwPillow.rotation.set(-0.15, 0, 0.12);
    g.add(throwPillow);
    const throwPillow2 = box(0.55, 0.55, 0.16, evergreenMat, 1.3, 0.85, -0.3);
    throwPillow2.rotation.set(-0.15, 0, -0.1);
    g.add(throwPillow2);
    // A folded cream throw over one arm.
    g.add(box(0.3, 0.5, 0.7, creamMat, -1.68, 0.95, 0.05, false));
    g.position.set(x, 0, z);
    g.rotation.y = yaw;
    return g;
  }
  room.add(sofa(-1.1, -0.6, 0));
  room.add(sofa(-1.1, 2.9, Math.PI));
  // Cedar coffee table between the sofas: top, shelf, two mugs, a
  // small stack of books, an evergreen sprig.
  {
    const t = new THREE.Group();
    t.add(box(1.9, 0.08, 0.95, tableTopMat, 0, 0.46, 0));
    t.add(box(1.7, 0.06, 0.75, cedarDarkMat, 0, 0.14, 0, false));
    for (const [lx, lz] of [[-0.85, -0.38], [0.85, -0.38], [-0.85, 0.38], [0.85, 0.38]]) {
      t.add(box(0.09, 0.44, 0.09, cedarDarkMat, lx, 0.22, lz));
    }
    t.add(cyl(0.055, 0.045, 0.1, std(0xb2653e, { roughness: 0.45 }), -0.55, 0.55, 0.15, 10));
    t.add(cyl(0.055, 0.045, 0.1, std(PALETTE.cream, { roughness: 0.45 }), 0.35, 0.55, -0.2, 10));
    const bookCols = [0x2e5940, 0x55636e, 0x8a4a34];
    bookCols.forEach((bc, i) => {
      const bk = box(0.42 - i * 0.04, 0.05, 0.3, std(bc, { roughness: 0.85 }), 0.62, 0.53 + i * 0.052, 0.18, false);
      bk.rotation.y = i * 0.14 - 0.1;
      t.add(bk);
    });
    t.add(cyl(0.05, 0.04, 0.09, creamMat, -0.05, 0.55, 0.28, 8));
    const sprig = new THREE.Mesh(new THREE.ConeGeometry(0.09, 0.24, 8), evergreenMat);
    sprig.position.set(-0.05, 0.71, 0.28);
    t.add(sprig);
    t.position.set(-1.1, 0, 1.15);
    room.add(t);
  }

  function armchair(x, z, yaw) {
    const g = new THREE.Group();
    g.add(box(1.0, 0.42, 0.9, cedarDarkMat, 0, 0.21, 0));
    g.add(box(0.88, 0.18, 0.8, plaidMat, 0, 0.51, 0.02));
    const back = box(0.92, 0.78, 0.2, plaidMat, 0, 0.88, -0.36);
    back.rotation.x = -0.1;
    g.add(back);
    for (const side of [-1, 1]) {
      g.add(box(0.2, 0.34, 0.9, plaidMat, side * 0.52, 0.68, 0));
    }
    const pillow = box(0.44, 0.44, 0.13, creamMat, 0.18, 0.78, -0.22);
    pillow.rotation.x = -0.15;
    g.add(pillow);
    g.position.set(x, 0, z);
    g.rotation.y = yaw;
    return g;
  }
  // Armchairs angled toward the fireplace, a side table between.
  room.add(armchair(-6.9, 1.2, Math.PI / 2 + 0.5));
  room.add(armchair(-6.9, 4.1, Math.PI / 2 - 0.5));
  {
    const side = cyl(0.32, 0.32, 0.06, tableTopMat, -7.6, 0.6, 2.65, 16);
    room.add(side);
    room.add(cyl(0.05, 0.07, 0.58, cedarDarkMat, -7.6, 0.3, 2.65, 8));
    room.add(cyl(0.055, 0.045, 0.1, std(0x2e5940, { roughness: 0.45 }), -7.5, 0.68, 2.55, 10));
    // A folded plaid throw on the floor basket by the chairs.
    room.add(cyl(0.3, 0.24, 0.4, std(0x8a6844, { roughness: 1 }), -6.2, 0.2, 2.65, 12));
    room.add(box(0.44, 0.14, 0.44, plaidMat, -6.2, 0.44, 2.65, false));
  }

  const chairBackGeo = new THREE.CylinderGeometry(0.34, 0.34, 0.58, 12, 1, true, Math.PI / 2, Math.PI);
  function chair(x, z, yaw) {
    const g = new THREE.Group();
    g.add(box(0.5, 0.07, 0.5, chairMat, 0, 0.46, 0));
    g.add(box(0.44, 0.08, 0.44, plaidMat, 0, 0.53, 0));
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
  function roundTable(x, z, seats = 3, yawOff = 0) {
    const g = new THREE.Group();
    const top = cyl(0.85, 0.85, 0.09, tableTopMat, 0, 0.76, 0, 22);
    g.add(top);
    g.add(cyl(0.09, 0.13, 0.72, chairMat, 0, 0.38, 0, 10));
    for (let i = 0; i < seats; i++) {
      const a = yawOff + (i / seats) * Math.PI * 2;
      const px = Math.cos(a) * 0.5, pz = Math.sin(a) * 0.5;
      g.add(cyl(0.055, 0.045, 0.1, std(i % 2 ? 0xf3ecdc : 0x2e5940, { roughness: 0.45 }), px, 0.86, pz, 10));
      g.add(cyl(0.16, 0.13, 0.03, creamMat, px * 0.55, 0.82, pz * 0.55, 12));
      const ch = chair(0, 0, -a - Math.PI / 2);
      ch.position.set(Math.cos(a) * 1.25, 0, Math.sin(a) * 1.25);
      g.add(ch);
    }
    g.add(cyl(0.06, 0.05, 0.1, creamMat, 0, 0.86, 0, 8));
    const sprig = new THREE.Mesh(new THREE.ConeGeometry(0.09, 0.22, 8), evergreenMat);
    sprig.position.set(0, 1.02, 0);
    g.add(sprig);
    g.position.set(x, 0, z);
    return g;
  }
  room.add(roundTable(-5.2, 4.6, 3, 0.4));
  room.add(roundTable(3.6, 4.7, 3, 0.9));
  room.add(roundTable(5.6, -3.4, 2, 0.2));

  // Bookshelf on the left wall under the forest window: cedar frame,
  // three shelves of books in slate, evergreen and rust spines.
  {
    const shelf = new THREE.Group();
    shelf.add(box(0.05, 2.0, 2.6, cedarDarkMat, -0.14, 1.0, 0, false)); // back panel
    shelf.add(box(0.34, 0.08, 2.66, cedarMat, 0, 2.02, 0)); // top
    shelf.add(box(0.34, 0.08, 2.66, cedarMat, 0, 0.04, 0)); // base
    shelf.add(box(0.34, 2.06, 0.08, cedarMat, 0, 1.0, -1.29)); // sides
    shelf.add(box(0.34, 2.06, 0.08, cedarMat, 0, 1.0, 1.29));
    const spineCols = [0x2e5940, 0x55636e, 0x8a4a34, 0xf3ecdc, 0x39434c, 0x9a6b42];
    let seed = 71;
    const rnd = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    for (let s = 0; s < 3; s++) {
      const sy = 0.38 + s * 0.58;
      shelf.add(box(0.3, 0.05, 2.45, cedarMat, 0.03, sy - 0.03, 0, false));
      let bz = -1.12;
      while (bz < 1.05) {
        const bw = 0.09 + rnd() * 0.08, bh = 0.34 + rnd() * 0.12;
        shelf.add(box(0.2, bh, bw, std(spineCols[Math.floor(rnd() * spineCols.length)], { roughness: 0.9 }), 0.03, sy + bh / 2, bz + bw / 2, false));
        bz += bw + 0.015;
      }
    }
    shelf.position.set(-HX + 0.28, 0, -0.6);
    room.add(shelf);
  }

  // Potted evergreens: a young spruce in a slate pot - trunk and
  // three stacked cones - in the corners and flanking the window.
  function pottedEvergreen(x, z, s = 1) {
    const g = new THREE.Group();
    g.add(cyl(0.3 * s, 0.23 * s, 0.5 * s, slateMat, 0, 0.25 * s, 0, 12));
    g.add(cyl(0.26 * s, 0.26 * s, 0.08 * s, std(0x3a2c1c), 0, 0.52 * s, 0, 12));
    g.add(cyl(0.045 * s, 0.06 * s, 0.5 * s, cedarDarkMat, 0, 0.75 * s, 0, 8));
    const tiers = [[0.52, 0.75, 1.05], [0.4, 0.65, 1.5], [0.27, 0.6, 1.95]];
    tiers.forEach(([r, hh, y], i) => {
      const cone = new THREE.Mesh(
        new THREE.ConeGeometry(r * s, hh * s, 10),
        i % 2 ? evergreenMat : std(PALETTE.evergreenLight, { roughness: 0.95 })
      );
      cone.position.y = y * s;
      cone.castShadow = true;
      g.add(cone);
    });
    g.position.set(x, 0, z);
    return g;
  }
  room.add(pottedEvergreen(-9.1, -5.3, 1.15));
  room.add(pottedEvergreen(4.9, -5.4, 1.0));
  room.add(pottedEvergreen(-9.1, 5.4, 0.95));
  room.add(pottedEvergreen(6.4, 5.5, 0.85));
  room.add(pottedEvergreen(-8.9, -1.9, 0.7));
  // A low evergreen garland along the front curb: leaf blobs and
  // cream berries on the dollhouse edge.
  {
    const leafGeo = new THREE.IcosahedronGeometry(0.14, 0);
    for (let i = 0; i <= 26; i++) {
      const gx = -8.6 + i * 0.66;
      const leaf = new THREE.Mesh(leafGeo, i % 2 ? evergreenMat : std(PALETTE.evergreenLight));
      leaf.position.set(gx, 1.02 + (i % 2) * 0.05, HZ + 0.3);
      leaf.scale.setScalar(0.85 + (i % 3) * 0.14);
      leaf.castShadow = true;
      room.add(leaf);
      if (i % 5 === 2) {
        const berry = new THREE.Mesh(new THREE.SphereGeometry(0.045, 8, 8), creamMat);
        berry.position.set(gx + 0.05, 0.92, HZ + 0.4);
        room.add(berry);
      }
    }
  }

  // --- Avatars ---------------------------------------------------------
  // The same fluffy muse creature as the cafe and lobby views:
  // smooth pale face, no ears, color cap, little arms and feet.
  // Never human-looking. Geometries shared; body materials cached
  // per color.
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
      new THREE.MeshBasicMaterial({ color: 0x2e5940, transparent: true, opacity: 0, side: THREE.DoubleSide })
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

  // Conversation perimeters: one soft ring per convo group (same as
  // the cafe view).
  const convoRings = new Map();
  const convoMat = new THREE.MeshBasicMaterial({
    color: 0x2e5940, transparent: true, opacity: 0.5, side: THREE.DoubleSide,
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

  // Next-check countdown on the name pill, same logic as the cafe
  // view: the anchor is a phase, not a deadline.
  function checkRemainMs(checkIn, anchor, nowMs) {
    const every = checkIn.seconds * 1000;
    const phase = (((nowMs - anchor) % every) + every) % every;
    return every - phase;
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
  // Tap (not drag) resolves muse first, then open floor - the lobby
  // pattern: a floor tap raises the focus ring, eases the camera to
  // the spot, and reports through opts.onFloor when provided.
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
    new THREE.MeshBasicMaterial({ color: 0x2e5940, transparent: true, opacity: 0.85, side: THREE.DoubleSide })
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
      // Warm pools breathe gently; the fireplace flickers faster.
      const fl = 0.92 + 0.05 * Math.sin(t * 2.1) + 0.03 * Math.sin(t * 5.7);
      for (const pl of warmPools) pl.intensity = poolBase * fl;
      fireLight.intensity = 6.4 + Math.sin(t * 11) * 0.9 + Math.sin(t * 23.7) * 0.6;
      for (const m of fireMats) {
        m.emissiveIntensity = 1.7 + Math.sin(t * 9.3) * 0.25 + Math.sin(t * 17.1) * 0.15;
      }
      // Rain slides down the harbor and forest panes.
      rainTex.offset.y -= dt * 0.14;
      rainTex.offset.x -= dt * 0.008;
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
