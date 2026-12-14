// new-york3d.js - isometric 3D Manhattan lounge view (room id "new-york").
// A lounge inside the hotel: tall steel-framed windows along the back
// wall look out on a stylized skyline, a white subway-tile accent wall
// runs down one side, exposed brick down the other, a deli-style
// counter works one corner, and leather banquettes line the brick.
// One taxi-yellow bench is the single loud accent. Fixed dollhouse
// camera, procedural furniture, little Muse avatar characters - the
// same pattern and quality bar as plaza3d.js (the Cafe) and
// lobby3d.js (the Lobby). Server world (1000x620, y-down) maps to
// floor units: 1 unit = 50px. Lighting runs on Commons time through
// plaza3d's plazaTimeOfDay; after dark the skyline windows light up.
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

// Manhattan lounge palette: brick red-brown, cream subway tile, black
// steel, warm leather, and one taxi-yellow accent. Material colors
// never change; light and dark come from the time of day alone (the
// UI theme switcher restyles page chrome only).
const PALETTE = {
  bg: 0xe9dcc4,
  floor: 0x6b4a30, brick: 0x8a4a38, tile: 0xf2ede2,
  steel: 0x232326, leather: 0x7a4a2e, leatherDark: 0x5e3822,
  cream: 0xf5eedd, marble: 0xf7f2e8, taxi: 0xf7b500,
  wood: 0x8a6844, brass: 0xc9a24a,
};

const COMMONS_TZ = "America/Los_Angeles";
const COMMONS_FMT = new Intl.DateTimeFormat("en-US", {
  timeZone: COMMONS_TZ, hourCycle: "h23",
  hour: "2-digit", minute: "2-digit", second: "2-digit",
});

