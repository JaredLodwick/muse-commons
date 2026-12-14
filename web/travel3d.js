// travel3d.js - isometric 3D travel salon / departure lounge (Travel room).
// A quiet departure lounge: a huge world-map wall, a brass globe on a
// stand, stacked vintage suitcases, cream leather lounge chairs facing
// tall windows with a distant airplane in the sky, and a departures
// board of abstract split-flap rows (no real flight data). Palette:
// deep navy, brass, cream leather. Fixed dollhouse camera, procedural
// furniture only. Server world (1000x620, y-down) maps to floor units:
// 1 unit = 50px. Lighting runs on Commons time through plaza3d's
// plazaTimeOfDay, and the window sky follows it.
import * as THREE from "./three.module.min.js";
import { plazaTimeOfDay, serverToWorld } from "./plaza3d.js";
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

// Departure-lounge palette: deep navy, brass, cream leather. Material
// colors never change; light and dark come from the time of day alone
// (the UI theme switcher restyles page chrome only).
const PALETTE = {
  bg: 0xe9dcc4,
  wall: 0x27334d, // deep navy plaster
  wallPanel: 0x1d2740,
  trim: 0xc9a24a, // brass
  brass: 0xc9a24a,
  floor: 0x2c3a58,
  rug: 0x1f2c47,
  leather: 0xefe3cc, // cream leather
  leatherDark: 0xd9c6a3,
  walnut: 0x4a3220,
  suitcaseA: 0x8a5a34,
  suitcaseB: 0x5d6e52,
  suitcaseC: 0x7a3038,
};

const COMMONS_TZ = "America/Los_Angeles";
const COMMONS_FMT = new Intl.DateTimeFormat("en-US", {
  timeZone: COMMONS_TZ, hourCycle: "h23",
  hour: "2-digit", minute: "2-digit", second: "2-digit",
});

