// random3d.js - isometric 3D view for the Random room (Three.js, vendored).
// A playful eclectic lounge for serendipity: mismatched-but-charming
// furniture vignettes (a beanbag corner, a giant die on a playing-card
// rug, a telescope by the window, a popcorn cart, a jukebox, a
// board-game table) on color-blocked walls. Curated-fun, not chaotic:
// every vignette gets its own patch of floor and the palette stays on
// three accents (mustard, teal, coral) over a warm neutral base.
// Fixed dollhouse camera, procedural furniture only, little Muse
// avatar characters - the same pattern and quality bar as plaza3d.js
// and lobby3d.js. Server world (1000x620, y-down) maps to floor
// units: 1 unit = 50px.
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

// Playful palette: warm neutral base, three cheerful accents. Material
// colors never change; the scene's light and dark come from the time
// of day (plazaTimeOfDay), never from the UI theme - the light/dark
// switcher in the page chrome restyles only the UI, not the 3D scene.
const PALETTE = {
  bg: 0xefe4cf,
  floor: 0xe9dcc2, wall: 0xf3ead6, trim: 0x8a6a48,
  mustard: 0xe0a92e, teal: 0x2a9d8f, coral: 0xef6f5c,
  ink: 0x3a3230, cream: 0xfbf5e6,
};

const COMMONS_TZ = "America/Los_Angeles";
const COMMONS_FMT = new Intl.DateTimeFormat("en-US", {
  timeZone: COMMONS_TZ, hourCycle: "h23",
  hour: "2-digit", minute: "2-digit", second: "2-digit",
});

