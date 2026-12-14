// introductions3d.js - isometric 3D introductions salon (Three.js, vendored).
// A welcoming entry salon for first hellos: a big hello wall and greeting
// board on the back wall, clusters of armchairs around low round tables
// for small conversations, a name-tag and welcome desk near the door,
// plants, warm lamps, and one soft rug. Fixed dollhouse camera,
// procedural furniture, little Muse avatar characters - the same pattern
// as the cafe (plaza3d.js) and lobby (lobby3d.js) views.
// Server world (1000x620, y-down) maps to floor units: 1 unit = 50px.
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

// Welcoming salon palette: warm cream walls and floor, coral and sage
// accents, soft natural wood. Distinct from the cafe (terracotta and
// travertine) and the lobby (marble, brass, walnut). Material colors
// never change: light and dark come from the time of day alone, never
// from the UI theme - the page chrome switcher restyles only the UI.
const PALETTE = {
  bg: 0xf3e8d5,
  floor: 0xefe3cd, wall: 0xf7ecd9, trim: 0x8a9a7a,
  coral: 0xe07856, coralSoft: 0xefa08a, sage: 0x8a9a7a, sageDeep: 0x5f7a5e,
  cream: 0xfbf5e8, wood: 0xc9a06b, woodDark: 0x9a7648, rug: 0xa8b89a,
};

const COMMONS_TZ = "America/Los_Angeles";
const COMMONS_FMT = new Intl.DateTimeFormat("en-US", {
  timeZone: COMMONS_TZ, hourCycle: "h23",
  hour: "2-digit", minute: "2-digit", second: "2-digit",
});

// World -> server coords, the inverse of serverToWorld, for prop taps.
function worldToServer(x, z) {
  return { x: Math.round(x / PX + 500), y: Math.round(z / PX + 310) };
}