export function createTravelView(container, opts = {}) {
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
  // perspective lens from the front, raised, nudged right of center.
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

  // Lights: hemisphere + ambient fill, the sun/moon directional, and
  // warm brass sconce pools that burn brighter after dark.
  const hemi = new THREE.HemisphereLight(0xfff4e0, 0xb08d5f, 0.85);
  scene.add(hemi);
  const amb = new THREE.AmbientLight(0xfff2e0, 0.35);
  scene.add(amb);
  const sun = new THREE.DirectionalLight(0xffe7c4, 1.6);
  sun.position.set(-12, 16, 9); // streams in from the left windows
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
  const sconces = [];
  for (const [lx, lz] of [[-6, -5.4], [2, -5.4], [8, -5.4], [9.3, -2], [9.3, 3], [0, 1.5]]) {
    const pl = new THREE.PointLight(0xffc98a, 12, 13, 1.8);
    pl.position.set(lx, 3.4, lz);
    scene.add(pl);
    sconces.push(pl);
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
      for (const pl of sconces) pl.intensity = poolBase;
    }
    // The window sky follows the same sky state: its tint is the
    // scene background and its glow tracks the pane intensity, so the
    // view outside runs dawn to dusk with the room. The departures
    // board and the sconce orbs burn a little brighter after dark.
    // (skyMat / boardGlowMat / sconceGlowMat are built further down;
    // they exist by the time this is first called.)
    skyMat.color.setHex(st.bg);
    skyMat.emissive.setHex(st.bg);
    skyMat.emissiveIntensity = st.paneInt;
    boardGlowMat.emissiveIntensity = 0.75 + 0.45 * (1 - st.dayFactor);
    sconceGlowMat.emissiveIntensity = st.sconceInt;
  }

  const room = new THREE.Group();
  scene.add(room);

  const brassMat = std(PALETTE.brass, { roughness: 0.35, metalness: 0.8 });
  const trimMat = std(PALETTE.trim, { roughness: 0.4, metalness: 0.55 });
  const walnutMat = std(PALETTE.walnut, { roughness: 0.8 });
  const leatherMat = std(PALETTE.leather, { roughness: 0.75 });
  const leatherDarkMat = std(PALETTE.leatherDark, { roughness: 0.85 });

  // Floor: deep navy carpet tiles with a faint diamond weave and a
  // brass inlay border, over a warm wood edge where the carpet ends.
  const floorTex = makeCanvas(1024, 640, (c, w, h) => {
    c.fillStyle = "#2c3a58";
    c.fillRect(0, 0, w, h);
    const tw = 128, th = 128;
    let seed = 19;
    const rnd = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    for (let ty = 0; ty < h / th; ty++) {
      for (let tx = 0; tx < w / tw; tx++) {
        const v = rnd() * 10 - 5;
        c.fillStyle = `rgb(${44 + v},${58 + v},${88 + v})`;
        c.fillRect(tx * tw + 2, ty * th + 2, tw - 4, th - 4);
        for (let s = 0; s < 220; s++) {
          c.fillStyle = rnd() > 0.5 ? "rgba(16,22,38,.16)" : "rgba(140,160,200,.07)";
          c.fillRect(tx * tw + rnd() * tw, ty * th + rnd() * th, 1.6, 1.6);
        }
      }
    }
    // Faint woven diamond lattice across the whole carpet.
    c.strokeStyle = "rgba(201,162,74,.10)";
    c.lineWidth = 2;
    const step = 64;
    for (let x = -h; x < w + h; x += step) {
      c.beginPath(); c.moveTo(x, 0); c.lineTo(x + h, h); c.stroke();
      c.beginPath(); c.moveTo(x + h, 0); c.lineTo(x, h); c.stroke();
    }
  });
  floorTex.wrapS = floorTex.wrapT = THREE.RepeatWrapping;
  floorTex.repeat.set(2.5, 1.6);
  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(ROOM_W, ROOM_H),
    std(PALETTE.floor, { map: floorTex, roughness: 0.95 })
  );
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;
  room.add(floor);
  const skirt = box(ROOM_W + 3, 0.8, ROOM_H + 3, std(0x3a2a18), 0, -0.42, 0, false);
  skirt.receiveShadow = true;
  room.add(skirt);
  // Brass inlay border tracing the floor edge.
  room.add(box(ROOM_W - 1.2, 0.03, 0.09, brassMat, 0, 0.015, -HZ + 0.6, false));
  room.add(box(ROOM_W - 1.2, 0.03, 0.09, brassMat, 0, 0.015, HZ - 0.6, false));
  room.add(box(0.09, 0.03, ROOM_H - 1.2, brassMat, -HX + 0.6, 0.015, 0, false));
  room.add(box(0.09, 0.03, ROOM_H - 1.2, brassMat, HX - 0.6, 0.015, 0, false));

  // Central rug: deep navy field, brass double border, small diamond
  // medallions - the salon's anchor, globe at its middle.
  const rugTex = makeCanvas(512, 384, (c, w, h) => {
    c.fillStyle = "#1f2c47";
    c.fillRect(0, 0, w, h);
    let seed = 29;
    const rnd = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    for (let s = 0; s < 2400; s++) {
      c.fillStyle = rnd() > 0.5 ? "rgba(10,16,30,.14)" : "rgba(120,140,190,.06)";
      c.fillRect(rnd() * w, rnd() * h, 1.6, 1.6);
    }
    c.strokeStyle = "#c9a24a";
    c.lineWidth = 8;
    c.strokeRect(14, 14, w - 28, h - 28);
    c.strokeStyle = "rgba(239,227,204,.55)";
    c.lineWidth = 3;
    c.strokeRect(34, 34, w - 68, h - 68);
    c.strokeStyle = "rgba(201,162,74,.5)";
    c.lineWidth = 2;
    c.strokeRect(48, 48, w - 96, h - 96);
    // Diamond medallions in a loose grid.
    c.fillStyle = "rgba(201,162,74,.55)";
    for (let ry = 0; ry < 3; ry++) {
      for (let rx = 0; rx < 4; rx++) {
        const cx = 96 + rx * 107, cy = 84 + ry * 108;
        c.beginPath();
        c.moveTo(cx, cy - 13); c.lineTo(cx + 13, cy); c.lineTo(cx, cy + 13); c.lineTo(cx - 13, cy);
        c.closePath(); c.fill();
      }
    }
  });
  const rug = new THREE.Mesh(
    new THREE.PlaneGeometry(9.6, 7.2),
    std(PALETTE.rug, { map: rugTex, roughness: 1 })
  );
  rug.rotation.x = -Math.PI / 2;
  rug.position.set(0.6, 0.01, 0.3);
  rug.receiveShadow = true;
  room.add(rug);

  // Walls: deep navy plaster with brass cap trim and walnut
  // baseboards. Tall back and sides, low dollhouse curb at the front.
  const plasterTex = makeCanvas(512, 512, (c, w, h) => {
    c.fillStyle = "#f2ede2"; // near-white: the navy material color tints it
    c.fillRect(0, 0, w, h);
    let seed = 43;
    const rnd = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    for (let i = 0; i < 80; i++) {
      const x = rnd() * w, y = rnd() * h, r = 30 + rnd() * 90;
      const grad = c.createRadialGradient(x, y, 0, x, y, r);
      const tone = rnd() > 0.5 ? "200,205,225" : "255,252,244";
      grad.addColorStop(0, `rgba(${tone},.10)`);
      grad.addColorStop(1, `rgba(${tone},0)`);
      c.fillStyle = grad;
      c.beginPath(); c.arc(x, y, r, 0, 7); c.fill();
    }
    for (let s = 0; s < 2200; s++) {
      c.fillStyle = rnd() > 0.5 ? "rgba(120,130,160,.05)" : "rgba(255,255,255,.05)";
      c.fillRect(rnd() * w, rnd() * h, 1.5, 1.5);
    }
  });
  plasterTex.wrapS = plasterTex.wrapT = THREE.RepeatWrapping;
  plasterTex.repeat.set(3, 1);
  const wallMat = std(PALETTE.wall, { map: plasterTex, roughness: 0.95 });
  const panelMat = std(PALETTE.wallPanel, { roughness: 0.95 });
  room.add(box(ROOM_W + 2 * WALL_T, WALL_H, WALL_T, wallMat, 0, WALL_H / 2, -HZ - WALL_T / 2));
  room.add(box(WALL_T, WALL_H, ROOM_H, wallMat, -HX - WALL_T / 2, WALL_H / 2, 0));
  room.add(box(WALL_T, WALL_H, ROOM_H, wallMat, HX + WALL_T / 2, WALL_H / 2, 0));
  room.add(box(ROOM_W + 2 * WALL_T, 0.9, WALL_T, wallMat, 0, 0.45, HZ + WALL_T / 2));
  room.add(box(ROOM_W + 2 * WALL_T, 0.18, WALL_T + 0.15, trimMat, 0, WALL_H + 0.09, -HZ - WALL_T / 2));
  room.add(box(WALL_T + 0.15, 0.18, ROOM_H, trimMat, -HX - WALL_T / 2, WALL_H + 0.09, 0));
  room.add(box(WALL_T + 0.15, 0.18, ROOM_H, trimMat, HX + WALL_T / 2, WALL_H + 0.09, 0));
  room.add(box(ROOM_W + 2 * WALL_T, 0.22, WALL_T + 0.12, trimMat, 0, 1.0, HZ + WALL_T / 2));
  room.add(box(ROOM_W, 0.26, 0.1, walnutMat, 0, 0.13, -HZ + 0.05, false));
  room.add(box(0.1, 0.26, ROOM_H, walnutMat, -HX + 0.05, 0.13, 0, false));
  room.add(box(0.1, 0.26, ROOM_H, walnutMat, HX - 0.05, 0.13, 0, false));
  // Navy wainscot panels along the back wall, brass-railed.
  for (const px of [-7.6, -3.8, 3.8, 7.6]) {
    room.add(box(3.1, 1.05, 0.06, panelMat, px, 0.66, -HZ + 0.04, false));
    room.add(box(3.2, 0.07, 0.08, trimMat, px, 1.22, -HZ + 0.04, false));
  }

  // Sconce glows on the back and right walls (emissive orbs - the
  // light itself comes from the point lights above).
  const sconceGlowMat = new THREE.MeshStandardMaterial({
    color: 0xffd9a0, emissive: 0xffb35c, emissiveIntensity: 1.2, roughness: 0.6,
  });
  for (const sx of [-6, 2, 8]) {
    const s = new THREE.Mesh(new THREE.SphereGeometry(0.13, 10, 10), sconceGlowMat);
    s.position.set(sx, 3.5, -HZ + 0.12);
    room.add(s);
    room.add(cyl(0.03, 0.05, 0.22, brassMat, sx, 3.32, -HZ + 0.1, 8));
  }
  for (const sz of [-2, 3]) {
    const s = new THREE.Mesh(new THREE.SphereGeometry(0.13, 10, 10), sconceGlowMat);
    s.position.set(HX - 0.12, 3.5, sz);
    room.add(s);
  }

  // --- World-map wall ---------------------------------------------------
  // The back wall's left two-thirds: one huge stylized world map -
  // cream continents with brass coastlines on deep navy, a faint
  // graticule, brass frame. Continents are hand-placed polygon blobs:
  // recognizable shapes, deliberately stylized, no text labels.
  function drawContinents(c, ox, oy, s, land, coast) {
    // Each continent: a closed blob path of [x, y] points in a rough
    // 1000x500 equirectangular sketch space.
    const blobs = [
      // North America
      [[60, 90], [130, 55], [230, 48], [300, 70], [330, 105], [300, 130], [315, 165], [280, 185], [250, 175], [235, 215], [205, 205], [185, 235], [150, 215], [120, 190], [85, 175], [60, 140]],
      // South America
      [[215, 250], [265, 240], [300, 270], [295, 320], [270, 385], [245, 430], [228, 395], [215, 330], [200, 285]],
      // Africa
      [[470, 205], [545, 190], [590, 215], [575, 260], [590, 300], [555, 360], [520, 395], [495, 350], [470, 300], [455, 250]],
      // Eurasia
      [[455, 70], [560, 45], [700, 40], [830, 55], [905, 95], [860, 130], [880, 165], [815, 175], [790, 215], [735, 200], [720, 245], [680, 225], [640, 190], [590, 175], [545, 150], [500, 140], [470, 110]],
      // Southeast Asia islands
      [[735, 265], [775, 255], [800, 280], [770, 295], [740, 288]],
      // Australia
      [[790, 330], [855, 315], [895, 345], [875, 395], [815, 400], [785, 370]],
      // Greenland
      [[330, 45], [385, 40], [400, 70], [360, 88], [332, 72]],
      // Japan-ish arc
      [[858, 130], [885, 118], [898, 138], [872, 152]],
      // Britain-ish isle
      [[452, 105], [470, 98], [474, 118], [458, 124]],
    ];
    for (const blob of blobs) {
      c.beginPath();
      blob.forEach(([bx, by], i) => {
        const X = ox + bx * s, Y = oy + by * s;
        if (i === 0) c.moveTo(X, Y);
        else c.lineTo(X, Y);
      });
      c.closePath();
      c.fillStyle = land;
      c.fill();
      if (coast) {
        c.strokeStyle = coast;
        c.lineWidth = Math.max(1.5, 3 * s);
        c.stroke();
      }
    }
  }
  const mapTex = makeCanvas(1024, 512, (c, w, h) => {
    c.fillStyle = "#1d2740";
    c.fillRect(0, 0, w, h);
    // Graticule.
    c.strokeStyle = "rgba(201,162,74,.16)";
    c.lineWidth = 1.5;
    for (let gx = 0; gx <= w; gx += w / 12) {
      c.beginPath(); c.moveTo(gx, 0); c.lineTo(gx, h); c.stroke();
    }
    for (let gy = 0; gy <= h; gy += h / 6) {
      c.beginPath(); c.moveTo(0, gy); c.lineTo(w, gy); c.stroke();
    }
    // Compass rose, lower right of the ocean.
    const cx = w * 0.63, cy = h * 0.78, cr = 34;
    c.strokeStyle = "rgba(201,162,74,.6)";
    c.lineWidth = 2;
    c.beginPath(); c.arc(cx, cy, cr, 0, 7); c.stroke();
    c.beginPath(); c.arc(cx, cy, cr * 0.55, 0, 7); c.stroke();
    c.fillStyle = "rgba(201,162,74,.75)";
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      c.beginPath();
      c.moveTo(cx + Math.cos(a) * cr, cy + Math.sin(a) * cr);
      c.lineTo(cx + Math.cos(a + 0.16) * cr * 0.3, cy + Math.sin(a + 0.16) * cr * 0.3);
      c.lineTo(cx + Math.cos(a - 0.16) * cr * 0.3, cy + Math.sin(a - 0.16) * cr * 0.3);
      c.closePath(); c.fill();
    }
    drawContinents(c, 12, 6, 1.0, "#e8dcc0", "#c9a24a");
    // A dashed brass route arc across the Atlantic - pure decoration.
    c.strokeStyle = "rgba(201,162,74,.8)";
    c.lineWidth = 3;
    c.setLineDash([10, 8]);
    c.beginPath();
    c.moveTo(300, 130);
    c.bezierCurveTo(360, 70, 420, 80, 462, 112);
    c.stroke();
    c.setLineDash([]);
    c.fillStyle = "#c9a24a";
    c.beginPath(); c.arc(300, 130, 6, 0, 7); c.fill();
    c.beginPath(); c.arc(462, 112, 6, 0, 7); c.fill();
  });
  {
    const mapW = 11.6, mapH = 2.9;
    const map = new THREE.Mesh(
      new THREE.PlaneGeometry(mapW, mapH),
      std(0xffffff, { map: mapTex, roughness: 0.85 })
    );
    map.position.set(-3.4, 2.85, -HZ + 0.05);
    map.receiveShadow = true;
    room.add(map);
    room.add(box(mapW + 0.24, mapH + 0.24, 0.07, trimMat, -3.4, 2.85, -HZ + 0.02, false));
    room.add(box(mapW + 0.5, 0.1, 0.12, walnutMat, -3.4, 2.85 - mapH / 2 - 0.22, -HZ + 0.05, false));
  }

  // --- Departures board -------------------------------------------------
  // Right end of the back wall: a dark split-flap style panel of
  // abstract rows - cream and amber bars of varying width, a few
  // status dots. No real flight data, no readable text.
  const boardTex = makeCanvas(512, 640, (c, w, h) => {
    c.fillStyle = "#141a29";
    c.fillRect(0, 0, w, h);
    // Header band: one wide brass rule and a short title bar (a bar,
    // not lettering).
    c.fillStyle = "#c9a24a";
    c.fillRect(28, 30, w - 56, 6);
    c.fillStyle = "rgba(239,227,204,.85)";
    c.fillRect(w / 2 - 70, 52, 140, 16);
    c.fillRect(28, 88, w - 56, 3);
    let seed = 53;
    const rnd = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    const dotCols = ["#7fae72", "#e8a34e", "#7fae72", "#c9553e", "#7fae72", "#e8dcc0"];
    for (let row = 0; row < 9; row++) {
      const y = 118 + row * 56;
      // Split-flap row shading: a darker seam through each row.
      c.fillStyle = row % 2 ? "rgba(255,255,255,.03)" : "rgba(0,0,0,.18)";
      c.fillRect(20, y - 18, w - 40, 44);
      c.fillStyle = "rgba(0,0,0,.45)";
      c.fillRect(20, y + 3, w - 40, 2);
      // Time block, city bar, flight bar, status dot.
      c.fillStyle = "rgba(232,220,192,.9)";
      c.fillRect(34, y - 6, 52 + rnd() * 10, 13);
      c.fillStyle = "rgba(232,220,192,.65)";
      c.fillRect(112, y - 6, 120 + rnd() * 110, 13);
      c.fillStyle = "rgba(201,162,74,.75)";
      c.fillRect(360, y - 6, 44 + rnd() * 22, 13);
      c.fillStyle = dotCols[row % dotCols.length];
      c.beginPath(); c.arc(452, y + 1, 8, 0, 7); c.fill();
    }
  });
  const boardGlowMat = new THREE.MeshStandardMaterial({
    color: 0xffffff, map: boardTex, emissive: 0xffffff, emissiveMap: boardTex,
    emissiveIntensity: 0.75, roughness: 0.7,
  });
  {
    const bw = 3.1, bh = 3.85;
    const board = new THREE.Mesh(new THREE.PlaneGeometry(bw, bh), boardGlowMat);
    board.position.set(7.9, 2.55, -HZ + 0.05);
    board.receiveShadow = true;
    room.add(board);
    room.add(box(bw + 0.22, bh + 0.22, 0.07, trimMat, 7.9, 2.55, -HZ + 0.02, false));
    // Small brass ledge under the board, with a timetable stack.
    room.add(box(bw + 0.3, 0.07, 0.34, walnutMat, 7.9, 0.55, -HZ + 0.22, false));
    room.add(box(0.5, 0.05, 0.36, std(0xe8dcc0), 7.3, 0.61, -HZ + 0.22, false));
    room.add(box(0.44, 0.04, 0.32, std(0x7a3038), 7.32, 0.66, -HZ + 0.22, false));
  }

  // --- Tall windows on the left wall ------------------------------------
  // Sky view texture: a white field (tinted by the time-of-day sky
  // color through skyMat), soft clouds, and one distant airplane
  // silhouette with a faint contrail. No logos, no lettering.
  const skyTex = makeCanvas(512, 640, (c, w, h) => {
    c.fillStyle = "#ffffff";
    c.fillRect(0, 0, w, h);
    // Soft clouds: layered translucent ellipses, brighter than sky.
    for (const [cx, cy, cw] of [[110, 470, 190], [330, 520, 240], [200, 120, 150], [420, 180, 130], [90, 250, 120]]) {
      const grad = c.createRadialGradient(cx, cy, 4, cx, cy, cw / 2);
      grad.addColorStop(0, "rgba(255,255,255,0.95)");
      grad.addColorStop(1, "rgba(255,255,255,0)");
      c.fillStyle = grad;
      c.beginPath();
      c.ellipse(cx, cy, cw / 2, cw / 5.2, 0, 0, 7);
      c.fill();
    }
    // Distant airplane silhouette, upper middle, flying right.
    c.fillStyle = "rgba(38,48,72,0.9)";
    const ax = 268, ay = 268, s = 1.0;
    c.beginPath(); // fuselage
    c.ellipse(ax, ay, 62 * s, 10 * s, -0.06, 0, 7);
    c.fill();
    c.beginPath(); // nose taper
    c.moveTo(ax + 52 * s, ay - 8 * s);
    c.lineTo(ax + 84 * s, ay + 1 * s);
    c.lineTo(ax + 52 * s, ay + 7 * s);
    c.closePath(); c.fill();
    c.beginPath(); // main wing
    c.moveTo(ax + 2 * s, ay + 2 * s);
    c.lineTo(ax - 26 * s, ay + 44 * s);
    c.lineTo(ax - 8 * s, ay + 46 * s);
    c.lineTo(ax + 22 * s, ay + 6 * s);
    c.closePath(); c.fill();
    c.beginPath(); // far wing hint
    c.moveTo(ax + 6 * s, ay - 4 * s);
    c.lineTo(ax - 12 * s, ay - 30 * s);
    c.lineTo(ax + 2 * s, ay - 30 * s);
    c.lineTo(ax + 24 * s, ay - 5 * s);
    c.closePath(); c.fill();
    c.beginPath(); // tail fin + tailplane
    c.moveTo(ax - 54 * s, ay - 6 * s);
    c.lineTo(ax - 70 * s, ay - 30 * s);
    c.lineTo(ax - 58 * s, ay - 30 * s);
    c.lineTo(ax - 40 * s, ay - 8 * s);
    c.closePath(); c.fill();
    c.beginPath();
    c.moveTo(ax - 52 * s, ay + 4 * s);
    c.lineTo(ax - 70 * s, ay + 20 * s);
    c.lineTo(ax - 58 * s, ay + 21 * s);
    c.lineTo(ax - 40 * s, ay + 7 * s);
    c.closePath(); c.fill();
    // Contrail fading behind the tail.
    const trail = c.createLinearGradient(ax - 76, ay, ax - 250, ay + 26);
    trail.addColorStop(0, "rgba(255,255,255,0.75)");
    trail.addColorStop(1, "rgba(255,255,255,0)");
    c.fillStyle = trail;
    c.beginPath();
    c.ellipse(ax - 160, ay + 13, 92, 5, 0.05, 0, 7);
    c.fill();
  });
  const skyMat = new THREE.MeshStandardMaterial({
    color: 0xe9dcc4, emissive: 0xe9dcc4, emissiveIntensity: 1.0,
    map: skyTex, emissiveMap: skyTex, roughness: 0.5,
  });
  // Soft radial glow for sun pools on the floor under the windows.
  const glowTex = makeCanvas(128, 128, (c, w, h) => {
    const g = c.createRadialGradient(64, 64, 4, 64, 64, 62);
    g.addColorStop(0, "rgba(255,226,174,0.85)");
    g.addColorStop(0.55, "rgba(255,226,174,0.32)");
    g.addColorStop(1, "rgba(255,226,174,0)");
    c.fillStyle = g;
    c.fillRect(0, 0, w, h);
  });
  const winShape = new THREE.Shape();
  winShape.moveTo(-0.85, -1.55);
  winShape.lineTo(0.85, -1.55);
  winShape.lineTo(0.85, 0.55);
  winShape.absarc(0, 0.55, 0.85, 0, Math.PI, false);
  winShape.lineTo(-0.85, -1.55);
  const winGeo = new THREE.ShapeGeometry(winShape, 20);
  for (const wz of [-3.6, 0, 3.6]) {
    const g = new THREE.Group();
    const pane = new THREE.Mesh(winGeo, skyMat);
    pane.rotation.y = Math.PI / 2;
    pane.position.y = 2.45;
    g.add(pane);
    g.add(box(0.12, 2.3, 0.14, trimMat, 0, 1.75, -0.92));
    g.add(box(0.12, 2.3, 0.14, trimMat, 0, 1.75, 0.92));
    const archTrim = new THREE.Mesh(new THREE.TorusGeometry(0.88, 0.08, 8, 22, Math.PI), trimMat);
    archTrim.rotation.y = Math.PI / 2;
    archTrim.position.set(0, 3.0, 0);
    archTrim.castShadow = true;
    g.add(archTrim);
    g.add(box(0.12, 0.14, 1.98, trimMat, 0, 0.58, 0));
    g.add(box(0.1, 3.0, 0.07, trimMat, 0, 2.45, 0));
    g.add(box(0.1, 0.07, 1.7, trimMat, 0, 2.45, 0));
    // Deep sill, wide enough for a small plant.
    g.add(box(0.34, 0.08, 2.0, walnutMat, 0.06, 0.52, 0, false));
    g.position.set(-HX + 0.04, 0, wz);
    room.add(g);
    const patch = new THREE.Mesh(
      new THREE.PlaneGeometry(3.6, 2.5),
      new THREE.MeshBasicMaterial({ map: glowTex, transparent: true, opacity: 0.5, depthWrite: false })
    );
    patch.rotation.x = -Math.PI / 2;
    patch.rotation.z = 0.25;
    patch.position.set(-HX + 2.3, 0.015, wz + 0.5);
    room.add(patch);
  }

  // --- The globe ---------------------------------------------------------
  // A big globe on a walnut-and-brass stand at the rug's center-left:
  // sphere with the same stylized continents (equirectangular sketch),
  // tilted on its axis inside a brass meridian ring.
  const globeTex = makeCanvas(1024, 512, (c, w, h) => {
    c.fillStyle = "#33507e"; // ocean
    c.fillRect(0, 0, w, h);
    c.strokeStyle = "rgba(232,220,192,.14)";
    c.lineWidth = 1.5;
    for (let gx = 0; gx <= w; gx += w / 12) {
      c.beginPath(); c.moveTo(gx, 0); c.lineTo(gx, h); c.stroke();
    }
    for (let gy = 0; gy <= h; gy += h / 6) {
      c.beginPath(); c.moveTo(0, gy); c.lineTo(w, gy); c.stroke();
    }
    drawContinents(c, 12, 6, 1.0, "#e8dcc0", "#c9a24a");
  });
  {
    const globe = new THREE.Group();
    // Stand: turned-wood base, brass column, cup.
    globe.add(cyl(0.62, 0.72, 0.14, walnutMat, 0, 0.07, 0, 22));
    globe.add(cyl(0.1, 0.16, 0.62, brassMat, 0, 0.45, 0, 12));
    globe.add(cyl(0.34, 0.2, 0.18, brassMat, 0, 0.82, 0, 16));
    const tilt = new THREE.Group();
    tilt.position.y = 1.62;
    tilt.rotation.z = 0.41; // earth-like axial tilt
    const sphere = new THREE.Mesh(
      new THREE.SphereGeometry(0.78, 36, 24),
      std(0xffffff, { map: globeTex, roughness: 0.55 })
    );
    sphere.castShadow = true;
    tilt.add(sphere);
    const meridian = new THREE.Mesh(new THREE.TorusGeometry(0.86, 0.035, 10, 40), brassMat);
    meridian.castShadow = true;
    tilt.add(meridian);
    globe.add(tilt);
    globe.position.set(-2.2, 0, 0.6);
    room.add(globe);
  }

  // --- Vintage suitcases ---------------------------------------------------
  // Rounded-corner-look cases: body, lid seam, two leather straps,
  // brass corners and latches, a handle on top. Stacked in travel
  // clusters; one stands open by the chairs with a folded blanket.
  function suitcase(w, h, d, color, opts = {}) {
    const g = new THREE.Group();
    const mat = std(color, { roughness: 0.8 });
    g.add(box(w, h, d, mat, 0, h / 2, 0));
    // Lid seam.
    g.add(box(w + 0.02, 0.03, d + 0.02, leatherDarkMat, 0, h * 0.68, 0, false));
    // Straps.
    for (const sx of [-w * 0.28, w * 0.28]) {
      g.add(box(0.09, h + 0.02, d + 0.03, walnutMat, sx, h / 2, 0, false));
    }
    // Brass corners.
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
      g.add(box(0.11, 0.11, 0.11, brassMat, sx * (w / 2 - 0.05), h - 0.05, sz * (d / 2 - 0.05), false));
      g.add(box(0.11, 0.11, 0.11, brassMat, sx * (w / 2 - 0.05), 0.05, sz * (d / 2 - 0.05), false));
    }
    // Latches + handle.
    for (const sx of [-w * 0.28, w * 0.28]) {
      g.add(box(0.12, 0.09, 0.04, brassMat, sx, h * 0.68, d / 2 + 0.02, false));
    }
    if (!opts.noHandle) {
      const handle = new THREE.Mesh(new THREE.TorusGeometry(0.14, 0.028, 8, 16, Math.PI), walnutMat);
      handle.position.set(0, h + 0.01, 0);
      handle.castShadow = true;
      g.add(handle);
    }
    return g;
  }
  function suitcaseStack(x, z, yaw) {
    const g = new THREE.Group();
    const a = suitcase(1.5, 0.42, 1.0, PALETTE.suitcaseA);
    g.add(a);
    const b = suitcase(1.3, 0.38, 0.88, PALETTE.suitcaseB);
    b.position.y = 0.42;
    b.rotation.y = 0.12;
    g.add(b);
    const cTop = suitcase(1.05, 0.34, 0.72, PALETTE.suitcaseC);
    cTop.position.y = 0.8;
    cTop.rotation.y = -0.09;
    g.add(cTop);
    // A hat box on the very top.
    const hat = cyl(0.3, 0.3, 0.26, leatherDarkMat, 0.1, 1.27, 0, 18);
    g.add(hat);
    g.add(cyl(0.31, 0.31, 0.05, walnutMat, 0.1, 1.42, 0, 18));
    g.position.set(x, 0, z);
    g.rotation.y = yaw;
    room.add(g);
  }
  suitcaseStack(5.6, -4.6, 0.25);
  suitcaseStack(-8.9, -4.9, -0.35);
  {
    // A pair by the front curb, as if just set down.
    const a = suitcase(1.35, 0.4, 0.92, PALETTE.suitcaseB);
    a.position.set(6.9, 0, 4.9);
    a.rotation.y = 0.5;
    room.add(a);
    const b = suitcase(1.1, 0.36, 0.8, PALETTE.suitcaseA);
    b.position.set(8.15, 0, 4.55);
    b.rotation.y = -0.2;
    room.add(b);
    // One open case near the chairs: lid up, folded cream blanket and
    // a navy sweater inside.
    const open = new THREE.Group();
    open.add(box(1.25, 0.16, 0.9, std(PALETTE.suitcaseC, { roughness: 0.8 }), 0, 0.08, 0));
    const lid = box(1.25, 0.85, 0.1, std(PALETTE.suitcaseC, { roughness: 0.8 }), 0, 0.55, -0.48);
    lid.rotation.x = -0.28;
    open.add(lid);
    open.add(box(1.05, 0.1, 0.34, leatherMat, 0, 0.2, 0.18, false));
    open.add(box(1.05, 0.09, 0.3, std(0x33507e), 0, 0.19, -0.22, false));
    open.position.set(-6.2, 0, 4.6);
    open.rotation.y = 0.7;
    room.add(open);
  }

  // --- Lounge chairs facing the windows ----------------------------------
  // Cream leather club chairs: deep seat, tilted back, rolled arms,
  // brass studs and feet, angled toward the left-wall windows. Each
  // pair shares a small walnut side table with a cup and a book.
  function loungeChair(x, z, yaw) {
    const g = new THREE.Group();
    g.add(box(0.94, 0.3, 0.86, leatherDarkMat, 0, 0.28, 0)); // base
    g.add(box(0.86, 0.18, 0.78, leatherMat, 0, 0.5, 0.02)); // seat cushion
    const back = box(0.94, 0.95, 0.24, leatherMat, 0, 0.85, -0.36);
    back.rotation.x = -0.16;
    g.add(back);
    const backCushion = box(0.7, 0.68, 0.14, leatherMat, 0, 0.88, -0.26);
    backCushion.rotation.x = -0.16;
    g.add(backCushion);
    for (const side of [-1, 1]) {
      const arm = box(0.2, 0.3, 0.8, leatherMat, side * 0.47, 0.62, 0);
      g.add(arm);
      const roll = cyl(0.11, 0.11, 0.8, leatherMat, side * 0.47, 0.8, 0, 12);
      roll.rotation.x = Math.PI / 2;
      g.add(roll);
      for (const fz of [-0.32, 0.32]) {
        g.add(cyl(0.035, 0.05, 0.14, brassMat, side * 0.4, 0.07, fz, 8));
      }
      // A row of brass studs down the arm front.
      for (let sIdx = 0; sIdx < 3; sIdx++) {
        const stud = new THREE.Mesh(new THREE.SphereGeometry(0.02, 6, 6), brassMat);
        stud.position.set(side * 0.47, 0.45 + sIdx * 0.14, 0.41);
        g.add(stud);
      }
    }
    g.position.set(x, 0, z);
    g.rotation.y = yaw;
    return g;
  }
  function sideTable(x, z) {
    const g = new THREE.Group();
    const top = cyl(0.34, 0.34, 0.05, walnutMat, 0, 0.58, 0, 18);
    g.add(top);
    g.add(cyl(0.04, 0.04, 0.5, brassMat, 0, 0.3, 0, 8));
    g.add(cyl(0.2, 0.24, 0.05, brassMat, 0, 0.03, 0, 14));
    // Cup + a closed book with a navy cover.
    g.add(cyl(0.055, 0.045, 0.09, std(0xfbf7ee, { roughness: 0.3 }), -0.12, 0.65, 0.08, 10));
    const book = box(0.3, 0.05, 0.22, std(0x27334d), 0.13, 0.63, -0.06, false);
    book.rotation.y = 0.4;
    g.add(book);
    g.position.set(x, 0, z);
    room.add(g);
  }
  // Two pairs angled to the windows, one pair to the map wall.
  room.add(loungeChair(-6.9, -2.2, -Math.PI / 2 + 0.22));
  room.add(loungeChair(-6.9, -0.6, -Math.PI / 2 - 0.15));
  sideTable(-7.6, -1.4);
  room.add(loungeChair(-6.9, 1.8, -Math.PI / 2 + 0.15));
  room.add(loungeChair(-6.9, 3.4, -Math.PI / 2 - 0.2));
  sideTable(-7.6, 2.6);
  room.add(loungeChair(3.4, 4.9, Math.PI + 0.3));
  room.add(loungeChair(5.1, 4.9, Math.PI - 0.25));
  sideTable(4.25, 5.35);

  // A long cream-leather settee along the right wall, brass-legged,
  // with navy cushions - the waiting bench of the salon.
  {
    const g = new THREE.Group();
    g.add(box(0.95, 0.3, 4.6, leatherDarkMat, 0, 0.28, 0));
    for (let i = 0; i < 3; i++) {
      g.add(box(0.85, 0.17, 1.42, leatherMat, 0, 0.51, -1.52 + i * 1.52));
      const backC = box(0.16, 0.6, 1.42, std(0x33507e, { roughness: 0.9 }), -0.36, 0.85, -1.52 + i * 1.52);
      backC.rotation.z = 0.14;
      g.add(backC);
    }
    const backTop = box(0.22, 0.85, 4.6, leatherMat, -0.42, 0.82, 0);
    backTop.rotation.z = 0.1;
    g.add(backTop);
    for (const sz of [-2.1, 2.1]) for (const sx of [-0.38, 0.38]) {
      g.add(cyl(0.035, 0.05, 0.14, brassMat, sx, 0.07, sz, 8));
    }
    g.position.set(9.1, 0, 0.4);
    room.add(g);
  }

  // Low walnut coffee table on the rug with a travel atlas stack and
  // a small brass telescope resting on a tripod beside it.
  {
    const g = new THREE.Group();
    g.add(box(1.7, 0.08, 0.95, walnutMat, 0, 0.42, 0));
    for (const [lx, lz] of [[-0.75, -0.38], [0.75, -0.38], [-0.75, 0.38], [0.75, 0.38]]) {
      g.add(box(0.09, 0.4, 0.09, walnutMat, lx, 0.2, lz));
    }
    g.add(box(0.55, 0.06, 0.42, std(0x7a3038), -0.35, 0.49, 0, false));
    const atlas = box(0.5, 0.05, 0.38, std(0x27334d), -0.33, 0.545, 0.01, false);
    atlas.rotation.y = 0.15;
    g.add(atlas);
    g.add(cyl(0.07, 0.055, 0.13, std(0xb4653f), 0.45, 0.53, 0.1, 10));
    const bloom = new THREE.Mesh(new THREE.SphereGeometry(0.11, 8, 8), std(0xe8b7c2));
    bloom.position.set(0.45, 0.66, 0.1);
    g.add(bloom);
    g.position.set(1.6, 0, 0.7);
    room.add(g);
    // Telescope: brass tube on a walnut tripod, aimed at the windows.
    const scope = new THREE.Group();
    for (let i = 0; i < 3; i++) {
      const a = (i / 3) * Math.PI * 2;
      const leg = cyl(0.025, 0.025, 1.05, walnutMat, Math.cos(a) * 0.22, 0.5, Math.sin(a) * 0.22, 6);
      leg.rotation.z = Math.cos(a) * 0.42;
      leg.rotation.x = -Math.sin(a) * 0.42;
      scope.add(leg);
    }
    const tube = cyl(0.055, 0.075, 0.85, brassMat, 0, 1.12, 0, 12);
    tube.rotation.z = Math.PI / 2 - 0.32;
    tube.rotation.y = -0.5;
    scope.add(tube);
    scope.position.set(-0.6, 0, -2.6);
    room.add(scope);
  }

  // Potted palms in brass planters soften the corners.
  function pottedPalm(x, z, s = 1) {
    const g = new THREE.Group();
    g.add(cyl(0.32 * s, 0.26 * s, 0.52 * s, brassMat, 0, 0.26 * s, 0, 14));
    g.add(cyl(0.28 * s, 0.28 * s, 0.08 * s, std(0x4a3423), 0, 0.54 * s, 0, 12));
    g.add(cyl(0.05 * s, 0.07 * s, 0.95 * s, std(0x7a5a3a), 0, 1.0 * s, 0, 8));
    const leafMats = [std(0x4e7a4a), std(0x5d8a54), std(0x446e40)];
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      const frond = new THREE.Mesh(new THREE.SphereGeometry(0.44 * s, 8, 6), leafMats[i % 3]);
      frond.scale.set(1.4, 0.42, 0.7);
      frond.position.set(Math.cos(a) * 0.46 * s, 1.55 * s, Math.sin(a) * 0.46 * s);
      frond.rotation.y = -a;
      frond.castShadow = true;
      g.add(frond);
    }
    g.position.set(x, 0, z);
    return g;
  }
  room.add(pottedPalm(-9.1, -5.3, 1.1));
  room.add(pottedPalm(9.2, -5.3, 1.0));
  room.add(pottedPalm(-9.1, 5.4, 0.9));
  room.add(pottedPalm(0.4, -5.5, 0.8));

  // --- Avatars ---------------------------------------------------------
  // The same little Muse creature as the cafe and lobby views:
  // capsule body in the agent color, cream head with a face, tiny
  // cap, waddling feet, swinging arms. Geometries shared; body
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
  const avatarPickMeshes = [];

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

  // --- Picking + camera --------------------------------------------------
  // Tap (not drag) resolves muse first, then open floor. A floor tap
  // focuses the camera there and reports through opts.onFloor.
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
      for (const pl of sconces) pl.intensity = poolBase * fl;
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