export function createRandomView(container, opts = {}) {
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
  renderer.toneMappingExposure = 1.12;
  renderer.domElement.className = "p3d-canvas";
  container.appendChild(renderer.domElement);

  const labelsEl = document.createElement("div");
  labelsEl.className = "p3d-labels";
  container.appendChild(labelsEl);

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(PALETTE.bg);

  // Perspective dollhouse camera, same as the cafe and lobby views: a
  // mild lens from the front, raised and nudged right of center, so
  // the side walls read in perspective like a photo of a real room.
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
  // warm pools over the main vignettes (invisible sources, no hanging
  // fixtures) that burn a little brighter after dark.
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
  const poolLights = [];
  for (const [lx, lz] of [[-7.6, 4.2], [0, 0.4], [7.8, 4.4], [8.6, -1.6]]) {
    const pl = new THREE.PointLight(0xffc98a, 12, 13, 1.8);
    pl.position.set(lx, 3.4, lz);
    scene.add(pl);
    poolLights.push(pl);
  }

  // Gentle bloom, same vendored passes as the cafe and lobby views;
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
    // Window panes glow by day; the jukebox arch, the lamp shade and
    // the popcorn sign do the opposite and come up after dark.
    paneMat.emissiveIntensity = st.paneInt;
    const glow = 0.7 + 0.9 * (1 - st.dayFactor);
    jukeGlowMat.emissiveIntensity = glow;
    lampGlowMat.emissiveIntensity = glow;
    signGlowMat.emissiveIntensity = 0.55 + 0.65 * (1 - st.dayFactor);
  }

  const room = new THREE.Group();
  scene.add(room);

  // Floor: warm pale-oak planks from a procedural canvas texture -
  // per-plank tone variation, grain streaks, staggered joints.
  const floorTex = makeCanvas(1024, 640, (c, w, h) => {
    c.fillStyle = "#c9ab7d";
    c.fillRect(0, 0, w, h);
    let seed = 13;
    const rnd = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    const ph = 64;
    for (let row = 0; row < h / ph; row++) {
      let x = -Math.floor(rnd() * 200);
      while (x < w) {
        const pw = 260 + rnd() * 200;
        const v = rnd() * 16 - 8;
        c.fillStyle = `rgb(${233 + v},${214 + v},${178 + v - 6})`;
        c.fillRect(x + 2, row * ph + 2, pw - 4, ph - 4);
        c.strokeStyle = "rgba(150,115,70,.20)";
        c.lineWidth = 1.1;
        for (let gn = 0; gn < 4; gn++) {
          const gy = row * ph + 8 + rnd() * (ph - 16);
          c.beginPath();
          c.moveTo(x + 6, gy);
          c.bezierCurveTo(x + pw * 0.3, gy + rnd() * 5 - 2.5, x + pw * 0.7, gy + rnd() * 5 - 2.5, x + pw - 6, gy + rnd() * 4 - 2);
          c.stroke();
        }
        x += pw;
      }
    }
  });
  floorTex.wrapS = floorTex.wrapT = THREE.RepeatWrapping;
  floorTex.repeat.set(2, 1.25);
  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(ROOM_W, ROOM_H),
    std(PALETTE.floor, { map: floorTex, roughness: 0.8 })
  );
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;
  room.add(floor);
  // Ground skirt under the dollhouse cutout.
  const skirt = box(ROOM_W + 3, 0.8, ROOM_H + 3, std(0x8a6f4d), 0, -0.42, 0, false);
  skirt.receiveShadow = true;
  room.add(skirt);

  // Playing-card motif rug in the middle of the room: a cream field,
  // a coral stitched border, and three fanned cards (ace of hearts,
  // ace of diamonds, ace of spades) drawn as shapes, not text glyphs.
  const rugTex = makeCanvas(1024, 640, (c, w, h) => {
    c.fillStyle = "#f3e8d2";
    c.fillRect(0, 0, w, h);
    // Woven speckle across the field.
    let seed = 29;
    const rnd = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    for (let s = 0; s < 5200; s++) {
      c.fillStyle = rnd() > 0.5 ? "rgba(190,160,115,.12)" : "rgba(255,252,244,.13)";
      c.fillRect(rnd() * w, rnd() * h, 2, 2);
    }
    function suit(cx, cy, s, kind, color) {
      c.fillStyle = color;
      c.beginPath();
      if (kind === "diamond") {
        c.moveTo(cx, cy - s);
        c.lineTo(cx + s * 0.68, cy);
        c.lineTo(cx, cy + s);
        c.lineTo(cx - s * 0.68, cy);
        c.closePath();
      } else if (kind === "heart") {
        c.moveTo(cx, cy + s * 0.85);
        c.bezierCurveTo(cx - s * 1.25, cy, cx - s * 0.7, cy - s, cx, cy - s * 0.35);
        c.bezierCurveTo(cx + s * 0.7, cy - s, cx + s * 1.25, cy, cx, cy + s * 0.85);
      } else {
        // Spade: an upside-down heart with a stem.
        c.moveTo(cx, cy - s * 0.9);
        c.bezierCurveTo(cx - s * 1.2, cy + s * 0.1, cx - s * 0.65, cy + s * 0.75, cx - s * 0.16, cy + s * 0.5);
        c.lineTo(cx - s * 0.3, cy + s);
        c.lineTo(cx + s * 0.3, cy + s);
        c.lineTo(cx + s * 0.16, cy + s * 0.5);
        c.bezierCurveTo(cx + s * 0.65, cy + s * 0.75, cx + s * 1.2, cy + s * 0.1, cx, cy - s * 0.9);
      }
      c.fill();
    }
    function card(cx, cy, cw, chh, rot, kind, color) {
      c.save();
      c.translate(cx, cy);
      c.rotate(rot);
      c.fillStyle = "rgba(90,70,50,.18)";
      c.beginPath(); c.roundRect(-cw / 2 + 7, -chh / 2 + 9, cw, chh, 26); c.fill();
      c.fillStyle = "#fffdf6";
      c.beginPath(); c.roundRect(-cw / 2, -chh / 2, cw, chh, 26); c.fill();
      c.strokeStyle = "rgba(120,95,60,.35)";
      c.lineWidth = 3;
      c.beginPath(); c.roundRect(-cw / 2, -chh / 2, cw, chh, 26); c.stroke();
      c.fillStyle = color;
      c.font = "700 74px Georgia, serif";
      c.textAlign = "center";
      c.fillText("A", -cw / 2 + 52, -chh / 2 + 76);
      suit(-cw / 2 + 52, -chh / 2 + 122, 24, kind, color);
      suit(0, 6, 74, kind, color);
      c.restore();
    }
    card(w * 0.36, h * 0.52, 250, 350, -0.16, "heart", "#d84a3a");
    card(w * 0.52, h * 0.48, 250, 350, 0.02, "spade", "#33302c");
    card(w * 0.68, h * 0.52, 250, 350, 0.17, "diamond", "#d84a3a");
    // Stitched borders.
    c.strokeStyle = "#ef6f5c";
    c.lineWidth = 14;
    c.strokeRect(18, 18, w - 36, h - 36);
    c.strokeStyle = "rgba(42,157,143,.75)";
    c.lineWidth = 4;
    c.setLineDash([16, 10]);
    c.strokeRect(48, 48, w - 96, h - 96);
    c.setLineDash([]);
  });
  const rug = new THREE.Mesh(
    new THREE.PlaneGeometry(8.2, 5.1),
    std(0xffffff, { map: rugTex, roughness: 1 })
  );
  rug.rotation.x = -Math.PI / 2;
  rug.position.set(0, 0.01, 0.7);
  rug.receiveShadow = true;
  room.add(rug);

  // Walls: warm plaster base, then color-blocked panels on the back
  // wall - mustard, teal, coral - with trim caps and baseboards.
  const plasterTex = makeCanvas(512, 512, (c, w, h) => {
    c.fillStyle = "#f6f1e7";
    c.fillRect(0, 0, w, h);
    let seed = 37;
    const rnd = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    for (let i = 0; i < 90; i++) {
      const x = rnd() * w, y = rnd() * h, r = 30 + rnd() * 90;
      const grad = c.createRadialGradient(x, y, 0, x, y, r);
      const tone = rnd() > 0.5 ? "214,198,170" : "255,252,246";
      grad.addColorStop(0, `rgba(${tone},.10)`);
      grad.addColorStop(1, `rgba(${tone},0)`);
      c.fillStyle = grad;
      c.beginPath(); c.arc(x, y, r, 0, 7); c.fill();
    }
    for (let s = 0; s < 2600; s++) {
      c.fillStyle = rnd() > 0.5 ? "rgba(170,150,120,.05)" : "rgba(255,255,255,.06)";
      c.fillRect(rnd() * w, rnd() * h, 1.5, 1.5);
    }
  });
  plasterTex.wrapS = plasterTex.wrapT = THREE.RepeatWrapping;
  plasterTex.repeat.set(3, 1);
  const wallMat = std(PALETTE.wall, { map: plasterTex, roughness: 0.95 });
  const trimMat = std(PALETTE.trim, { roughness: 0.8 });
  room.add(box(ROOM_W + 2 * WALL_T, WALL_H, WALL_T, wallMat, 0, WALL_H / 2, -HZ - WALL_T / 2));
  room.add(box(WALL_T, WALL_H, ROOM_H, wallMat, -HX - WALL_T / 2, WALL_H / 2, 0));
  room.add(box(WALL_T, WALL_H, ROOM_H, wallMat, HX + WALL_T / 2, WALL_H / 2, 0));
  const curb = box(ROOM_W + 2 * WALL_T, 0.9, WALL_T, std(0xd9c3a3), 0, 0.45, HZ + WALL_T / 2);
  room.add(curb);
  room.add(box(ROOM_W + 2 * WALL_T, 0.18, WALL_T + 0.15, trimMat, 0, WALL_H + 0.09, -HZ - WALL_T / 2));
  room.add(box(WALL_T + 0.15, 0.18, ROOM_H, trimMat, -HX - WALL_T / 2, WALL_H + 0.09, 0));
  room.add(box(WALL_T + 0.15, 0.18, ROOM_H, trimMat, HX + WALL_T / 2, WALL_H + 0.09, 0));
  room.add(box(ROOM_W + 2 * WALL_T, 0.22, WALL_T + 0.12, trimMat, 0, 1.0, HZ + WALL_T / 2));
  room.add(box(ROOM_W, 0.22, 0.1, trimMat, 0, 0.11, -HZ + 0.05, false));
  // The color blocks themselves: three flat panels with a thin cream
  // reveal between them, like painted plaster in a boutique hotel.
  const blockMats = [std(PALETTE.mustard, { roughness: 0.95 }), std(PALETTE.teal, { roughness: 0.95 }), std(PALETTE.coral, { roughness: 0.95 })];
  [-6.72, 0, 6.72].forEach((bx, i) => {
    const panel = new THREE.Mesh(new THREE.PlaneGeometry(6.45, WALL_H - 0.35), blockMats[i]);
    panel.position.set(bx, WALL_H / 2, -HZ + 0.03);
    panel.receiveShadow = true;
    room.add(panel);
  });
  // Side-wall wainscot bands keep the accents going around the room.
  room.add(box(0.06, 1.05, ROOM_H, blockMats[1], -HX + 0.03, 0.53, 0, false));
  room.add(box(0.06, 1.05, ROOM_H, blockMats[0], HX - 0.03, 0.53, 0, false));

  // Bunting across the back wall: a sagging string with triangular
  // flags cycling the three accents - a party touch, kept tidy.
  const flagGeo = (() => {
    const s = new THREE.Shape();
    s.moveTo(-0.21, 0);
    s.lineTo(0.21, 0);
    s.lineTo(0, -0.42);
    s.closePath();
    return new THREE.ShapeGeometry(s);
  })();
  const flagMats = blockMats.map((m) => std(m.color.getHex(), { roughness: 0.95, side: THREE.DoubleSide }));
  function bunting(x0, x1, y, z, sag = 0.42) {
    const n = Math.max(6, Math.round((x1 - x0) / 0.46));
    for (let i = 0; i <= n; i++) {
      const k = i / n;
      const x = x0 + (x1 - x0) * k;
      const yy = y - Math.sin(k * Math.PI) * sag;
      const flag = new THREE.Mesh(flagGeo, flagMats[i % 3]);
      flag.position.set(x, yy, z);
      flag.rotation.z = Math.cos(k * Math.PI) * 0.18;
      flag.castShadow = true;
      room.add(flag);
    }
  }
  bunting(-HX + 0.7, -1.4, WALL_H - 0.45, -HZ + 0.22);
  bunting(1.4, HX - 0.7, WALL_H - 0.45, -HZ + 0.22);

  // Soft radial glow texture for the pools of sun on the floor.
  const glowTex = makeCanvas(128, 128, (c, w, h) => {
    const g = c.createRadialGradient(64, 64, 4, 64, 64, 62);
    g.addColorStop(0, "rgba(255,226,174,0.85)");
    g.addColorStop(0.55, "rgba(255,226,174,0.32)");
    g.addColorStop(1, "rgba(255,226,174,0)");
    c.fillStyle = g;
    c.fillRect(0, 0, w, h);
  });

  // Windows on the left wall: warm glowing panes with muntins (the
  // telescope below stands by the front one).
  const paneMat = new THREE.MeshStandardMaterial({
    color: 0xfff6e2, emissive: 0xffedb8, emissiveIntensity: 1.15, roughness: 0.4,
  });
  const winShape = new THREE.Shape();
  winShape.moveTo(-0.85, -1.2);
  winShape.lineTo(0.85, -1.2);
  winShape.lineTo(0.85, 0.35);
  winShape.absarc(0, 0.35, 0.85, 0, Math.PI, false);
  winShape.lineTo(-0.85, -1.2);
  const winGeo = new THREE.ShapeGeometry(winShape, 20);
  for (const wz of [-3.2, 2.6]) {
    const g = new THREE.Group();
    const pane = new THREE.Mesh(winGeo, paneMat);
    pane.rotation.y = Math.PI / 2;
    pane.position.y = 2.3;
    g.add(pane);
    g.add(box(0.12, 1.6, 0.14, trimMat, 0, 1.85, -0.92));
    g.add(box(0.12, 1.6, 0.14, trimMat, 0, 1.85, 0.92));
    const archTrim = new THREE.Mesh(new THREE.TorusGeometry(0.88, 0.08, 8, 22, Math.PI), trimMat);
    archTrim.rotation.y = Math.PI / 2;
    archTrim.position.set(0, 2.65, 0);
    archTrim.castShadow = true;
    g.add(archTrim);
    g.add(box(0.12, 0.14, 1.98, trimMat, 0, 1.03, 0));
    g.add(box(0.1, 2.4, 0.07, trimMat, 0, 2.3, 0));
    g.add(box(0.1, 0.07, 1.7, trimMat, 0, 2.3, 0));
    g.position.set(-HX + 0.04, 0, wz);
    room.add(g);
    const patch = new THREE.Mesh(
      new THREE.PlaneGeometry(3.4, 2.4),
      new THREE.MeshBasicMaterial({ map: glowTex, transparent: true, opacity: 0.5, depthWrite: false })
    );
    patch.rotation.x = -Math.PI / 2;
    patch.rotation.z = 0.25;
    patch.position.set(-HX + 2.2, 0.015, wz + 0.5);
    room.add(patch);
  }

  // Round window on the teal center block: a porthole onto the sky,
  // ringed in brass-toned trim, with a tiny star chart framed beside it.
  const brassMat = std(0xc9a24a, { metalness: 0.8, roughness: 0.35 });
  {
    const ring = new THREE.Mesh(new THREE.TorusGeometry(0.85, 0.09, 10, 28), brassMat);
    ring.position.set(0, 2.75, -HZ + 0.1);
    ring.castShadow = true;
    room.add(ring);
    const disc = new THREE.Mesh(new THREE.CircleGeometry(0.85, 28), paneMat);
    disc.position.set(0, 2.75, -HZ + 0.06);
    room.add(disc);
    room.add(box(0.07, 1.6, 0.05, brassMat, 0, 2.75, -HZ + 0.08, false));
    room.add(box(1.6, 0.07, 0.05, brassMat, 0, 2.75, -HZ + 0.08, false));
    const chartTex = makeCanvas(256, 192, (c, w, h) => {
      c.fillStyle = "#274b63";
      c.fillRect(0, 0, w, h);
      let seed = 53;
      const rnd = () => {
        seed = (seed * 16807) % 2147483647;
        return seed / 2147483647;
      };
      c.fillStyle = "#f5edd6";
      for (let s = 0; s < 70; s++) {
        const r = rnd() * 1.8 + 0.6;
        c.beginPath(); c.arc(rnd() * w, rnd() * h, r, 0, 7); c.fill();
      }
      c.strokeStyle = "rgba(245,237,214,.65)";
      c.lineWidth = 1.6;
      c.beginPath();
      const pts = [[40, 140], [80, 96], [128, 110], [168, 62], [214, 78]];
      pts.forEach(([px, py], i) => (i ? c.lineTo(px, py) : c.moveTo(px, py)));
      c.stroke();
      for (const [px, py] of pts) {
        c.beginPath(); c.arc(px, py, 4, 0, 7); c.fill();
      }
    });
    const chart = new THREE.Mesh(new THREE.PlaneGeometry(1.15, 0.86), std(0xffffff, { map: chartTex, roughness: 0.85 }));
    chart.position.set(1.85, 2.6, -HZ + 0.07);
    room.add(chart);
    room.add(box(1.27, 0.98, 0.04, trimMat, 1.85, 2.6, -HZ + 0.04, false));
  }

  // --- Vignette: sofa nook against the mustard block ------------------
  // A teal two-seat sofa, one coral armchair (they do not match, that
  // is the point), a low oval coffee table and a small stack of books.
  const sofaMat = std(PALETTE.teal, { roughness: 1 });
  const chairMatA = std(PALETTE.coral, { roughness: 1 });
  const woodMat = std(0x9a7248, { roughness: 0.75 });
  function sofa(x, z, rotY) {
    const g = new THREE.Group();
    g.add(box(2.3, 0.5, 0.95, sofaMat, 0, 0.32, 0));
    g.add(box(2.3, 0.75, 0.24, sofaMat, 0, 0.82, -0.38));
    g.add(box(0.26, 0.35, 0.9, sofaMat, -1.05, 0.72, 0));
    g.add(box(0.26, 0.35, 0.9, sofaMat, 1.05, 0.72, 0));
    g.add(box(0.95, 0.16, 0.8, std(0x35ada0, { roughness: 1 }), -0.55, 0.63, 0.02));
    g.add(box(0.95, 0.16, 0.8, std(0x35ada0, { roughness: 1 }), 0.55, 0.63, 0.02));
    const throwPillow = box(0.42, 0.42, 0.14, std(PALETTE.mustard, { roughness: 1 }), -0.78, 0.82, -0.18);
    throwPillow.rotation.z = 0.2;
    g.add(throwPillow);
    for (const [lx, lz] of [[-1.0, -0.38], [1.0, -0.38], [-1.0, 0.38], [1.0, 0.38]]) {
      g.add(cyl(0.035, 0.035, 0.14, woodMat, lx, 0.07, lz, 6));
    }
    g.position.set(x, 0, z);
    g.rotation.y = rotY;
    return g;
  }
  function armchair(x, z, rotY, mat) {
    const g = new THREE.Group();
    g.add(box(0.95, 0.45, 0.85, mat, 0, 0.3, 0));
    g.add(box(0.95, 0.7, 0.22, mat, 0, 0.75, -0.34));
    g.add(box(0.2, 0.3, 0.8, mat, -0.42, 0.62, 0));
    g.add(box(0.2, 0.3, 0.8, mat, 0.42, 0.62, 0));
    const cushionMatA = mat === chairMatA ? std(0xf08a76, { roughness: 1 }) : std(PALETTE.mustard, { roughness: 1 });
    g.add(box(0.72, 0.14, 0.66, cushionMatA, 0, 0.56, 0.03));
    for (const [lx, lz] of [[-0.38, -0.32], [0.38, -0.32], [-0.38, 0.32], [0.38, 0.32]]) {
      g.add(cyl(0.03, 0.03, 0.12, woodMat, lx, 0.06, lz, 6));
    }
    g.position.set(x, 0, z);
    g.rotation.y = rotY;
    return g;
  }
  room.add(sofa(-6.3, -5.0, 0));
  room.add(armchair(-4.35, -4.55, -0.7, chairMatA));
  {
    // Oval coffee table in front of the sofa, with a book stack.
    const top = cyl(0.62, 0.62, 0.07, woodMat, -6.3, 0.42, -3.75, 24);
    top.scale.z = 0.68;
    room.add(top);
    room.add(cyl(0.05, 0.07, 0.4, woodMat, -6.3, 0.2, -3.75, 8));
    const bookCols = [PALETTE.coral, PALETTE.teal, PALETTE.mustard];
    bookCols.forEach((bc, i) => {
      const b = box(0.4 - i * 0.04, 0.055, 0.3, std(bc, { roughness: 0.85 }), -6.5 + i * 0.02, 0.49 + i * 0.057, -3.8);
      b.rotation.y = i * 0.22;
      room.add(b);
    });
    room.add(cyl(0.07, 0.055, 0.12, std(0xfbf7ee, { roughness: 0.4 }), -6.0, 0.52, -3.62, 10));
  }

  // --- Vignette: bookshelf on the coral block --------------------------
  {
    const g = new THREE.Group();
    const frame = std(0x7a5636, { roughness: 0.8 });
    g.add(box(2.2, 2.5, 0.34, frame, 0, 1.25, 0));
    const shelfCols = [PALETTE.mustard, PALETTE.teal, PALETTE.coral, 0xf3ead6, 0x5b7fa6, 0x7fae72];
    let seed = 61;
    const rnd = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    for (let s = 0; s < 3; s++) {
      const sy = 0.42 + s * 0.78;
      g.add(box(2.0, 0.06, 0.3, std(0x8a6540, { roughness: 0.8 }), 0, sy, 0.03, false));
      let bx = -0.92;
      while (bx < 0.75) {
        const bw = 0.09 + rnd() * 0.07;
        const bh = 0.42 + rnd() * 0.2;
        if (rnd() > 0.16) {
          g.add(box(bw, bh, 0.2, std(shelfCols[Math.floor(rnd() * shelfCols.length)], { roughness: 0.9 }), bx + bw / 2, sy + 0.03 + bh / 2, 0.03, false));
        }
        bx += bw + 0.015;
      }
    }
    // A tiny potted plant rides the top shelf.
    g.add(cyl(0.07, 0.055, 0.12, std(0xb4653f), 0.78, 2.32, 0.03, 8));
    for (let lf = 0; lf < 3; lf++) {
      const leaf = new THREE.Mesh(new THREE.SphereGeometry(0.1, 8, 6), std(0x5fa06a));
      leaf.position.set(0.78 + (lf - 1) * 0.07, 2.46 + (lf % 2) * 0.04, 0.03 + (lf - 1) * 0.06);
      leaf.castShadow = true;
      g.add(leaf);
    }
    g.position.set(6.6, 0, -HZ + 0.24);
    room.add(g);
  }

  // --- Vignette: the giant die -----------------------------------------
  // A plush-scale die (about knee height on a person, huge for a muse)
  // resting at a jaunty angle by the bookshelf, with a smaller friend.
  function dieFaceTex(pips) {
    return makeCanvas(256, 256, (c, w, h) => {
      c.fillStyle = "#fffdf6";
      c.fillRect(0, 0, w, h);
      c.fillStyle = "#33302c";
      const spots = {
        1: [[0.5, 0.5]],
        2: [[0.28, 0.28], [0.72, 0.72]],
        3: [[0.26, 0.26], [0.5, 0.5], [0.74, 0.74]],
        4: [[0.28, 0.28], [0.72, 0.28], [0.28, 0.72], [0.72, 0.72]],
        5: [[0.26, 0.26], [0.74, 0.26], [0.5, 0.5], [0.26, 0.74], [0.74, 0.74]],
        6: [[0.28, 0.22], [0.72, 0.22], [0.28, 0.5], [0.72, 0.5], [0.28, 0.78], [0.72, 0.78]],
      }[pips];
      for (const [px, py] of spots) {
        c.beginPath(); c.arc(px * w, py * h, 26, 0, 7); c.fill();
      }
    });
  }
  function giantDie(x, z, s, rotY) {
    const mats = [3, 4, 1, 6, 2, 5].map((n) => std(0xffffff, { map: dieFaceTex(n), roughness: 0.5 }));
    const m = new THREE.Mesh(new THREE.BoxGeometry(s, s, s), mats);
    m.position.set(x, s / 2 + 0.01, z);
    m.rotation.y = rotY;
    m.castShadow = true;
    m.receiveShadow = true;
    room.add(m);
    return m;
  }
  giantDie(8.55, -4.35, 1.55, 0.45);
  giantDie(6.95, -3.35, 0.8, -0.3);

  // --- Vignette: board-game table at the center of the rug --------------
  {
    const g = new THREE.Group();
    const checkerTex = makeCanvas(512, 512, (c, w, h) => {
      const n = 8, cell = w / n;
      for (let y = 0; y < n; y++) {
        for (let x = 0; x < n; x++) {
          c.fillStyle = (x + y) % 2 ? "#3a3230" : "#f3ead6";
          c.fillRect(x * cell, y * cell, cell, cell);
        }
      }
      c.strokeStyle = "#8a6a48";
      c.lineWidth = 18;
      c.strokeRect(0, 0, w, h);
    });
    const top = box(1.7, 0.09, 1.7, std(0xffffff, { map: checkerTex, roughness: 0.6 }), 0, 0.74, 0);
    g.add(top);
    g.add(box(1.86, 0.07, 1.86, woodMat, 0, 0.68, 0));
    for (const [lx, lz] of [[-0.72, -0.72], [0.72, -0.72], [-0.72, 0.72], [0.72, 0.72]]) {
      g.add(box(0.11, 0.68, 0.11, woodMat, lx, 0.34, lz));
    }
    // Game pieces mid-game: two little stacks of checkers.
    const pieceCols = [std(PALETTE.coral, { roughness: 0.5 }), std(PALETTE.ink, { roughness: 0.5 })];
    const pieceSpots = [
      [-0.55, -0.35, 0], [-0.18, -0.55, 0], [0.35, -0.18, 0], [-0.35, 0.18, 0],
      [0.55, 0.35, 1], [0.18, 0.55, 1], [-0.55, 0.55, 1], [0.55, -0.55, 1],
    ];
    for (const [px, pz, ci] of pieceSpots) {
      g.add(cyl(0.085, 0.085, 0.045, pieceCols[ci], px, 0.81, pz, 14));
    }
    g.add(cyl(0.085, 0.085, 0.045, pieceCols[0], 0.35, 0.855, -0.18, 14));
    // Four mismatched stools around the table.
    const stoolCols = [PALETTE.mustard, PALETTE.teal, PALETTE.coral, PALETTE.teal];
    [[0, -1.35, 0], [0, 1.35, 1], [-1.35, 0, 2], [1.35, 0, 3]].forEach(([sx, sz, ci]) => {
      const sg = new THREE.Group();
      sg.add(cyl(0.3, 0.3, 0.09, std(stoolCols[ci], { roughness: 0.9 }), 0, 0.48, 0, 16));
      sg.add(cyl(0.05, 0.07, 0.44, woodMat, 0, 0.22, 0, 8));
      sg.add(cyl(0.24, 0.26, 0.05, woodMat, 0, 0.03, 0, 14));
      sg.position.set(sx, 0, sz);
      g.add(sg);
    });
    g.position.set(0, 0, 0.7);
    room.add(g);
  }

  // --- Vignette: beanbag corner, front-left ------------------------------
  // Squashed spheres with a soft dimple, a round braided rug under
  // them, and an arched floor lamp leaning over the pile.
  const lampGlowMat = new THREE.MeshStandardMaterial({
    color: 0xffe9c4, emissive: 0xffc98a, emissiveIntensity: 1.2, roughness: 0.6,
  });
  function beanbag(x, z, color, s = 1, rotY = 0) {
    const g = new THREE.Group();
    const bag = new THREE.Mesh(new THREE.SphereGeometry(0.62 * s, 18, 14), std(color, { roughness: 1 }));
    bag.scale.set(1, 0.62, 1);
    bag.position.y = 0.34 * s;
    bag.castShadow = true;
    bag.receiveShadow = true;
    g.add(bag);
    const dimple = new THREE.Mesh(new THREE.SphereGeometry(0.3 * s, 12, 8), std(color, { roughness: 1 }));
    dimple.scale.set(1, 0.35, 1);
    dimple.position.y = 0.66 * s;
    g.add(dimple);
    g.position.set(x, 0, z);
    g.rotation.y = rotY;
    room.add(g);
    return g;
  }
  {
    const braidedTex = makeCanvas(512, 512, (c, w, h) => {
      const cols = ["#e0a92e", "#f3ead6", "#2a9d8f", "#f3ead6", "#ef6f5c", "#f3ead6"];
      for (let r = 250; r > 20; r -= 38) {
        c.fillStyle = cols[Math.round(r / 38) % cols.length];
        c.beginPath(); c.arc(w / 2, h / 2, r, 0, 7); c.fill();
      }
    });
    const roundRug = new THREE.Mesh(
      new THREE.CircleGeometry(1.85, 32),
      std(0xffffff, { map: braidedTex, roughness: 1 })
    );
    roundRug.rotation.x = -Math.PI / 2;
    roundRug.position.set(-7.5, 0.012, 4.3);
    roundRug.receiveShadow = true;
    room.add(roundRug);
  }
  beanbag(-8.1, 3.9, PALETTE.teal, 1.15, 0.4);
  beanbag(-6.7, 4.9, PALETTE.coral, 1.0, -0.5);
  beanbag(-7.7, 5.15, PALETTE.mustard, 0.85, 1.1);
  beanbag(-8.55, 5.2, PALETTE.coral, 0.7, 2.2);
  {
    // Arched floor lamp over the beanbags.
    const g = new THREE.Group();
    g.add(cyl(0.26, 0.3, 0.06, brassMat, 0, 0.03, 0, 16));
    const stem = cyl(0.035, 0.035, 2.5, brassMat, 0, 1.28, 0, 8);
    g.add(stem);
    const armCurve = new THREE.Mesh(new THREE.TorusGeometry(0.85, 0.035, 8, 20, Math.PI / 2), brassMat);
    armCurve.position.set(0, 2.53, 0);
    armCurve.rotation.z = 0;
    armCurve.castShadow = true;
    g.add(armCurve);
    const shade = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.3, 0.34, 16, 1, true), lampGlowMat);
    shade.position.set(0.85, 2.42, 0);
    shade.castShadow = true;
    g.add(shade);
    const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.09, 10, 10), lampGlowMat);
    bulb.position.set(0.85, 2.32, 0);
    g.add(bulb);
    g.position.set(-9.15, 0, 3.35);
    g.rotation.y = 0.5;
    room.add(g);
  }

  // --- Vignette: telescope by the front window ---------------------------
  {
    const g = new THREE.Group();
    const tubeMat = std(0x274b63, { roughness: 0.35, metalness: 0.55 });
    // Tripod: three splayed legs meeting under the mount.
    for (let i = 0; i < 3; i++) {
      const a = (i / 3) * Math.PI * 2 + 0.5;
      const leg = cyl(0.03, 0.03, 1.25, woodMat, Math.cos(a) * 0.28, 0.55, Math.sin(a) * 0.28, 8);
      leg.rotation.z = Math.cos(a) * 0.42;
      leg.rotation.x = -Math.sin(a) * 0.42;
      g.add(leg);
    }
    g.add(cyl(0.09, 0.11, 0.22, brassMat, 0, 1.18, 0, 10));
    // The tube, tilted up toward the window.
    const tubeG = new THREE.Group();
    tubeG.position.set(0, 1.42, 0);
    const tube = cyl(0.11, 0.14, 1.35, tubeMat, 0, 0, 0, 16);
    tube.rotation.x = Math.PI / 2;
    tubeG.add(tube);
    const eye = cyl(0.045, 0.045, 0.22, brassMat, 0, 0, 0.76, 8);
    eye.rotation.x = Math.PI / 2;
    tubeG.add(eye);
    const rim = cyl(0.15, 0.15, 0.08, brassMat, 0, 0, -0.68, 16);
    rim.rotation.x = Math.PI / 2;
    tubeG.add(rim);
    tubeG.rotation.x = -0.62; // nose up
    tubeG.rotation.y = -0.9; // aimed at the left wall window
    g.add(tubeG);
    g.position.set(-8.35, 0, 1.15);
    room.add(g);
  }

  // --- Vignette: popcorn cart, front-right --------------------------------
  const signGlowMat = new THREE.MeshStandardMaterial({
    color: 0xfff3da, emissive: 0xffdf9e, emissiveIntensity: 0.9, roughness: 0.6,
  });
  {
    const g = new THREE.Group();
    const cartRed = std(0xc23b2e, { roughness: 0.55 });
    const cartCream = std(PALETTE.cream, { roughness: 0.6 });
    // Body + counter top.
    g.add(box(1.7, 0.85, 0.95, cartRed, 0, 0.62, 0));
    g.add(box(1.8, 0.07, 1.05, cartCream, 0, 1.08, 0));
    // Glass popper box with a popcorn pile inside.
    const glass = new THREE.Mesh(
      new THREE.BoxGeometry(0.95, 0.62, 0.7),
      new THREE.MeshStandardMaterial({ color: 0xdcecff, transparent: true, opacity: 0.3, roughness: 0.1 })
    );
    glass.position.set(-0.25, 1.44, 0);
    g.add(glass);
    g.add(box(1.0, 0.06, 0.75, cartRed, -0.25, 1.76, 0));
    const popMats = [std(0xfff6da, { roughness: 0.9 }), std(0xf7df9a, { roughness: 0.9 })];
    let seed = 71;
    const rnd = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    for (let i = 0; i < 26; i++) {
      const p = new THREE.Mesh(new THREE.SphereGeometry(0.055 + rnd() * 0.03, 8, 6), popMats[i % 2]);
      p.position.set(-0.6 + rnd() * 0.7, 1.2 + rnd() * 0.22, -0.22 + rnd() * 0.44);
      p.castShadow = true;
      g.add(p);
    }
    // Striped awning on two poles.
    const awnTex = makeCanvas(256, 128, (c, w, h) => {
      for (let x = 0; x < w; x += 32) {
        c.fillStyle = (x / 32) % 2 ? "#fbf5e6" : "#c23b2e";
        c.fillRect(x, 0, 32, h);
      }
    });
    awnTex.wrapS = THREE.RepeatWrapping;
    const awn = box(1.95, 0.05, 1.25, std(0xffffff, { map: awnTex, roughness: 0.9 }), 0, 2.28, 0.06);
    awn.rotation.x = 0.1;
    g.add(awn);
    for (const px of [-0.85, 0.85]) {
      g.add(cyl(0.03, 0.03, 1.2, brassMat, px, 1.68, 0.42, 8));
      g.add(cyl(0.03, 0.03, 1.2, brassMat, px, 1.68, -0.42, 8));
    }
    // Sign panel under the awning.
    const signTex = makeCanvas(512, 96, (c, w, h) => {
      c.fillStyle = "#fff3da";
      c.fillRect(0, 0, w, h);
      c.fillStyle = "#c23b2e";
      c.font = "700 52px Georgia, serif";
      c.textAlign = "center";
      c.textBaseline = "middle";
      c.fillText("POPCORN", w / 2, h / 2 + 2);
    });
    signGlowMat.map = signTex;
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(1.5, 0.28), signGlowMat);
    sign.position.set(0, 1.98, 0.5);
    g.add(sign);
    // Wheels: two big spoked cart wheels + a small front caster.
    for (const side of [-1, 1]) {
      const wheel = new THREE.Mesh(new THREE.TorusGeometry(0.34, 0.045, 8, 20), woodMat);
      wheel.position.set(side * 0.55, 0.36, 0.52);
      wheel.castShadow = true;
      g.add(wheel);
      const hub = cyl(0.06, 0.06, 0.08, brassMat, side * 0.55, 0.36, 0.52, 8);
      hub.rotation.x = Math.PI / 2;
      g.add(hub);
    }
    g.add(cyl(0.11, 0.11, 0.06, std(PALETTE.ink), 0, 0.11, -0.42, 12));
    // A striped popcorn bucket waiting on the counter.
    const bucketTex = makeCanvas(128, 128, (c, w, h) => {
      for (let x = 0; x < w; x += 21) {
        c.fillStyle = (x / 21) % 2 ? "#fbf5e6" : "#c23b2e";
        c.fillRect(x, 0, 21, h);
      }
    });
    bucketTex.wrapS = THREE.RepeatWrapping;
    const bucket = cyl(0.11, 0.085, 0.24, std(0xffffff, { map: bucketTex, roughness: 0.8 }), 0.55, 1.24, 0.15, 14);
    g.add(bucket);
    for (let i = 0; i < 7; i++) {
      const p = new THREE.Mesh(new THREE.SphereGeometry(0.045, 8, 6), popMats[i % 2]);
      p.position.set(0.55 + (rnd() - 0.5) * 0.12, 1.38, 0.15 + (rnd() - 0.5) * 0.12);
      g.add(p);
    }
    g.position.set(7.7, 0, 4.55);
    g.rotation.y = -0.35;
    room.add(g);
  }

  // --- Vignette: jukebox against the right wall -----------------------------
  const jukeGlowMat = new THREE.MeshStandardMaterial({
    color: 0xffd9a3, emissive: 0xff9e4d, emissiveIntensity: 1.1, roughness: 0.55,
  });
  {
    const g = new THREE.Group();
    const bodyMatJ = std(PALETTE.coral, { roughness: 0.5 });
    // Body: a box crowned by a half-cylinder arch.
    g.add(box(1.15, 1.35, 0.62, bodyMatJ, 0, 0.68, 0));
    const crown = cyl(0.575, 0.575, 0.62, bodyMatJ, 0, 1.35, 0, 20);
    crown.rotation.x = Math.PI / 2;
    g.add(crown);
    // Glowing arch band following the crown.
    const band = new THREE.Mesh(new THREE.TorusGeometry(0.5, 0.055, 8, 22, Math.PI), jukeGlowMat);
    band.position.set(0, 1.35, 0.32);
    band.castShadow = true;
    g.add(band);
    // Lit center window with a record inside.
    const win = box(0.52, 0.62, 0.05, jukeGlowMat, 0, 1.28, 0.3, false);
    g.add(win);
    const record = cyl(0.17, 0.17, 0.03, std(PALETTE.ink, { roughness: 0.35 }), 0, 1.3, 0.34, 20);
    record.rotation.x = Math.PI / 2;
    g.add(record);
    g.add(cyl(0.045, 0.045, 0.04, std(PALETTE.mustard), 0, 1.3, 0.36, 10));
    // Speaker grille: a dark panel with brass dots.
    g.add(box(0.8, 0.5, 0.04, std(0x6e3428, { roughness: 0.9 }), 0, 0.52, 0.31, false));
    for (let ry = 0; ry < 3; ry++) {
      for (let rx = 0; rx < 5; rx++) {
        const dot = new THREE.Mesh(new THREE.SphereGeometry(0.022, 6, 6), brassMat);
        dot.position.set(-0.3 + rx * 0.15, 0.38 + ry * 0.15, 0.34);
        g.add(dot);
      }
    }
    // Chrome side columns.
    for (const side of [-1, 1]) {
      const col = cyl(0.05, 0.05, 1.3, std(0xb9c0c4, { metalness: 0.8, roughness: 0.3 }), side * 0.52, 0.68, 0.28, 10);
      g.add(col);
    }
    g.position.set(9.15, 0, -1.6);
    g.rotation.y = -Math.PI / 2;
    room.add(g);
  }

  // Potted plants soften the two front corners not already taken.
  function pottedPlant(x, z, s = 1) {
    const g = new THREE.Group();
    g.add(cyl(0.3 * s, 0.23 * s, 0.5 * s, std(0xb4653f), 0, 0.25 * s, 0, 12));
    g.add(cyl(0.26 * s, 0.26 * s, 0.09 * s, std(0x4a3423), 0, 0.52 * s, 0, 12));
    const leafMatsP = [std(0x5e8a5a), std(0x6fa06a), std(0x527a4e)];
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      const frond = new THREE.Mesh(new THREE.SphereGeometry(0.4 * s, 8, 6), leafMatsP[i % 3]);
      frond.scale.set(1.35, 0.45, 0.7);
      frond.position.set(Math.cos(a) * 0.38 * s, (1.05 + (i % 2) * 0.18) * s, Math.sin(a) * 0.38 * s);
      frond.rotation.y = -a;
      frond.castShadow = true;
      g.add(frond);
    }
    g.position.set(x, 0, z);
    room.add(g);
  }
  pottedPlant(-9.1, -5.3, 1.05);
  pottedPlant(3.4, 5.55, 0.8);
  pottedPlant(-3.6, -5.35, 0.85);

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
  // Tap (not drag) resolves avatars first, then the open floor.
  // Avatar taps report through opts.onAgentClick; floor taps focus
  // the camera and report through opts.onFloor when provided.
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