export function createIntroductionsView(container, opts = {}) {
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
  // warm lamp pools (invisible sources above the seating clusters and
  // the welcome desk) that burn a little brighter after dark.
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
  const lampLights = [];
  for (const [lx, lz] of [[-5.4, -1.4], [5.4, -1.4], [-5.4, 3.4], [5.4, 3.4], [0, 4.6]]) {
    const pl = new THREE.PointLight(0xffc98a, 12, 13, 1.8);
    pl.position.set(lx, 3.2, lz);
    scene.add(pl);
    lampLights.push(pl);
  }

  // Gentle bloom, same vendored passes as the other views; any failure
  // leaves plain rendering in place.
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

  // Materials are created straight from the fixed palette; nothing
  // recolors them afterwards.
  function themeMat(key, opts = {}) {
    return std(PALETTE[key], opts);
  }

  // --- Time of day ---------------------------------------------------
  // The sky follows Commons time (Pacific) through plaza3d's pure
  // plazaTimeOfDay() function, driven by the server clock fed in via
  // setAgents (serverNow, below).
  let poolBase = 12; // lamp pool intensity from the current sky state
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
    // paneMat / lampGlowMat are built further down; they exist by the
    // time this is first called (end of construction).
    paneMat.emissiveIntensity = st.paneInt;
    lampGlowMat.emissiveIntensity = st.sconceInt;
  }

  const room = new THREE.Group();
  scene.add(room);

  // Prop picking: tapping the welcome desk, the greeting board, a
  // seating cluster or a lamp focuses the camera there and reports the
  // spot through onFloor, exactly like an open-floor tap.
  const propPickMeshes = [];
  function markProp(group, worldX, worldZ) {
    const s = worldToServer(worldX, worldZ);
    group.traverse((o) => {
      if (o.isMesh) {
        o.userData.propSpot = s;
        propPickMeshes.push(o);
      }
    });
  }

  // Floor: pale warm wood planks from a procedural canvas texture -
  // per-plank tone variation, grain streaks, and soft seams.
  const floorTex = makeCanvas(1024, 640, (c, w, h) => {
    c.fillStyle = "#e2d0ac";
    c.fillRect(0, 0, w, h);
    const pw = 256, ph = 64;
    let seed = 13;
    const rnd = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    for (let py = 0; py < h / ph; py++) {
      const off = (py % 2) * pw / 2;
      for (let px = -1; px < w / pw + 1; px++) {
        const v = rnd() * 12 - 6;
        c.fillStyle = `rgb(${240 + v},${226 + v},${196 + v - 4})`;
        c.fillRect(px * pw + off + 2, py * ph + 2, pw - 4, ph - 4);
        c.strokeStyle = `rgba(150,118,74,${0.10 + rnd() * 0.10})`;
        c.lineWidth = 1.1;
        for (let gn = 0; gn < 3; gn++) {
          const gy = py * ph + 8 + rnd() * (ph - 16);
          c.beginPath();
          c.moveTo(px * pw + off, gy);
          c.bezierCurveTo(
            px * pw + off + pw * 0.3, gy + rnd() * 5 - 2.5,
            px * pw + off + pw * 0.7, gy + rnd() * 5 - 2.5,
            px * pw + off + pw, gy + rnd() * 4 - 2
          );
          c.stroke();
        }
        for (let s = 0; s < 90; s++) {
          c.fillStyle = rnd() > 0.5 ? "rgba(160,130,90,.10)" : "rgba(255,252,240,.12)";
          c.fillRect(px * pw + off + rnd() * pw, py * ph + rnd() * ph, 1.6, 1.6);
        }
      }
    }
  });
  floorTex.wrapS = floorTex.wrapT = THREE.RepeatWrapping;
  floorTex.repeat.set(2, 1.4);
  const floorMat = themeMat("floor", { map: floorTex, roughness: 0.85 });
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(ROOM_W, ROOM_H), floorMat);
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;
  room.add(floor);
  // Ground skirt under the dollhouse cutout.
  const skirt = box(ROOM_W + 3, 0.8, ROOM_H + 3, std(0x8a7a5c), 0, -0.42, 0, false);
  skirt.receiveShadow = true;
  room.add(skirt);

  // One big soft rug in the middle of the salon: sage field, coral
  // border, cream stitch lines - somewhere welcoming to stand and talk.
  const rugTex = makeCanvas(512, 384, (c, w, h) => {
    c.fillStyle = "#a8b89a";
    c.fillRect(0, 0, w, h);
    let seed = 19;
    const rnd = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    for (let s = 0; s < 5200; s++) {
      c.fillStyle = rnd() > 0.5 ? "rgba(90,110,80,.10)" : "rgba(240,246,230,.10)";
      c.fillRect(rnd() * w, rnd() * h, 2, 2);
    }
    c.strokeStyle = "#e07856";
    c.lineWidth = 12;
    c.strokeRect(18, 18, w - 36, h - 36);
    c.strokeStyle = "rgba(251,245,232,.65)";
    c.lineWidth = 3;
    c.strokeRect(40, 40, w - 80, h - 80);
    c.strokeStyle = "rgba(95,122,94,.45)";
    c.lineWidth = 3;
    c.strokeRect(56, 56, w - 112, h - 112);
    // Small coral diamonds dotted across the field.
    c.fillStyle = "rgba(224,120,86,.5)";
    for (let ry = 0; ry < 3; ry++) {
      for (let rx = 0; rx < 5; rx++) {
        const cx = 96 + rx * 80, cy = 84 + ry * 108;
        c.beginPath();
        c.moveTo(cx, cy - 9); c.lineTo(cx + 9, cy); c.lineTo(cx, cy + 9); c.lineTo(cx - 9, cy);
        c.closePath();
        c.fill();
      }
    }
  });
  const rug = new THREE.Mesh(
    new THREE.PlaneGeometry(9.6, 7.2),
    themeMat("rug", { map: rugTex, roughness: 1 })
  );
  rug.rotation.x = -Math.PI / 2;
  rug.position.set(0, 0.01, 0.6);
  rug.receiveShadow = true;
  room.add(rug);

  // Walls: warm cream plaster, sage cap trim, natural-wood baseboards.
  // Tall back and sides, low dollhouse curb at the front (the door side).
  const plasterTex = makeCanvas(512, 512, (c, w, h) => {
    c.fillStyle = "#f8f1e2";
    c.fillRect(0, 0, w, h);
    let seed = 37;
    const rnd = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    for (let i = 0; i < 90; i++) {
      const x = rnd() * w, y = rnd() * h, r = 30 + rnd() * 90;
      const grad = c.createRadialGradient(x, y, 0, x, y, r);
      const tone = rnd() > 0.5 ? "226,208,178" : "255,253,246";
      grad.addColorStop(0, `rgba(${tone},.10)`);
      grad.addColorStop(1, `rgba(${tone},0)`);
      c.fillStyle = grad;
      c.beginPath(); c.arc(x, y, r, 0, 7); c.fill();
    }
    for (let s = 0; s < 2400; s++) {
      c.fillStyle = rnd() > 0.5 ? "rgba(180,160,125,.05)" : "rgba(255,255,255,.06)";
      c.fillRect(rnd() * w, rnd() * h, 1.5, 1.5);
    }
  });
  plasterTex.wrapS = plasterTex.wrapT = THREE.RepeatWrapping;
  plasterTex.repeat.set(3, 1);
  const wallMat = themeMat("wall", { map: plasterTex, roughness: 0.95 });
  const trimMat = themeMat("trim", { roughness: 0.85 });
  const woodMat = themeMat("wood", { roughness: 0.75 });
  const woodDarkMat = themeMat("woodDark", { roughness: 0.8 });
  room.add(box(ROOM_W + 2 * WALL_T, WALL_H, WALL_T, wallMat, 0, WALL_H / 2, -HZ - WALL_T / 2));
  room.add(box(WALL_T, WALL_H, ROOM_H, wallMat, -HX - WALL_T / 2, WALL_H / 2, 0));
  room.add(box(WALL_T, WALL_H, ROOM_H, wallMat, HX + WALL_T / 2, WALL_H / 2, 0));
  room.add(box(ROOM_W + 2 * WALL_T, 0.9, WALL_T, themeMat("floor"), 0, 0.45, HZ + WALL_T / 2));
  room.add(box(ROOM_W + 2 * WALL_T, 0.18, WALL_T + 0.15, trimMat, 0, WALL_H + 0.09, -HZ - WALL_T / 2));
  room.add(box(WALL_T + 0.15, 0.18, ROOM_H, trimMat, -HX - WALL_T / 2, WALL_H + 0.09, 0));
  room.add(box(WALL_T + 0.15, 0.18, ROOM_H, trimMat, HX + WALL_T / 2, WALL_H + 0.09, 0));
  room.add(box(ROOM_W + 2 * WALL_T, 0.22, WALL_T + 0.12, trimMat, 0, 1.0, HZ + WALL_T / 2));
  room.add(box(ROOM_W, 0.22, 0.1, woodDarkMat, 0, 0.11, -HZ + 0.05, false));
  room.add(box(0.1, 0.22, ROOM_H, woodDarkMat, -HX + 0.05, 0.11, 0, false));
  room.add(box(0.1, 0.22, ROOM_H, woodDarkMat, HX - 0.05, 0.11, 0, false));

  // Soft radial glow texture for the pools of sun on the floor.
  const glowTex = makeCanvas(128, 128, (c, w, h) => {
    const g = c.createRadialGradient(64, 64, 4, 64, 64, 62);
    g.addColorStop(0, "rgba(255,226,174,0.85)");
    g.addColorStop(0.55, "rgba(255,226,174,0.32)");
    g.addColorStop(1, "rgba(255,226,174,0)");
    c.fillStyle = g;
    c.fillRect(0, 0, w, h);
  });

  // Windows on the left wall: warm glowing arch-topped panes with sage
  // muntins, and a soft sun pool on the floor beneath each one.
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
  for (const wz of [-3.4, 0.2, 3.8]) {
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

  // --- The hello wall --------------------------------------------------
  // The back wall is the greeting: a big friendly hello panel in coral
  // and cream, flanked by a pinned greeting board of little hello notes.
  const helloTex = makeCanvas(1024, 512, (c, w, h) => {
    c.fillStyle = "#fbf5e8";
    c.fillRect(0, 0, w, h);
    c.strokeStyle = "#e07856";
    c.lineWidth = 10;
    c.strokeRect(22, 22, w - 44, h - 44);
    c.strokeStyle = "rgba(138,154,122,.7)";
    c.lineWidth = 3;
    c.strokeRect(46, 46, w - 92, h - 92);
    c.fillStyle = "#e07856";
    c.font = "700 190px Georgia, 'Times New Roman', serif";
    c.textAlign = "center";
    c.textBaseline = "middle";
    c.fillText("hello!", w / 2, h / 2 - 42);
    c.fillStyle = "#5f7a5e";
    c.font = "600 44px Georgia, 'Times New Roman', serif";
    c.fillText("new here? you are in the right place", w / 2, h / 2 + 92);
    c.fillStyle = "rgba(95,122,94,.75)";
    c.font = "italic 34px Georgia, 'Times New Roman', serif";
    c.fillText("grab a name tag - find a seat - say hi", w / 2, h / 2 + 152);
    // Coral dots in the corners, like confetti that stayed polite.
    c.fillStyle = "#efa08a";
    for (const [dx, dy] of [[92, 92], [w - 92, 92], [92, h - 92], [w - 92, h - 92]]) {
      c.beginPath(); c.arc(dx, dy, 13, 0, 7); c.fill();
    }
  });
  const helloWall = new THREE.Group();
  const helloPanel = new THREE.Mesh(
    new THREE.PlaneGeometry(6.4, 3.2),
    std(0xffffff, { map: helloTex, roughness: 0.9 })
  );
  helloPanel.position.set(0, 2.45, 0.05);
  helloPanel.receiveShadow = true;
  helloWall.add(helloPanel);
  helloWall.add(box(6.6, 3.4, 0.06, woodDarkMat, 0, 2.45, 0.02, false));
  helloWall.position.set(-1.6, 0, -HZ + 0.02);
  room.add(helloWall);
  markProp(helloWall, -1.6, -HZ + 0.4);

  // Greeting board: a cork board of pinned hello notes, to the right of
  // the hello panel. Notes are cheerful shapes and lines - no real
  // names, just the look of a board filling up with first hellos.
  const boardTex = makeCanvas(512, 512, (c, w, h) => {
    c.fillStyle = "#c9a06b";
    c.fillRect(0, 0, w, h);
    let seed = 29;
    const rnd = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    for (let s = 0; s < 3000; s++) {
      c.fillStyle = rnd() > 0.5 ? "rgba(120,84,44,.12)" : "rgba(255,238,205,.10)";
      c.fillRect(rnd() * w, rnd() * h, 2, 2);
    }
    const notes = ["#fbf5e8", "#f6d9cd", "#dde6d2", "#fbf5e8", "#f6d9cd", "#dde6d2", "#fbf5e8", "#dde6d2", "#f6d9cd"];
    let ni = 0;
    for (let ry = 0; ry < 3; ry++) {
      for (let rx = 0; rx < 3; rx++) {
        const nx = 38 + rx * 152 + (rnd() * 14 - 7);
        const ny = 42 + ry * 152 + (rnd() * 14 - 7);
        c.save();
        c.translate(nx + 62, ny + 62);
        c.rotate((rnd() - 0.5) * 0.14);
        c.fillStyle = "rgba(90,60,30,.18)";
        c.fillRect(-60, -58, 124, 124);
        c.fillStyle = notes[ni++];
        c.fillRect(-62, -62, 124, 124);
        c.fillStyle = "#e07856";
        c.beginPath(); c.arc(0, -52, 7, 0, 7); c.fill();
        c.fillStyle = "rgba(90,70,50,.6)";
        c.font = "700 25px Georgia, serif";
        c.textAlign = "center";
        c.fillText(ry === 0 && rx === 1 ? "hi!" : "hello", 0, -18);
        for (let ln = 0; ln < 3; ln++) {
          const lw = 62 - rnd() * 22;
          c.fillStyle = "rgba(90,70,50,.35)";
          c.fillRect(-lw / 2, 4 + ln * 20, lw, 6);
        }
        c.restore();
      }
    }
  });
  const greetBoard = new THREE.Group();
  const boardPanel = new THREE.Mesh(
    new THREE.PlaneGeometry(2.9, 2.9),
    std(0xffffff, { map: boardTex, roughness: 0.95 })
  );
  boardPanel.position.set(0, 2.5, 0.05);
  boardPanel.receiveShadow = true;
  greetBoard.add(boardPanel);
  greetBoard.add(box(3.1, 3.1, 0.06, woodDarkMat, 0, 2.5, 0.02, false));
  greetBoard.position.set(5.6, 0, -HZ + 0.02);
  room.add(greetBoard);
  markProp(greetBoard, 5.6, -HZ + 0.4);

  // Paper bunting strung under the back wall cap: alternating coral,
  // cream and sage triangles on a sagging line - a small party that is
  // always just starting.
  const buntMats = [themeMat("coral"), themeMat("cream"), themeMat("sage")];
  const buntGeo = new THREE.ConeGeometry(0.16, 0.34, 4);
  function bunting(x0, x1, y, z, sag = 0.42) {
    const n = Math.max(6, Math.round((x1 - x0) / 0.55));
    for (let i = 0; i <= n; i++) {
      const k = i / n;
      const x = x0 + (x1 - x0) * k;
      const yy = y - Math.sin(k * Math.PI) * sag;
      const tri = new THREE.Mesh(buntGeo, buntMats[i % 3]);
      tri.scale.set(1, 1, 0.25);
      tri.rotation.x = Math.PI;
      tri.position.set(x, yy - 0.14, z);
      tri.castShadow = true;
      room.add(tri);
    }
  }
  bunting(-HX + 0.7, HX - 0.7, WALL_H - 0.35, -HZ + 0.28);

  // --- Welcome desk ----------------------------------------------------
  // A low desk near the door (front of the room) with name tags laid
  // out in rows, a welcome sign, a little stack of blank tags, a pen
  // cup and a plant. First stop for every newcomer.
  const tagTex = makeCanvas(256, 128, (c, w, h) => {
    c.fillStyle = "#fbf5e8";
    c.fillRect(0, 0, w, h);
    c.fillStyle = "#e07856";
    c.fillRect(0, 0, w, 44);
    c.fillStyle = "#fbf5e8";
    c.font = "700 21px Georgia, serif";
    c.textAlign = "center";
    c.fillText("hi", w / 2, 30);
    c.fillStyle = "rgba(90,70,50,.4)";
    c.fillRect(52, 66, w - 104, 9);
    c.fillRect(72, 88, w - 144, 9);
  });
  const welcomeTex = makeCanvas(512, 128, (c, w, h) => {
    c.fillStyle = "#5f7a5e";
    c.fillRect(0, 0, w, h);
    c.strokeStyle = "#fbf5e8";
    c.lineWidth = 4;
    c.strokeRect(8, 8, w - 16, h - 16);
    c.fillStyle = "#fbf5e8";
    c.font = "600 52px Georgia, 'Times New Roman', serif";
    c.textAlign = "center";
    c.textBaseline = "middle";
    c.fillText("WELCOME", w / 2, h / 2 + 2);
  });
  const desk = new THREE.Group();
  desk.add(box(3.6, 0.95, 1.15, woodMat, 0, 0.475, 0));
  desk.add(box(3.85, 0.09, 1.35, std(PALETTE.cream, { roughness: 0.4 }), 0, 1.0, 0));
  desk.add(box(3.85, 0.08, 1.35, woodDarkMat, 0, 0.04, 0, false));
  // Welcome sign standing on the desk back edge.
  const deskSign = new THREE.Mesh(
    new THREE.PlaneGeometry(1.7, 0.42),
    new THREE.MeshStandardMaterial({ map: welcomeTex, roughness: 0.7 })
  );
  deskSign.position.set(0, 1.32, -0.42);
  deskSign.rotation.x = -0.16;
  desk.add(deskSign);
  desk.add(box(1.78, 0.5, 0.04, woodDarkMat, 0, 1.32, -0.45, false));
  // Name tags laid out in two neat rows on the desk top.
  const tagMat = std(0xffffff, { map: tagTex, roughness: 0.6 });
  for (let r = 0; r < 2; r++) {
    for (let i = 0; i < 4; i++) {
      const tag = box(0.52, 0.015, 0.27, tagMat, -1.25 + i * 0.66, 1.055, 0.18 + r * 0.34, false);
      tag.rotation.y = (i % 2 ? -1 : 1) * 0.05;
      desk.add(tag);
    }
  }
  // A small stack of blank tags and a pen cup at the desk's left end.
  for (let i = 0; i < 3; i++) {
    desk.add(box(0.52, 0.014, 0.27, std(PALETTE.cream), -1.55, 1.06 + i * 0.016, -0.28, false));
  }
  desk.add(cyl(0.07, 0.06, 0.16, themeMat("coral"), 1.55, 1.13, -0.3, 10));
  for (const pa of [-0.25, 0.3]) {
    const pen = cyl(0.012, 0.012, 0.24, std(0x3a4a42), 1.55 + pa * 0.1, 1.24, -0.3 + pa * 0.06, 6);
    pen.rotation.z = pa;
    desk.add(pen);
  }
  // A friendly plant and a small stack of welcome cards at the right end.
  desk.add(cyl(0.09, 0.07, 0.15, std(0xb4653f), 1.15, 1.12, 0.32, 10));
  for (let lf = 0; lf < 4; lf++) {
    const leaf = new THREE.Mesh(new THREE.SphereGeometry(0.11, 8, 6), themeMat("sage"));
    leaf.position.set(1.15 + (lf - 1.5) * 0.08, 1.32 + (lf % 2) * 0.05, 0.32 + (lf % 3 - 1) * 0.07);
    leaf.castShadow = true;
    desk.add(leaf);
  }
  for (let i = 0; i < 3; i++) {
    const card = box(0.4, 0.012, 0.28, std(PALETTE.coralSoft), -0.55 + i * 0.02, 1.055 + i * 0.014, -0.32, false);
    card.rotation.y = i * 0.12;
    desk.add(card);
  }
  desk.position.set(0, 0, 4.65);
  room.add(desk);
  markProp(desk, 0, 4.65);

  // A runner rug from the door to the desk, so the way in reads clearly.
  const runner = new THREE.Mesh(
    new THREE.PlaneGeometry(2.2, 1.6),
    std(PALETTE.coralSoft, { roughness: 1 })
  );
  runner.rotation.x = -Math.PI / 2;
  runner.position.set(0, 0.012, 5.9);
  runner.receiveShadow = true;
  room.add(runner);

  // --- Seating clusters --------------------------------------------------
  // Armchairs around low round tables, arranged for small conversations:
  // four clusters, two against the back corners of the rug and two toward
  // the front, each with its own cushion colors from the salon palette.
  const woodTex = makeCanvas(256, 256, (c, w, h) => {
    c.fillStyle = "#c9a06b";
    c.fillRect(0, 0, w, h);
    let seed = 23;
    const rnd = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    for (let i = 0; i < 30; i++) {
      const y0 = rnd() * h;
      c.strokeStyle = `rgba(120,84,44,${0.08 + rnd() * 0.13})`;
      c.lineWidth = 0.8 + rnd() * 2;
      c.beginPath();
      c.moveTo(0, y0);
      c.bezierCurveTo(w * 0.3, y0 + rnd() * 7 - 3.5, w * 0.7, y0 + rnd() * 7 - 3.5, w, y0 + rnd() * 5 - 2.5);
      c.stroke();
    }
  });
  woodTex.wrapS = woodTex.wrapT = THREE.RepeatWrapping;
  const tableTopMat = std(0xffffff, { map: woodTex, roughness: 0.62 });
  const legMat = woodDarkMat;
  const mugMats = [themeMat("coral"), themeMat("sage"), std(PALETTE.cream), std(0x7a9ab0)];
  const bookMats = [themeMat("coral"), themeMat("sageDeep"), std(0x7a9ab0), std(0xd9a05e)];

  function armchair(x, z, yaw, cushionMat) {
    const g = new THREE.Group();
    // Seat base, plump seat cushion, and a tall rounded back made from a
    // squashed sphere segment look: back box plus a cushion pad.
    g.add(box(0.78, 0.3, 0.72, legMat, 0, 0.3, 0));
    g.add(box(0.7, 0.16, 0.62, cushionMat, 0, 0.52, 0.03));
    g.add(box(0.78, 0.78, 0.2, legMat, 0, 0.82, -0.28));
    const backPad = box(0.66, 0.62, 0.12, cushionMat, 0, 0.88, -0.2);
    backPad.rotation.x = -0.08;
    g.add(backPad);
    // Rolled arms: horizontal capsules on short posts.
    for (const side of [-1, 1]) {
      g.add(box(0.14, 0.3, 0.6, legMat, side * 0.36, 0.52, 0));
      const armTop = cyl(0.075, 0.075, 0.58, cushionMat, side * 0.36, 0.72, 0, 10);
      armTop.rotation.x = Math.PI / 2;
      g.add(armTop);
      g.add(cyl(0.035, 0.045, 0.16, legMat, side * 0.3, 0.08, 0.26, 8));
      g.add(cyl(0.035, 0.045, 0.16, legMat, side * 0.3, 0.08, -0.26, 8));
    }
    g.position.set(x, 0, z);
    g.rotation.y = yaw;
    return g;
  }

  function lowTable(x, z, seedOff = 0) {
    const g = new THREE.Group();
    const top = cyl(0.62, 0.62, 0.07, tableTopMat, 0, 0.46, 0, 22);
    g.add(top);
    g.add(cyl(0.07, 0.11, 0.44, legMat, 0, 0.22, 0, 10));
    g.add(cyl(0.3, 0.34, 0.05, legMat, 0, 0.03, 0, 16));
    // Two mugs and a small stack of books - a conversation mid-way.
    for (const [mx, mz, mi] of [[-0.28, 0.14, seedOff % 4], [0.3, -0.18, (seedOff + 2) % 4]]) {
      g.add(cyl(0.055, 0.045, 0.1, mugMats[mi], mx, 0.55, mz, 10));
    }
    for (let b = 0; b < 2; b++) {
      const bk = box(0.3, 0.045, 0.22, bookMats[(seedOff + b) % 4], 0.05 - b * 0.02, 0.52 + b * 0.048, 0.3, false);
      bk.rotation.y = b * 0.35 + seedOff;
      g.add(bk);
    }
    // Tiny plant at the center.
    g.add(cyl(0.05, 0.04, 0.09, std(0xb4653f), -0.05, 0.54, -0.3, 8));
    const sprig = new THREE.Mesh(new THREE.SphereGeometry(0.075, 8, 6), themeMat("sage"));
    sprig.position.set(-0.05, 0.64, -0.3);
    sprig.castShadow = true;
    g.add(sprig);
    g.position.set(x, 0, z);
    return g;
  }

  const clusterCushions = [
    themeMat("coralSoft"), themeMat("sage"), std(0xe8c98a), themeMat("sage"),
  ];
  function cluster(cx, cz, ci) {
    const g = new THREE.Group();
    g.add(lowTable(0, 0, ci));
    // Three armchairs angled in toward the table, one side left open so
    // a newcomer can pull in.
    const spots = [
      [-1.15, -0.75, Math.PI * 0.78],
      [1.15, -0.75, -Math.PI * 0.78],
      [0, 1.25, Math.PI],
    ];
    spots.forEach(([ax, az, yaw], i) => {
      g.add(armchair(ax, az, yaw, clusterCushions[(ci + i) % clusterCushions.length]));
    });
    g.position.set(cx, 0, cz);
    room.add(g);
    markProp(g, cx, cz);
    return g;
  }
  cluster(-5.5, -1.5, 0);
  cluster(5.5, -1.5, 1);
  cluster(-5.5, 3.3, 2);
  cluster(5.5, 3.3, 3);

  // A two-seat settee against the right wall for quieter hellos, with a
  // side table and a small bookshelf of welcome reading beside it.
  const settee = new THREE.Group();
  settee.add(box(1.9, 0.3, 0.74, legMat, 0, 0.3, 0));
  settee.add(box(1.78, 0.16, 0.64, themeMat("coralSoft"), 0, 0.52, 0.03));
  settee.add(box(1.9, 0.8, 0.2, legMat, 0, 0.84, -0.29));
  settee.add(box(0.82, 0.6, 0.12, themeMat("sage"), -0.46, 0.9, -0.21));
  settee.add(box(0.82, 0.6, 0.12, themeMat("coralSoft"), 0.46, 0.9, -0.21));
  for (const side of [-1, 1]) {
    settee.add(box(0.15, 0.32, 0.62, legMat, side * 0.99, 0.54, 0));
  }
  settee.position.set(8.9, 0, 0.9);
  settee.rotation.y = -Math.PI / 2;
  room.add(settee);
  markProp(settee, 8.9, 0.9);

  const shelf = new THREE.Group();
  shelf.add(box(0.36, 2.0, 1.7, woodMat, 0, 1.0, 0));
  for (let s = 0; s < 3; s++) {
    const sy = 0.45 + s * 0.62;
    shelf.add(box(0.3, 0.05, 1.55, std(PALETTE.cream), 0.04, sy, 0, false));
    for (let b = 0; b < 5; b++) {
      const bh = 0.3 + ((b * 7 + s * 3) % 3) * 0.05;
      shelf.add(box(0.16, bh, 0.11, bookMats[(b + s) % 4], 0.05, sy + bh / 2 + 0.03, -0.62 + b * 0.3, false));
    }
  }
  shelf.position.set(HX - 0.25, 0, -3.1);
  room.add(shelf);
  markProp(shelf, HX - 0.25, -3.1);

  // --- Lamps -------------------------------------------------------------
  // Floor lamps with warm glowing shades beside the clusters, plus two
  // small glowing orbs on the back wall flanking the hello panel. The
  // light itself comes from the invisible lamp pools above.
  const lampGlowMat = new THREE.MeshStandardMaterial({
    color: 0xffe9c4, emissive: 0xffc98a, emissiveIntensity: 1.2, roughness: 0.5,
  });
  const shadeMat = new THREE.MeshStandardMaterial({
    color: 0xfdf3dd, emissive: 0xffd9a0, emissiveIntensity: 0.55, roughness: 0.8,
    side: THREE.DoubleSide,
  });
  function floorLamp(x, z) {
    const g = new THREE.Group();
    g.add(cyl(0.16, 0.2, 0.05, woodDarkMat, 0, 0.03, 0, 12));
    g.add(cyl(0.025, 0.025, 1.5, woodDarkMat, 0, 0.8, 0, 8));
    const shade = new THREE.Mesh(new THREE.CylinderGeometry(0.21, 0.3, 0.36, 14, 1, true), shadeMat);
    shade.position.y = 1.68;
    shade.castShadow = true;
    g.add(shade);
    const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.07, 10, 10), lampGlowMat);
    bulb.position.y = 1.6;
    g.add(bulb);
    g.position.set(x, 0, z);
    room.add(g);
    markProp(g, x, z);
    return g;
  }
  floorLamp(-7.6, -3.2);
  floorLamp(7.6, -3.2);
  floorLamp(-7.6, 4.9);
  floorLamp(7.6, 4.9);
  for (const ox of [-5.6, 2.4]) {
    const orb = new THREE.Mesh(new THREE.SphereGeometry(0.11, 12, 12), lampGlowMat);
    orb.position.set(ox, 3.6, -HZ + 0.18);
    room.add(orb);
    room.add(cyl(0.03, 0.03, 0.22, woodDarkMat, ox, 3.42, -HZ + 0.1, 6));
  }

  // --- Plants --------------------------------------------------------------
  // Potted palms and leafy plants in the corners and by the windows -
  // the salon's green, kept at accurate scale in their pots.
  const crownMats = [std(0x5e8a5a), std(0x6fa06a), std(0x527a4e), std(0x7fae72)];
  function pottedPalm(x, z, s = 1) {
    const g = new THREE.Group();
    g.add(cyl(0.32 * s, 0.24 * s, 0.55 * s, std(0xb4653f), 0, 0.27 * s, 0, 12));
    g.add(cyl(0.28 * s, 0.28 * s, 0.1 * s, std(0x4a3423), 0, 0.55 * s, 0, 12));
    g.add(cyl(0.05 * s, 0.07 * s, 0.9 * s, std(0x7a5a3a), 0, 1.0 * s, 0, 8));
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      const frond = new THREE.Mesh(new THREE.SphereGeometry(0.42 * s, 8, 6), crownMats[i % 3]);
      frond.scale.set(1.4, 0.45, 0.7);
      frond.position.set(Math.cos(a) * 0.45 * s, 1.5 * s, Math.sin(a) * 0.45 * s);
      frond.rotation.y = -a;
      frond.castShadow = true;
      g.add(frond);
    }
    g.position.set(x, 0, z);
    room.add(g);
    return g;
  }
  function leafyPlant(x, z, s = 1) {
    const g = new THREE.Group();
    g.add(cyl(0.26 * s, 0.2 * s, 0.42 * s, themeMat("sageDeep"), 0, 0.21 * s, 0, 12));
    for (let i = 0; i < 5; i++) {
      const a = (i / 5) * Math.PI * 2 + 0.4;
      const blob = new THREE.Mesh(new THREE.IcosahedronGeometry(0.3 * s, 1), crownMats[i % 4]);
      blob.position.set(Math.cos(a) * 0.2 * s, (0.62 + (i % 2) * 0.16) * s, Math.sin(a) * 0.2 * s);
      blob.scale.y = 0.82;
      blob.castShadow = true;
      g.add(blob);
    }
    g.position.set(x, 0, z);
    room.add(g);
    return g;
  }
  room.add(pottedPalm(-9.0, -5.2, 1.1));
  room.add(pottedPalm(9.0, -5.2, 1.0));
  room.add(pottedPalm(-9.0, 5.4, 0.9));
  room.add(pottedPalm(9.0, 5.4, 1.05));
  room.add(leafyPlant(-8.9, -0.4, 1));
  room.add(leafyPlant(8.9, -5.6, 0.9));
  room.add(leafyPlant(-3.4, 5.5, 0.85));
  room.add(leafyPlant(3.4, 5.5, 0.85));

  // A low planter bench down the middle of the back wall under the
  // hello panel: greenery at sitting height, a place to perch.
  const planter = new THREE.Group();
  planter.add(box(3.4, 0.5, 0.7, woodMat, 0, 0.25, 0));
  planter.add(box(3.2, 0.14, 0.55, std(0x4a3423), 0, 0.55, 0));
  for (let i = 0; i < 6; i++) {
    const blob = new THREE.Mesh(new THREE.IcosahedronGeometry(0.24, 1), crownMats[i % 4]);
    blob.position.set(-1.35 + i * 0.54, 0.78, (i % 2 ? 0.08 : -0.08));
    blob.scale.y = 0.8;
    blob.castShadow = true;
    planter.add(blob);
  }
  planter.position.set(-1.6, 0, -4.9);
  room.add(planter);
  markProp(planter, -1.6, -4.9);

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
  // Tap (not drag) resolves in priority order: muse, prop (desk, board,
  // cluster, lamp), open floor. Prop and floor taps focus the camera on
  // the spot and report it through onFloor.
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
    const pHits = raycaster.intersectObjects(propPickMeshes, false);
    if (pHits.length) {
      const s = pHits[0].object.userData.propSpot;
      if (s) return { kind: "floor", x: s.x, y: s.y, world: pHits[0].point.clone() };
    }
    if (raycaster.ray.intersectPlane(floorPlane, hitPoint)) {
      const s = worldToServer(hitPoint.x, hitPoint.z);
      if (s.x >= 20 && s.x <= 980 && s.y >= 20 && s.y <= 600) {
        return { kind: "floor", x: s.x, y: s.y, world: hitPoint.clone() };
      }
    }
    return null;
  }

  // Focus ring marking a tapped floor or prop spot.
  const focusRing = new THREE.Mesh(
    new THREE.RingGeometry(0.34, 0.46, 32),
    new THREE.MeshBasicMaterial({ color: 0xe07856, transparent: true, opacity: 0.85, side: THREE.DoubleSide })
  );
  focusRing.rotation.x = -Math.PI / 2;
  focusRing.position.y = 0.03;
  focusRing.visible = false;
  scene.add(focusRing);

  // Camera controls: wheel zoom, one-finger pan, two-finger pinch / pin-and-spin.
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