export function createNewYorkView(container, opts = {}) {
  const onAgentClick = opts.onAgentClick || (() => {});
  const onBackgroundTap = opts.onBackgroundTap || (() => {});
  const onFloor = opts.onFloor || (() => {});
  // opts.theme is accepted for compatibility but deliberately unused:
  // the scene's colors come from the time of day alone.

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
  // warm interior pools (invisible sources, no hanging fixtures) that
  // burn a little brighter after dark.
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
  const poolLights = [];
  for (const [lx, lz] of [[-5.2, -1.2], [3.8, -0.6], [0, 3.4], [-7.6, -4.2]]) {
    const pl = new THREE.PointLight(0xffc98a, 12, 13, 1.8);
    pl.position.set(lx, 3.4, lz);
    scene.add(pl);
    poolLights.push(pl);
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
  // plazaTimeOfDay(). The skyline is the room's clock made visible:
  // pale towers by day, a field of lit windows after dark.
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
      for (const pl of poolLights) pl.intensity = poolBase;
    }
    const night = 1 - st.dayFactor;
    // Skyline windows: quiet grey-blue by day, warm lit grid at night.
    skylineMat.emissiveIntensity = 0.12 + 1.7 * night;
    // The sky plane behind the towers tracks the room's sky color,
    // darkened so the towers stay silhouettes against it.
    skyMat.color.setHex(st.bg).multiplyScalar(0.82);
    // Glass panes and the taxi-yellow lamp shade glow after dark.
    paneMat.emissiveIntensity = 0.25 + 0.35 * night;
    lampMat.emissiveIntensity = st.sconceInt;
    deliGlowMat.emissiveIntensity = 0.5 + 0.7 * night;
  }

  const room = new THREE.Group();
  scene.add(room);

  // Floor: dark walnut planks, long boards with per-plank tone shifts.
  const floorTex = makeCanvas(1024, 640, (c, w, h) => {
    c.fillStyle = "#5e4028";
    c.fillRect(0, 0, w, h);
    let seed = 17;
    const rnd = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    const ph = 64;
    for (let y = 0; y < h; y += ph) {
      let x = -Math.floor(rnd() * 200);
      while (x < w) {
        const pw = 220 + rnd() * 200;
        const v = rnd() * 16 - 8;
        c.fillStyle = `rgb(${107 + v},${74 + v * 0.8},${48 + v * 0.6})`;
        c.fillRect(x + 2, y + 2, pw - 4, ph - 4);
        c.strokeStyle = "rgba(52,32,18,.28)";
        c.lineWidth = 1;
        for (let gLine = 0; gLine < 3; gLine++) {
          const gy = y + 10 + rnd() * (ph - 20);
          c.beginPath();
          c.moveTo(x + 4, gy);
          c.bezierCurveTo(x + pw * 0.3, gy + rnd() * 4 - 2, x + pw * 0.7, gy + rnd() * 4 - 2, x + pw - 4, gy);
          c.stroke();
        }
        x += pw;
      }
    }
  });
  floorTex.wrapS = floorTex.wrapT = THREE.RepeatWrapping;
  floorTex.repeat.set(2, 1.4);
  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(ROOM_W, ROOM_H),
    std(PALETTE.floor, { map: floorTex, roughness: 0.7 })
  );
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;
  room.add(floor);
  const skirt = box(ROOM_W + 3, 0.8, ROOM_H + 3, std(0x3a2c20), 0, -0.42, 0, false);
  skirt.receiveShadow = true;
  room.add(skirt);

  // Central rug: deep navy-and-cream city-grid pattern, stitched edge.
  const rugTex = makeCanvas(512, 384, (c, w, h) => {
    c.fillStyle = "#2e3444";
    c.fillRect(0, 0, w, h);
    c.strokeStyle = "rgba(245,238,221,.16)";
    c.lineWidth = 3;
    for (let x = 42; x < w; x += 62) {
      c.beginPath(); c.moveTo(x, 0); c.lineTo(x, h); c.stroke();
    }
    for (let y = 42; y < h; y += 62) {
      c.beginPath(); c.moveTo(0, y); c.lineTo(w, y); c.stroke();
    }
    c.strokeStyle = "#c9a24a";
    c.lineWidth = 7;
    c.strokeRect(13, 13, w - 26, h - 26);
    c.strokeStyle = "rgba(245,238,221,.55)";
    c.lineWidth = 2.5;
    c.strokeRect(30, 30, w - 60, h - 60);
  });
  const rug = new THREE.Mesh(
    new THREE.PlaneGeometry(6.4, 4.8),
    std(0x2e3444, { map: rugTex, roughness: 1 })
  );
  rug.rotation.x = -Math.PI / 2;
  rug.position.set(1.2, 0.01, 0.9);
  rug.receiveShadow = true;
  room.add(rug);

  // --- Wall textures ---------------------------------------------------
  // Exposed brick (right wall): staggered courses, per-brick tone.
  const brickTex = makeCanvas(512, 512, (c, w, h) => {
    c.fillStyle = "#cbb9a4";
    c.fillRect(0, 0, w, h);
    let seed = 29;
    const rnd = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    const bw = 84, bh = 30;
    for (let row = 0; row * bh < h; row++) {
      const off = row % 2 ? -bw / 2 : 0;
      for (let x = off; x < w; x += bw) {
        const v = rnd() * 22 - 11;
        const warm = rnd() * 10;
        c.fillStyle = `rgb(${138 + v + warm},${74 + v * 0.7},${56 + v * 0.5})`;
        c.fillRect(x + 3, row * bh + 3, bw - 6, bh - 6);
        c.fillStyle = "rgba(255,220,190,.10)";
        c.fillRect(x + 3, row * bh + 3, bw - 6, 3);
        for (let s = 0; s < 26; s++) {
          c.fillStyle = rnd() > 0.5 ? "rgba(60,30,20,.12)" : "rgba(255,230,200,.08)";
          c.fillRect(x + rnd() * bw, row * bh + rnd() * bh, 1.6, 1.6);
        }
      }
    }
  });
  brickTex.wrapS = brickTex.wrapT = THREE.RepeatWrapping;
  brickTex.repeat.set(4, 1.6);
  // White subway tile (left wall): running bond, cream grout.
  const subwayTex = makeCanvas(512, 512, (c, w, h) => {
    c.fillStyle = "#d8d2c2";
    c.fillRect(0, 0, w, h);
    let seed = 43;
    const rnd = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    const tw = 96, th = 42;
    for (let row = 0; row * th < h; row++) {
      const off = row % 2 ? -tw / 2 : 0;
      for (let x = off; x < w; x += tw) {
        const v = rnd() * 8 - 4;
        c.fillStyle = `rgb(${242 + v},${237 + v},${226 + v})`;
        c.fillRect(x + 2.5, row * th + 2.5, tw - 5, th - 5);
        const grad = c.createLinearGradient(x, row * th, x, row * th + th);
        grad.addColorStop(0, "rgba(255,255,255,.28)");
        grad.addColorStop(1, "rgba(190,185,170,.10)");
        c.fillStyle = grad;
        c.fillRect(x + 2.5, row * th + 2.5, tw - 5, th - 5);
      }
    }
  });
  subwayTex.wrapS = subwayTex.wrapT = THREE.RepeatWrapping;
  subwayTex.repeat.set(4, 1.8);

  const steelMat = std(PALETTE.steel, { roughness: 0.45, metalness: 0.6 });
  const brickMat = std(PALETTE.brick, { map: brickTex, roughness: 0.95 });
  const tileMat = std(PALETTE.tile, { map: subwayTex, roughness: 0.55 });
  const creamMat = std(PALETTE.cream, { roughness: 0.95 });

  // Right wall: exposed brick. Left wall: subway tile. Front: the low
  // dollhouse curb in black steel, like a storefront bulkhead.
  room.add(box(WALL_T, WALL_H, ROOM_H, brickMat, HX + WALL_T / 2, WALL_H / 2, 0));
  room.add(box(WALL_T, WALL_H, ROOM_H, tileMat, -HX - WALL_T / 2, WALL_H / 2, 0));
  room.add(box(ROOM_W + 2 * WALL_T, 0.9, WALL_T, steelMat, 0, 0.45, HZ + WALL_T / 2));
  // Steel cap trim along the side walls + cream baseboards.
  room.add(box(WALL_T + 0.15, 0.18, ROOM_H, steelMat, -HX - WALL_T / 2, WALL_H + 0.09, 0));
  room.add(box(WALL_T + 0.15, 0.18, ROOM_H, steelMat, HX + WALL_T / 2, WALL_H + 0.09, 0));
  room.add(box(ROOM_W + 2 * WALL_T, 0.22, WALL_T + 0.12, steelMat, 0, 1.0, HZ + WALL_T / 2));
  room.add(box(0.1, 0.26, ROOM_H, creamMat, -HX + 0.05, 0.13, 0, false));
  room.add(box(0.1, 0.26, ROOM_H, brickMat, HX - 0.05, 0.13, 0, false));

  // --- Skyline backdrop + tall back windows ---------------------------
  // One seeded tower layout drives both the color map (pale towers)
  // and the emissive map (the window grid), so the lit windows land
  // exactly on the buildings after dark.
  const towers = [];
  {
    let seed = 97;
    const rnd = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    let tx = 6;
    while (tx < 1010) {
      const twd = 52 + rnd() * 74;
      const tht = 190 + rnd() * 330;
      towers.push({ x: tx, w: twd, h: tht, tone: rnd(), spire: rnd() > 0.78 });
      tx += twd + 8 + rnd() * 22;
    }
  }
  const skylineTex = makeCanvas(1024, 512, (c, w, h) => {
    c.clearRect(0, 0, w, h);
    for (const t of towers) {
      const v = Math.round(t.tone * 26);
      c.fillStyle = `rgb(${104 + v},${116 + v},${134 + v})`;
      c.fillRect(t.x, h - t.h, t.w, t.h);
      c.fillStyle = `rgb(${88 + v},${100 + v},${118 + v})`;
      c.fillRect(t.x, h - t.h, 6, t.h);
      if (t.spire) c.fillRect(t.x + t.w / 2 - 3, h - t.h - 34, 6, 34);
      // Daytime window shading: faint cool grid.
      c.fillStyle = "rgba(220,232,244,.20)";
      for (let wy = h - t.h + 12; wy < h - 14; wy += 17) {
        for (let wx = t.x + 8; wx < t.x + t.w - 8; wx += 13) {
          c.fillRect(wx, wy, 6, 8);
        }
      }
    }
  });
  const skylineGlowTex = makeCanvas(1024, 512, (c, w, h) => {
    c.fillStyle = "#000000";
    c.fillRect(0, 0, w, h);
    let seed = 131;
    const rnd = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    for (const t of towers) {
      for (let wy = h - t.h + 12; wy < h - 14; wy += 17) {
        for (let wx = t.x + 8; wx < t.x + t.w - 8; wx += 13) {
          const r = rnd();
          if (r < 0.42) continue; // dark window
          c.fillStyle = r < 0.86 ? "#ffc36b" : "#cfe4ff";
          c.fillRect(wx, wy, 6, 8);
        }
      }
      if (t.spire) {
        c.fillStyle = "#ff5a4e";
        c.fillRect(t.x + t.w / 2 - 2, h - t.h - 36, 4, 4);
      }
    }
  });
  const skyMat = new THREE.MeshBasicMaterial({ color: PALETTE.bg });
  const skyPlane = new THREE.Mesh(new THREE.PlaneGeometry(46, 15), skyMat);
  skyPlane.position.set(0, 5.4, -HZ - 7.5);
  scene.add(skyPlane);
  const skylineMat = new THREE.MeshStandardMaterial({
    color: 0xffffff, map: skylineTex, transparent: true,
    emissive: 0xffffff, emissiveMap: skylineGlowTex, emissiveIntensity: 0.12,
    roughness: 1,
  });
  const skyline = new THREE.Mesh(new THREE.PlaneGeometry(34, 9.4), skylineMat);
  skyline.position.set(0, 3.6, -HZ - 3.4);
  scene.add(skyline);

  // Back wall as a steel window wall: low bulkhead, header beam, and
  // black mullions between four tall panes. The room stays a room -
  // the skyline is the view out of it, not the scene itself.
  const paneMat = new THREE.MeshStandardMaterial({
    color: 0xdcecff, transparent: true, opacity: 0.16, roughness: 0.08,
    emissive: 0xbfd9ff, emissiveIntensity: 0.25, side: THREE.DoubleSide,
  });
  room.add(box(ROOM_W + 2 * WALL_T, 0.95, WALL_T, steelMat, 0, 0.475, -HZ - WALL_T / 2));
  room.add(box(ROOM_W + 2 * WALL_T, WALL_H - 3.85, WALL_T, steelMat, 0, (WALL_H + 3.85) / 2, -HZ - WALL_T / 2));
  room.add(box(ROOM_W + 2 * WALL_T, 0.16, WALL_T + 0.14, steelMat, 0, 3.9, -HZ - WALL_T / 2));
  const winXs = [-7.5, -2.5, 2.5, 7.5];
  for (const wx of winXs) {
    const pane = new THREE.Mesh(new THREE.PlaneGeometry(4.3, 2.95), paneMat);
    pane.position.set(wx, 2.42, -HZ - 0.28);
    room.add(pane);
  }
  for (let i = 0; i <= 4; i++) {
    const mx = -10 + i * 5;
    room.add(box(0.34, 2.95, 0.3, steelMat, mx, 2.42, -HZ - 0.2));
  }
  room.add(box(ROOM_W, 0.14, 0.26, steelMat, 0, 2.42, -HZ - 0.2, false));
  room.add(box(ROOM_W, 0.12, 0.26, steelMat, 0, 1.0, -HZ - 0.2, false));

  // --- Deli counter corner (back-left, against the tile wall) --------
  // White tile front, marble top, a glass display case with pastries,
  // a steel coffee urn, and a hand-lettered style menu board above.
  const marbleTex = makeCanvas(256, 128, (c, w, h) => {
    c.fillStyle = "#f7f2e8";
    c.fillRect(0, 0, w, h);
    let seed = 11;
    const rnd = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    for (let i = 0; i < 7; i++) {
      c.strokeStyle = `rgba(150,140,125,${0.1 + rnd() * 0.12})`;
      c.lineWidth = 1 + rnd() * 1.6;
      const y0 = rnd() * h;
      c.beginPath();
      c.moveTo(0, y0);
      c.bezierCurveTo(w * 0.3, y0 + rnd() * 22 - 11, w * 0.7, y0 + rnd() * 22 - 11, w, y0 + rnd() * 14 - 7);
      c.stroke();
    }
  });
  const marbleMat = std(0xffffff, { map: marbleTex, roughness: 0.32 });
  const deliGlowMat = new THREE.MeshStandardMaterial({
    color: 0xffe9c4, emissive: 0xffc98a, emissiveIntensity: 0.9, roughness: 0.5,
  });
  const deli = new THREE.Group();
  // Counter runs along the left wall, front facing into the room.
  const deliBody = box(1.15, 1.06, 4.6, tileMat, 0, 0.53, 0);
  deli.add(deliBody);
  deli.add(box(1.45, 0.1, 4.9, marbleMat, 0.06, 1.11, 0));
  deli.add(box(1.45, 0.09, 4.9, steelMat, 0, 0.045, 0, false));
  // Glass display case on the counter's front half.
  const caseGlass = new THREE.Mesh(
    new THREE.BoxGeometry(0.85, 0.52, 1.9),
    new THREE.MeshStandardMaterial({ color: 0xdcecff, transparent: true, opacity: 0.28, roughness: 0.1 })
  );
  caseGlass.position.set(0.08, 1.42, -1.1);
  deli.add(caseGlass);
  deli.add(box(0.9, 0.06, 1.95, steelMat, 0.08, 1.18, -1.1, false));
  const pastryMats = [std(0xd9a05e), std(0xb0764e), std(0xe8c88a)];
  for (let i = 0; i < 9; i++) {
    const p = new THREE.Mesh(new THREE.SphereGeometry(0.1, 8, 6), pastryMats[i % 3]);
    p.scale.y = 0.55;
    p.position.set(0.08 + (i % 2) * 0.3 - 0.15, 1.3 + Math.floor(i / 6) * 0.16, -1.72 + (i % 3) * 0.55 + Math.floor(i / 3) % 2 * 0.2);
    deli.add(p);
  }
  // Coffee urn + cup stack on the back half of the counter.
  const steelLight = std(0x9aa0a4, { metalness: 0.7, roughness: 0.35 });
  deli.add(cyl(0.21, 0.23, 0.62, steelLight, 0, 1.47, 1.35, 14));
  deli.add(cyl(0.05, 0.05, 0.1, steelMat, 0.2, 1.3, 1.35, 8));
  deli.add(box(0.3, 0.05, 0.3, steelMat, 0, 1.19, 1.35, false));
  for (let i = 0; i < 3; i++) {
    deli.add(cyl(0.085, 0.065, 0.09, std(0xfbf7ee), -0.1, 1.21 + i * 0.085, 0.55, 10));
  }
  // Small under-counter glow strip (the deli case light).
  const glowStrip = box(0.06, 0.07, 4.4, deliGlowMat, 0.62, 0.92, 0, false);
  deli.add(glowStrip);
  deli.position.set(-HX + 0.85, 0, -3.2);
  room.add(deli);
  // Round stools along the counter front.
  const stoolSeat = std(PALETTE.leather, { roughness: 0.7 });
  for (const sz of [-4.9, -3.7, -2.5, -1.3]) {
    const stool = new THREE.Group();
    stool.add(cyl(0.3, 0.3, 0.09, stoolSeat, 0, 0.78, 0, 14));
    stool.add(cyl(0.05, 0.05, 0.72, steelMat, 0, 0.38, 0, 8));
    stool.add(cyl(0.26, 0.28, 0.05, steelMat, 0, 0.03, 0, 14));
    stool.position.set(-HX + 2.05, 0, sz);
    room.add(stool);
  }
  // Menu board on the tile wall above the counter.
  const menuTex = makeCanvas(256, 340, (c, w, h) => {
    c.fillStyle = "#26221e";
    c.fillRect(0, 0, w, h);
    c.strokeStyle = "#c9a24a";
    c.lineWidth = 4;
    c.strokeRect(8, 8, w - 16, h - 16);
    c.fillStyle = "#f5eedd";
    c.font = "700 25px Georgia, serif";
    c.textAlign = "center";
    c.fillText("DELI MENU", w / 2, 46);
    c.strokeStyle = "rgba(201,162,39,.7)";
    c.lineWidth = 2;
    c.beginPath(); c.moveTo(38, 62); c.lineTo(w - 38, 62); c.stroke();
    c.fillStyle = "rgba(245,238,221,.6)";
    for (let y = 92; y < h - 28; y += 27) {
      const lw = w * (0.46 + ((y * 7) % 26) / 100);
      c.fillRect(30, y, lw, 5);
      c.fillRect(w - 62, y, 30, 5);
    }
  });
  const menuBoard = new THREE.Mesh(new THREE.PlaneGeometry(1.5, 2.0), std(0xffffff, { map: menuTex, roughness: 0.8 }));
  menuBoard.rotation.y = Math.PI / 2;
  menuBoard.position.set(-HX + 0.06, 2.9, -3.2);
  room.add(menuBoard);
  room.add(box(0.05, 2.12, 1.62, steelMat, -HX + 0.03, 2.9, -3.2, false));
  // Shelves with jars on the tile wall, front of the counter.
  const jarMats = [std(0xd9c9a8), std(0xb08d5f), std(0x9ab08a), std(0xc2704e)];
  for (let s = 0; s < 2; s++) {
    const sy = 2.2 + s * 0.72;
    room.add(box(0.42, 0.06, 1.7, steelMat, -HX + 0.24, sy, 1.6, false));
    for (let j = 0; j < 4; j++) {
      room.add(cyl(0.09, 0.09, 0.26, jarMats[(j + s) % 4], -HX + 0.24, sy + 0.16, 1.0 + j * 0.4, 8));
    }
  }

  // --- Leather banquettes along the brick wall ------------------------
  const leatherMat = std(PALETTE.leather, { roughness: 0.75 });
  const leatherDarkMat = std(PALETTE.leatherDark, { roughness: 0.85 });
  const woodMat = std(PALETTE.wood, { roughness: 0.7 });
  function banquette(x, z, w, rotY = 0) {
    const g = new THREE.Group();
    g.add(box(w, 0.48, 0.72, leatherDarkMat, 0, 0.24, 0));
    g.add(box(w, 0.2, 0.78, leatherMat, 0, 0.58, 0));
    g.add(box(w, 0.95, 0.24, leatherDarkMat, 0, 0.95, -0.3));
    // Tufted back cushion: three padded panels with seam lines.
    for (let i = 0; i < 3; i++) {
      const px = -w / 2 + (i + 0.5) * (w / 3);
      g.add(box(w / 3 - 0.1, 0.6, 0.14, leatherMat, px, 1.02, -0.18));
    }
    const n = Math.max(1, Math.round(w / 2.2));
    for (let i = 0; i < n; i++) {
      const tx = n === 1 ? 0 : -w / 2 + 1.1 + (i * (w - 2.2)) / (n - 1);
      const top = box(1.05, 0.08, 0.85, marbleMat, tx, 0.74, 1.05);
      g.add(top);
      g.add(box(0.12, 0.7, 0.12, steelMat, tx, 0.37, 1.05));
      const plate = cyl(0.16, 0.13, 0.035, std(0xfbf7ee, { roughness: 0.3 }), tx, 0.8, 1.0, 14);
      g.add(plate);
      g.add(chair(tx, 1.9, Math.PI));
    }
    g.position.set(x, 0, z);
    g.rotation.y = rotY;
    return g;
  }

  // Chairs: black steel frame, bentwood-look seat, leather pad.
  const chairSeatMat = std(0x9a6b42, { roughness: 0.75 });
  function chair(x, z, yaw) {
    const g = new THREE.Group();
    g.add(box(0.5, 0.06, 0.48, chairSeatMat, 0, 0.46, 0));
    g.add(box(0.44, 0.07, 0.42, leatherMat, 0, 0.52, 0));
    g.add(box(0.48, 0.5, 0.06, chairSeatMat, 0, 0.82, 0.24));
    g.add(box(0.4, 0.16, 0.05, leatherMat, 0, 0.86, 0.26));
    for (const [lx, lz] of [[-0.2, -0.19], [0.2, -0.19], [-0.2, 0.19], [0.2, 0.19]]) {
      g.add(cyl(0.028, 0.028, 0.46, steelMat, lx, 0.23, lz, 6));
    }
    g.position.set(x, 0, z);
    g.rotation.y = yaw;
    return g;
  }
  room.add(banquette(8.85, -2.2, 4.6, -Math.PI / 2));
  room.add(banquette(8.85, 3.2, 4.2, -Math.PI / 2));

  // Framed prints on the brick between the banquettes: simple skyline
  // line art on cream, steel frames. No logos, no text.
  const printTex = makeCanvas(256, 192, (c, w, h) => {
    c.fillStyle = "#f5eedd";
    c.fillRect(0, 0, w, h);
    c.fillStyle = "#3a3f4c";
    const blocks = [[18, 70, 34, 92], [60, 44, 28, 118], [96, 84, 40, 78], [144, 30, 30, 132], [182, 62, 36, 100], [224, 88, 22, 74]];
    for (const [bx, by, bw, bh] of blocks) c.fillRect(bx, by, bw, bh);
    c.fillStyle = "#f7b500";
    c.fillRect(150, 18, 18, 12);
    c.fillStyle = "rgba(58,63,76,.85)";
    c.fillRect(0, 162, w, 4);
  });
  for (const pz of [-4.9, 0.5, 5.6 - 6.2]) {
    const print = new THREE.Mesh(new THREE.PlaneGeometry(1.5, 1.1), std(0xffffff, { map: printTex, roughness: 0.9 }));
    print.rotation.y = -Math.PI / 2;
    print.position.set(HX - 0.04, 3.1, pz);
    room.add(print);
    room.add(box(0.05, 1.22, 1.62, steelMat, HX - 0.02, 3.1, pz, false));
  }
  // Sconce orbs on the brick wall (the light itself comes from the
  // point lights; these are just the warm glass globes).
  const lampMat = new THREE.MeshStandardMaterial({
    color: 0xffe9c4, emissive: 0xffc98a, emissiveIntensity: 1.2, roughness: 0.5,
  });
  for (const sz of [-4.4, 0.4, 5.2 - 6.2 + 4.8]) {
    const orb = new THREE.Mesh(new THREE.SphereGeometry(0.11, 12, 12), lampMat);
    orb.position.set(HX - 0.18, 2.6, sz);
    room.add(orb);
    room.add(box(0.16, 0.05, 0.05, steelMat, HX - 0.08, 2.6, sz, false));
  }

  // --- Cafe tables on the rug + by the windows ------------------------
  const tableTopMat = marbleMat;
  function roundTable(x, z, seats = 3, yawOff = 0) {
    const g = new THREE.Group();
    const top = cyl(0.82, 0.82, 0.07, tableTopMat, 0, 0.75, 0, 22);
    g.add(top);
    g.add(cyl(0.07, 0.1, 0.72, steelMat, 0, 0.37, 0, 10));
    g.add(cyl(0.3, 0.34, 0.05, steelMat, 0, 0.03, 0, 14));
    for (let i = 0; i < seats; i++) {
      const a = yawOff + (i / seats) * Math.PI * 2;
      const plate = cyl(0.16, 0.13, 0.035, std(0xfbf7ee, { roughness: 0.3 }), Math.cos(a) * 0.5, 0.8, Math.sin(a) * 0.5, 14);
      g.add(plate);
      const cup = cyl(0.05, 0.04, 0.09, std(0xfbf7ee, { roughness: 0.3 }), Math.cos(a) * 0.68, 0.83, Math.sin(a) * 0.68, 8);
      g.add(cup);
      const ch = chair(0, 0, -a - Math.PI / 2);
      ch.position.set(Math.cos(a) * 1.22, 0, Math.sin(a) * 1.22);
      g.add(ch);
    }
    // Centerpiece: small vase with a single bloom.
    g.add(cyl(0.06, 0.08, 0.16, std(0x8a9a7a), 0, 0.87, 0, 8));
    const bloom = new THREE.Mesh(new THREE.SphereGeometry(0.1, 8, 8), std(0xe8b7c2));
    bloom.position.y = 1.0;
    bloom.castShadow = true;
    g.add(bloom);
    g.position.set(x, 0, z);
    return g;
  }
  room.add(roundTable(-1.6, 0.6, 3, 0.5));
  room.add(roundTable(3.6, 1.4, 3, 0.2));
  room.add(roundTable(0.6, -3.4, 2, 0.9));
  room.add(roundTable(-5.2, 3.6, 3, 1.2));

  // --- The taxi-yellow bench -------------------------------------------
  // The one loud accent: a long yellow bench under the windows, black
  // steel legs, a checker-stripe cushion edge - a nod to a cab, kept
  // tasteful. A small table lamp with a yellow shade sits beside it.
  const taxiMat = std(PALETTE.taxi, { roughness: 0.55 });
  const checkerTex = makeCanvas(256, 32, (c, w, h) => {
    const s = 16;
    for (let y = 0; y < h / s; y++) {
      for (let x = 0; x < w / s; x++) {
        c.fillStyle = (x + y) % 2 ? "#1c1c1e" : "#f5eedd";
        c.fillRect(x * s, y * s, s, s);
      }
    }
  });
  checkerTex.wrapS = THREE.RepeatWrapping;
  checkerTex.repeat.set(6, 1);
  const taxiBench = new THREE.Group();
  taxiBench.add(box(4.6, 0.34, 0.95, std(0x2a2118, { roughness: 0.8 }), 0, 0.22, 0));
  taxiBench.add(box(4.6, 0.2, 1.0, taxiMat, 0, 0.49, 0));
  taxiBench.add(box(4.62, 0.13, 1.02, std(0xffffff, { map: checkerTex, roughness: 0.8 }), 0, 0.36, 0, false));
  taxiBench.add(box(4.6, 0.62, 0.22, taxiMat, 0, 0.92, -0.42));
  for (const lx of [-2.05, 2.05]) {
    taxiBench.add(box(0.1, 0.14, 0.8, steelMat, lx, 0.07, 0, false));
  }
  taxiBench.position.set(1.8, 0, -5.15);
  room.add(taxiBench);
  // Yellow-shaded table lamp on a small side table by the bench.
  const sideTable = new THREE.Group();
  sideTable.add(cyl(0.34, 0.34, 0.06, marbleMat, 0, 0.62, 0, 16));
  sideTable.add(cyl(0.05, 0.07, 0.6, steelMat, 0, 0.31, 0, 8));
  sideTable.add(cyl(0.05, 0.09, 0.3, steelMat, 0, 0.8, 0, 8));
  const shade = new THREE.Mesh(new THREE.CylinderGeometry(0.19, 0.26, 0.26, 14, 1, true), new THREE.MeshStandardMaterial({
    color: 0xf7b500, emissive: 0xffb84d, emissiveIntensity: 0.7, roughness: 0.8, side: THREE.DoubleSide,
  }));
  shade.position.y = 1.05;
  shade.castShadow = true;
  sideTable.add(shade);
  sideTable.position.set(4.6, 0, -5.2);
  room.add(sideTable);
  // Books stacked on the side table.
  room.add(box(0.34, 0.06, 0.26, std(0x7a3038), 4.45, 0.68, -5.05));
  room.add(box(0.3, 0.05, 0.23, std(0x2e4a5a), 4.47, 0.735, -5.04));

  // Potted plants in the front corners - a little green against the
  // steel curb, accurate scale (a plant in a pot, not a tree).
  function pottedPlant(x, z, s = 1) {
    const g = new THREE.Group();
    g.add(cyl(0.3 * s, 0.23 * s, 0.5 * s, std(0x3a3f4c, { roughness: 0.8 }), 0, 0.25 * s, 0, 12));
    g.add(cyl(0.05 * s, 0.07 * s, 0.8 * s, std(0x6b4a2e), 0, 0.85 * s, 0, 8));
    const leafMatsP = [std(0x4e7a4e), std(0x5e8a5a), std(0x3e6a42)];
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      const leaf = new THREE.Mesh(new THREE.SphereGeometry(0.4 * s, 8, 6), leafMatsP[i % 3]);
      leaf.scale.set(1.3, 0.5, 0.7);
      leaf.position.set(Math.cos(a) * 0.38 * s, (1.35 + (i % 2) * 0.14) * s, Math.sin(a) * 0.38 * s);
      leaf.rotation.y = -a;
      leaf.castShadow = true;
      g.add(leaf);
    }
    g.position.set(x, 0, z);
    return g;
  }
  room.add(pottedPlant(-9.1, 5.3, 1.1));
  room.add(pottedPlant(9.1, 5.3, 1.0));
  room.add(pottedPlant(-9.1, -5.3, 0.9));
  room.add(pottedPlant(6.9, 5.5, 0.75));

  // --- Avatars ---------------------------------------------------------
  // Little Muse avatars, identical in style to the cafe and lobby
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
  // drops the focus ring, eases the camera to the spot, and reports
  // through opts.onFloor when the caller supplied one.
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
      for (const pl of poolLights) pl.intensity = poolBase * fl;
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
