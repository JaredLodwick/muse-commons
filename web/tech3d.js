// tech3d.js - isometric 3D maker workshop view for TECH (room id "tech").
// A hack lab: long workbenches with glowing monitors, a pegboard tool
// wall, a server-rack and circuit-board accent wall, stools, cable-run
// floor insets, and a soldering / 3D-printer corner bench. Palette is
// slate and graphite with electric cyan accents and warm task lamps,
// distinct from the Cafe (warm restaurant) and the Lobby (Classic
// Grand). Lighting runs on Commons time through plaza3d's
// plazaTimeOfDay: by day the room is bright and even, after dark the
// task lamps and screens take over and the screens glow harder.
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

// Workshop palette. Material colors never change; light and dark come
// from the time of day alone (the UI theme switcher restyles page
// chrome only, same rule as the other rooms).
const PALETTE = {
  bg: 0xdfe6ea,
  floor: 0x3a4148, floorLight: 0x4a525a,
  wall: 0x59636c, wallDark: 0x394149, trim: 0x23282d,
  benchTop: 0x8a6f4d, benchLeg: 0x2c3136,
  cyan: 0x22d3ee, cyanDim: 0x0e7490,
  graphite: 0x22262b, metal: 0x9aa4ad,
};

const COMMONS_TZ = "America/Los_Angeles";
const COMMONS_FMT = new Intl.DateTimeFormat("en-US", {
  timeZone: COMMONS_TZ, hourCycle: "h23",
  hour: "2-digit", minute: "2-digit", second: "2-digit",
});

export function createTechView(container, opts = {}) {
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
  let camDist = 36;
  const camTarget = new THREE.Vector3(0, 0, -0.2);
  let camZoom = 1;
  let camYaw = 0; // touch rotate: orbit offset from the home azimuth (rad)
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

  // Lights: hemisphere + ambient fill, the sun / moon directional, and
  // warm task-lamp pools over the benches that burn brighter at night.
  const hemi = new THREE.HemisphereLight(0xfff4e0, 0x59636c, 0.85);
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
  const taskLights = [];
  for (const [lx, lz] of [[-5, -3.4], [2.5, -3.4], [-5, 1.8], [2.5, 1.8], [7.6, 3.8]]) {
    const pl = new THREE.PointLight(0xffc98a, 12, 12, 1.8);
    pl.position.set(lx, 3.2, lz);
    scene.add(pl);
    taskLights.push(pl);
  }
  // One cool cyan wash from the server-rack wall.
  const rackLight = new THREE.PointLight(0x67e8f9, 5, 10, 1.8);
  rackLight.position.set(8.6, 2.6, -3.5);
  scene.add(rackLight);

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

  // Emissive materials whose intensity follows the time of day. They
  // are created before the room build so applySceneTime can always
  // reach them, and populated / referenced as the furniture lands.
  const screenMats = [];
  function screenMat(seedTone) {
    const tex = makeCanvas(256, 160, (c, w, h) => {
      c.fillStyle = "#0b1c26";
      c.fillRect(0, 0, w, h);
      c.fillStyle = "#12303f";
      c.fillRect(0, 0, w, 22);
      c.fillStyle = "#22d3ee";
      c.fillRect(10, 7, 8, 8);
      c.fillRect(26, 7, 8, 8);
      c.fillRect(42, 7, 8, 8);
      let seed = seedTone * 7919 + 13;
      const rnd = () => {
        seed = (seed * 16807) % 2147483647;
        return seed / 2147483647;
      };
      // Code-like lines: indented bars in cyan, slate and warm amber.
      const tones = ["#67e8f9", "#94a3b8", "#fbbf24", "#a5f3fc", "#64748b"];
      for (let y = 36; y < h - 10; y += 13) {
        const indent = Math.floor(rnd() * 4) * 14;
        let x = 12 + indent;
        const segs = 1 + Math.floor(rnd() * 3);
        for (let s = 0; s < segs && x < w - 30; s++) {
          const len = 22 + rnd() * 58;
          c.fillStyle = tones[Math.floor(rnd() * tones.length)];
          c.globalAlpha = 0.55 + rnd() * 0.4;
          c.fillRect(x, y, Math.min(len, w - x - 8), 5);
          x += len + 10;
        }
      }
      c.globalAlpha = 1;
    });
    const m = new THREE.MeshStandardMaterial({
      color: 0xbfd9e2, emissive: 0xffffff, emissiveMap: tex, emissiveIntensity: 0.85,
      map: tex, roughness: 0.35,
    });
    screenMats.push(m);
    return m;
  }
  const lampGlowMat = new THREE.MeshStandardMaterial({
    color: 0xffe2b0, emissive: 0xffb35c, emissiveIntensity: 1.1, roughness: 0.6,
  });
  const ledMat = new THREE.MeshStandardMaterial({
    color: 0x164e63, emissive: 0x22d3ee, emissiveIntensity: 1.4, roughness: 0.4,
  });
  const ledAmberMat = new THREE.MeshStandardMaterial({
    color: 0x451a03, emissive: 0xf59e0b, emissiveIntensity: 1.2, roughness: 0.4,
  });
  const stripMat = new THREE.MeshStandardMaterial({
    color: 0x0e3a47, emissive: 0x22d3ee, emissiveIntensity: 0.7, roughness: 0.5,
  });

  // --- Time of day ---------------------------------------------------
  let poolBase = 12;
  let nightFactor = 0; // 0 by day, 1 at night; screens key off this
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
    nightFactor = 1 - st.dayFactor;
    if (REDUCED_MOTION) {
      for (const pl of taskLights) pl.intensity = poolBase;
    }
    // Screens and rack LEDs glow harder after dark; task lamps too.
    const screenInt = 0.85 + 0.95 * nightFactor;
    for (const m of screenMats) m.emissiveIntensity = screenInt;
    ledMat.emissiveIntensity = 1.4 + 1.1 * nightFactor;
    ledAmberMat.emissiveIntensity = 1.2 + 0.8 * nightFactor;
    stripMat.emissiveIntensity = 0.7 + 0.9 * nightFactor;
    lampGlowMat.emissiveIntensity = st.sconceInt;
    rackLight.intensity = 5 + 5 * nightFactor;
  }

  const room = new THREE.Group();
  scene.add(room);
  const propPickMeshes = [];
  function markProp(group) {
    group.traverse((o) => {
      if (o.isMesh) propPickMeshes.push(o);
    });
  }

  // Floor: dark slate tiles with speckle and worn edges, so the cyan
  // cable insets and warm lamp pools read against it.
  const floorTex = makeCanvas(1024, 640, (c, w, h) => {
    c.fillStyle = "#2e343a";
    c.fillRect(0, 0, w, h);
    const tw = 128, th = 128;
    let seed = 17;
    const rnd = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    for (let ty = 0; ty < h / th; ty++) {
      for (let tx = 0; tx < w / tw; tx++) {
        const v = rnd() * 12 - 6;
        c.fillStyle = `rgb(${58 + v},${65 + v},${72 + v})`;
        c.fillRect(tx * tw + 2, ty * th + 2, tw - 4, th - 4);
        for (let s = 0; s < 220; s++) {
          c.fillStyle = rnd() > 0.5 ? "rgba(160,175,190,.10)" : "rgba(10,14,18,.16)";
          c.fillRect(tx * tw + rnd() * tw, ty * th + rnd() * th, 1.6, 1.6);
        }
        c.fillStyle = "rgba(210,225,235,.14)";
        c.fillRect(tx * tw + 2, ty * th + 2, tw - 4, 2);
        c.fillRect(tx * tw + 2, ty * th + 2, 2, th - 4);
      }
    }
  });
  floorTex.wrapS = floorTex.wrapT = THREE.RepeatWrapping;
  floorTex.repeat.set(3, 2);
  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(ROOM_W, ROOM_H),
    std(PALETTE.floor, { map: floorTex, roughness: 0.92 })
  );
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;
  room.add(floor);
  const skirt = box(ROOM_W + 3, 0.8, ROOM_H + 3, std(0x1d2126), 0, -0.42, 0, false);
  skirt.receiveShadow = true;
  room.add(skirt);

  // Cable-run floor insets: recessed dark channels with a thin cyan
  // tracer line, running from the rack wall to each bench row.
  const channelMat = std(0x22262b, { roughness: 0.7 });
  function cableRun(x, z, len, rotY = 0) {
    const g = new THREE.Group();
    g.add(box(len, 0.025, 0.34, channelMat, 0, 0.013, 0, false));
    const strip = box(len - 0.2, 0.03, 0.07, stripMat, 0, 0.016, 0, false);
    strip.castShadow = false;
    g.add(strip);
    for (let i = -1; i <= 1; i++) {
      g.add(box(0.06, 0.032, 0.3, std(PALETTE.metal, { roughness: 0.5, metalness: 0.5 }), i * (len / 3), 0.016, 0, false));
    }
    g.position.set(x, 0, z);
    g.rotation.y = rotY;
    room.add(g);
  }
  cableRun(1.5, -1.1, 13, 0);
  cableRun(1.5, 4.1, 13, 0);
  cableRun(8.2, 1.5, 5.6, Math.PI / 2);
  cableRun(-6.5, 1.5, 5.6, Math.PI / 2);

  // Anti-fatigue mats in front of the benches.
  const matMat = std(0x272c31, { roughness: 1 });
  for (const [mx, mz, mw] of [[-3.4, -2.2, 9.5], [-3.4, 3.0, 9.5], [7.4, 3.4, 3.4]]) {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(mw, 1.15), matMat);
    m.rotation.x = -Math.PI / 2;
    m.position.set(mx, 0.012, mz);
    m.receiveShadow = true;
    room.add(m);
  }

  // Walls: slate plaster, graphite cap and base. Tall back and sides,
  // low dollhouse curb at the front, same shell as the other rooms.
  const plasterTex = makeCanvas(512, 512, (c, w, h) => {
    c.fillStyle = "#e8ecee";
    c.fillRect(0, 0, w, h);
    let seed = 53;
    const rnd = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    for (let i = 0; i < 80; i++) {
      const x = rnd() * w, y = rnd() * h, r = 30 + rnd() * 90;
      const grad = c.createRadialGradient(x, y, 0, x, y, r);
      const tone = rnd() > 0.5 ? "170,182,192" : "255,255,255";
      grad.addColorStop(0, `rgba(${tone},.10)`);
      grad.addColorStop(1, `rgba(${tone},0)`);
      c.fillStyle = grad;
      c.beginPath(); c.arc(x, y, r, 0, 7); c.fill();
    }
    for (let s = 0; s < 2000; s++) {
      c.fillStyle = rnd() > 0.5 ? "rgba(90,100,110,.06)" : "rgba(255,255,255,.06)";
      c.fillRect(rnd() * w, rnd() * h, 1.5, 1.5);
    }
  });
  plasterTex.wrapS = plasterTex.wrapT = THREE.RepeatWrapping;
  plasterTex.repeat.set(3, 1);
  const wallMat = std(PALETTE.wall, { map: plasterTex, roughness: 0.95 });
  const trimMat = std(PALETTE.trim, { roughness: 0.6, metalness: 0.3 });
  room.add(box(ROOM_W + 2 * WALL_T, WALL_H, WALL_T, wallMat, 0, WALL_H / 2, -HZ - WALL_T / 2));
  room.add(box(WALL_T, WALL_H, ROOM_H, wallMat, -HX - WALL_T / 2, WALL_H / 2, 0));
  room.add(box(WALL_T, WALL_H, ROOM_H, wallMat, HX + WALL_T / 2, WALL_H / 2, 0));
  room.add(box(ROOM_W + 2 * WALL_T, 0.9, WALL_T, wallMat, 0, 0.45, HZ + WALL_T / 2));
  room.add(box(ROOM_W + 2 * WALL_T, 0.18, WALL_T + 0.15, trimMat, 0, WALL_H + 0.09, -HZ - WALL_T / 2));
  room.add(box(WALL_T + 0.15, 0.18, ROOM_H, trimMat, -HX - WALL_T / 2, WALL_H + 0.09, 0));
  room.add(box(WALL_T + 0.15, 0.18, ROOM_H, trimMat, HX + WALL_T / 2, WALL_H + 0.09, 0));
  room.add(box(ROOM_W, 0.26, 0.1, trimMat, 0, 0.13, -HZ + 0.05, false));
  room.add(box(0.1, 0.26, ROOM_H, trimMat, -HX + 0.05, 0.13, 0, false));
  room.add(box(0.1, 0.26, ROOM_H, trimMat, HX - 0.05, 0.13, 0, false));
  // Cyan pinstripe under the cap trim on the back wall.
  const pin = box(ROOM_W, 0.07, 0.04, stripMat, 0, WALL_H - 0.42, -HZ + 0.03, false);
  pin.castShadow = false;
  room.add(pin);

  // --- Pegboard wall (back, left half) --------------------------------
  // A framed pegboard panel with a regular hole grid and a row of
  // hanging tools: wrench, hammer, screwdrivers, pliers, a coiled
  // cable and small parts bins. All procedural, no logos.
  const pegTex = makeCanvas(512, 256, (c, w, h) => {
    c.fillStyle = "#7a5c38";
    c.fillRect(0, 0, w, h);
    c.fillStyle = "rgba(40,26,12,.85)";
    for (let y = 16; y < h; y += 32) {
      for (let x = 16; x < w; x += 32) {
        c.beginPath(); c.arc(x, y, 4.5, 0, 7); c.fill();
      }
    }
    c.fillStyle = "rgba(255,235,200,.07)";
    for (let i = 0; i < 300; i++) c.fillRect(Math.random() * w, Math.random() * h, 2, 2);
  });
  const peg = new THREE.Group();
  const pegPanel = new THREE.Mesh(
    new THREE.PlaneGeometry(7.6, 3.1),
    std(0xffffff, { map: pegTex, roughness: 0.9 })
  );
  pegPanel.position.set(0, 2.45, 0.03);
  pegPanel.receiveShadow = true;
  peg.add(pegPanel);
  peg.add(box(7.8, 0.14, 0.1, trimMat, 0, 4.06, 0.04));
  peg.add(box(7.8, 0.14, 0.1, trimMat, 0, 0.84, 0.04));
  peg.add(box(0.14, 3.36, 0.1, trimMat, -3.87, 2.45, 0.04));
  peg.add(box(0.14, 3.36, 0.1, trimMat, 3.87, 2.45, 0.04));
  const toolMetal = std(0xb8c0c8, { roughness: 0.35, metalness: 0.75 });
  const toolGrip = std(0xc2410c, { roughness: 0.8 });
  const toolGrip2 = std(0x0e7490, { roughness: 0.8 });
  function pegHook(x, y) {
    peg.add(box(0.05, 0.05, 0.22, toolMetal, x, y, 0.14, false));
  }
  // Wrench: handle plus open jaw ring.
  {
    const g = new THREE.Group();
    g.add(box(0.11, 0.85, 0.05, toolMetal, 0, -0.2, 0));
    const jaw = new THREE.Mesh(new THREE.TorusGeometry(0.14, 0.055, 8, 14, Math.PI * 1.5), toolMetal);
    jaw.position.y = 0.32;
    jaw.rotation.z = Math.PI * 0.75;
    g.add(jaw);
    g.position.set(-3.1, 3.15, 0.16);
    peg.add(g);
    pegHook(-3.1, 3.62);
  }
  // Hammer.
  {
    const g = new THREE.Group();
    g.add(box(0.09, 0.95, 0.05, std(0xa97c50, { roughness: 0.9 }), 0, -0.25, 0));
    g.add(box(0.42, 0.14, 0.09, toolMetal, 0, 0.3, 0));
    g.position.set(-2.35, 3.1, 0.16);
    peg.add(g);
    pegHook(-2.35, 3.6);
  }
  // Screwdrivers in a row, alternating grip colors.
  for (let i = 0; i < 4; i++) {
    const g = new THREE.Group();
    g.add(cyl(0.055, 0.065, 0.34, i % 2 ? toolGrip2 : toolGrip, 0, 0.12, 0, 10));
    g.add(cyl(0.018, 0.018, 0.42, toolMetal, 0, -0.26, 0, 8));
    g.position.set(-1.55 + i * 0.42, 3.2, 0.16);
    peg.add(g);
    pegHook(-1.55 + i * 0.42, 3.55);
  }
  // Pliers.
  {
    const g = new THREE.Group();
    const h1 = box(0.08, 0.5, 0.05, toolGrip, -0.07, -0.22, 0);
    h1.rotation.z = 0.16;
    const h2 = box(0.08, 0.5, 0.05, toolGrip, 0.07, -0.22, 0);
    h2.rotation.z = -0.16;
    g.add(h1, h2);
    g.add(box(0.07, 0.34, 0.05, toolMetal, -0.03, 0.24, 0));
    g.add(box(0.07, 0.34, 0.05, toolMetal, 0.03, 0.24, 0));
    g.position.set(0.35, 3.05, 0.16);
    peg.add(g);
    pegHook(0.35, 3.55);
  }
  // Coiled cable on a hook.
  {
    const coil = new THREE.Mesh(new THREE.TorusGeometry(0.3, 0.055, 8, 22), std(0x1f2937, { roughness: 0.7 }));
    coil.position.set(1.25, 3.0, 0.18);
    coil.castShadow = true;
    peg.add(coil);
    const coil2 = new THREE.Mesh(new THREE.TorusGeometry(0.22, 0.05, 8, 20), std(0x0e7490, { roughness: 0.7 }));
    coil2.position.set(1.25, 3.0, 0.24);
    peg.add(coil2);
    pegHook(1.25, 3.42);
  }
  // Tape roll and a level.
  {
    const tape = new THREE.Mesh(new THREE.TorusGeometry(0.16, 0.07, 8, 18), std(0xfacc15, { roughness: 0.6 }));
    tape.position.set(2.05, 3.25, 0.16);
    peg.add(tape);
    peg.add(box(1.15, 0.11, 0.06, std(0xfacc15, { roughness: 0.6 }), 2.55, 2.45, 0.14));
    peg.add(cyl(0.035, 0.035, 0.03, ledMat, 2.55, 2.45, 0.18, 10));
  }
  // Parts bins along the pegboard foot.
  const binCols = [0x0e7490, 0x334155, 0xb45309, 0x475569];
  for (let i = 0; i < 5; i++) {
    peg.add(box(0.62, 0.3, 0.3, std(binCols[i % 4], { roughness: 0.8 }), -3.1 + i * 1.45, 1.12, 0.22));
    peg.add(box(0.5, 0.08, 0.05, std(0xe2e8f0, { roughness: 0.7 }), -3.1 + i * 1.45, 1.2, 0.38, false));
  }
  peg.position.set(-5.9, 0, -HZ + 0.04);
  room.add(peg);
  markProp(peg);

  // --- Circuit-board accent wall (back, right half) ------------------
  // A big dark board etched with cyan traces, pads and chips - the
  // room's signature wall graphic, drawn on a canvas texture.
  const circuitTex = makeCanvas(512, 320, (c, w, h) => {
    c.fillStyle = "#0f2a33";
    c.fillRect(0, 0, w, h);
    let seed = 29;
    const rnd = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    c.strokeStyle = "rgba(34,211,238,.75)";
    c.lineWidth = 3;
    for (let i = 0; i < 42; i++) {
      const x = Math.floor(rnd() * 16) * 32, y = Math.floor(rnd() * 10) * 32;
      c.beginPath();
      c.moveTo(x, y);
      c.lineTo(x + (rnd() > 0.5 ? 64 + rnd() * 96 : 0), y);
      c.lineTo(x + (rnd() > 0.5 ? 64 + rnd() * 96 : 0), y + (rnd() > 0.5 ? 48 : -48));
      c.stroke();
      c.fillStyle = "#a5f3fc";
      c.beginPath(); c.arc(x, y, 5, 0, 7); c.fill();
    }
    c.fillStyle = "rgba(148,163,184,.9)";
    for (let i = 0; i < 9; i++) {
      const x = 30 + rnd() * (w - 110), y = 24 + rnd() * (h - 70);
      c.fillRect(x, y, 44 + rnd() * 40, 26 + rnd() * 18);
      c.fillStyle = "rgba(15,42,51,.9)";
      c.fillRect(x + 5, y + 5, 12, 8);
      c.fillStyle = "rgba(148,163,184,.9)";
    }
    c.strokeStyle = "rgba(34,211,238,.35)";
    c.lineWidth = 6;
    c.strokeRect(8, 8, w - 16, h - 16);
  });
  const circuit = new THREE.Group();
  const circuitPanel = new THREE.Mesh(
    new THREE.PlaneGeometry(5.6, 3.5),
    std(0xffffff, { map: circuitTex, roughness: 0.55 })
  );
  circuitPanel.position.set(0, 2.5, 0.03);
  circuitPanel.receiveShadow = true;
  circuit.add(circuitPanel);
  circuit.add(box(5.8, 0.14, 0.1, trimMat, 0, 4.32, 0.04));
  circuit.add(box(5.8, 0.14, 0.1, trimMat, 0, 0.68, 0.04));
  circuit.add(box(0.14, 3.78, 0.1, trimMat, -2.87, 2.5, 0.04));
  circuit.add(box(0.14, 3.78, 0.1, trimMat, 2.87, 2.5, 0.04));
  // Two live LEDs pinned on the board face.
  for (const [lx, ly, m] of [[-2.2, 3.9, ledMat], [2.3, 1.15, ledAmberMat], [0.4, 4.0, ledMat]]) {
    const led = new THREE.Mesh(new THREE.SphereGeometry(0.05, 8, 8), m);
    led.position.set(lx, ly, 0.1);
    circuit.add(led);
  }
  circuit.position.set(6.4, 0, -HZ + 0.04);
  room.add(circuit);
  markProp(circuit);

  // --- Server racks (right wall) --------------------------------------
  // Two tall racks with vented doors, rows of unit slots and blinking
  // status LEDs, plus a cable bundle dropping to the floor channel.
  function serverRack(z, seedOff) {
    const g = new THREE.Group();
    const shell = std(0x1c2025, { roughness: 0.55, metalness: 0.4 });
    g.add(box(1.15, 3.6, 1.7, shell, 0, 1.8, 0));
    g.add(box(0.06, 3.3, 1.5, std(0x111417, { roughness: 0.7 }), -0.58, 1.8, 0, false));
    // Unit slots on the room-facing side.
    for (let u = 0; u < 9; u++) {
      const uy = 0.45 + u * 0.36;
      g.add(box(0.04, 0.26, 1.34, std(u % 3 === 0 ? 0x2b3138 : 0x242a30, { roughness: 0.6, metalness: 0.3 }), -0.6, uy, 0, false));
      const led = new THREE.Mesh(
        new THREE.SphereGeometry(0.028, 8, 8),
        (u + seedOff) % 4 === 0 ? ledAmberMat : ledMat
      );
      led.position.set(-0.63, uy + 0.05, -0.5);
      g.add(led);
      const led2 = new THREE.Mesh(new THREE.SphereGeometry(0.02, 8, 8), ledMat);
      led2.position.set(-0.63, uy + 0.05, -0.36);
      g.add(led2);
      g.add(box(0.03, 0.03, 0.7, std(0x0c0e10, { roughness: 0.8 }), -0.61, uy - 0.05, 0.25, false));
    }
    // Top cable bundle curving down the back.
    for (let i = 0; i < 3; i++) {
      const cable = cyl(0.03, 0.03, 0.9, std([0x0e7490, 0xb45309, 0x334155][i], { roughness: 0.7 }), 0.3, 3.95, -0.5 + i * 0.22, 6);
      cable.rotation.z = 0.5;
      g.add(cable);
    }
    g.position.set(HX - 0.75, 0, z);
    room.add(g);
    markProp(g);
    return g;
  }
  serverRack(-4.2, 0);
  serverRack(-2.2, 2);
  // A short network switch stack beside the racks.
  {
    const g = new THREE.Group();
    for (let i = 0; i < 3; i++) {
      g.add(box(1.0, 0.18, 1.3, std(0x242a30, { roughness: 0.6, metalness: 0.3 }), 0, 0.35 + i * 0.22, 0));
      for (let p = 0; p < 6; p++) {
        g.add(box(0.03, 0.06, 0.13, ledMat, -0.51, 0.35 + i * 0.22, -0.45 + p * 0.18, false));
      }
    }
    g.add(box(1.1, 0.22, 1.4, std(0x1c2025, { roughness: 0.6 }), 0, 0.11, 0));
    g.position.set(HX - 0.75, 0, -0.6);
    room.add(g);
    markProp(g);
  }

  // --- Workbenches ------------------------------------------------------
  // Long benches: wood top on graphite legs, a lower shelf, monitor
  // arms with glowing screens, keyboards, mugs and desk clutter.
  const benchTopMat = std(PALETTE.benchTop, { roughness: 0.62 });
  const benchLegMat = std(PALETTE.benchLeg, { roughness: 0.55, metalness: 0.45 });
  const keyMat = std(0xd7dde3, { roughness: 0.7 });
  const keyBaseMat = std(0x2b3138, { roughness: 0.6 });
  const mugCols = [0xc2410c, 0x0e7490, 0x475569, 0xb45309];

  function monitor(x, z, yaw, seedTone, tilt = 0) {
    const g = new THREE.Group();
    g.add(cyl(0.16, 0.2, 0.04, benchLegMat, 0, 0.02, 0, 12));
    g.add(box(0.07, 0.42, 0.07, benchLegMat, 0, 0.24, -0.03));
    const scr = new THREE.Group();
    scr.add(box(1.06, 0.66, 0.05, std(0x14171a, { roughness: 0.4 }), 0, 0, 0));
    const face = new THREE.Mesh(new THREE.PlaneGeometry(0.98, 0.58), screenMat(seedTone));
    face.position.z = 0.028;
    scr.add(face);
    scr.position.set(0, 0.78, 0);
    scr.rotation.x = tilt;
    g.add(scr);
    g.position.set(x, 0.92, z);
    g.rotation.y = yaw;
    return g;
  }
  function keyboard(x, z, yaw) {
    const g = new THREE.Group();
    g.add(box(0.78, 0.035, 0.28, keyBaseMat, 0, 0.018, 0));
    for (let r = 0; r < 3; r++) {
      for (let k = 0; k < 9; k++) {
        g.add(box(0.065, 0.02, 0.06, keyMat, -0.32 + k * 0.08, 0.045, -0.08 + r * 0.08, false));
      }
    }
    g.add(box(0.34, 0.02, 0.06, keyMat, 0, 0.045, 0.1, false));
    g.position.set(x, 0.92, z);
    g.rotation.y = yaw;
    return g;
  }
  function taskLamp(x, z, yaw) {
    const g = new THREE.Group();
    g.add(cyl(0.11, 0.13, 0.04, benchLegMat, 0, 0.02, 0, 12));
    const arm1 = box(0.05, 0.62, 0.05, benchLegMat, 0, 0.33, 0);
    arm1.rotation.z = 0.35;
    g.add(arm1);
    const arm2 = box(0.05, 0.55, 0.05, benchLegMat, 0.16, 0.78, 0);
    arm2.rotation.z = -0.7;
    g.add(arm2);
    const head = new THREE.Group();
    const shade = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.16, 0.2, 14, 1, true), std(0x2b3138, { roughness: 0.45, metalness: 0.5, side: THREE.DoubleSide }));
    head.add(shade);
    const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.055, 10, 10), lampGlowMat);
    bulb.position.y = -0.07;
    head.add(bulb);
    head.position.set(0.34, 0.92, 0);
    head.rotation.z = 0.7;
    g.add(head);
    g.position.set(x, 0.92, z);
    g.rotation.y = yaw;
    return g;
  }
  function stool(x, z, tone = 0) {
    const g = new THREE.Group();
    const seat = cyl(0.27, 0.27, 0.07, std(tone ? 0x0e7490 : 0x37404a, { roughness: 0.7 }), 0, 0.62, 0, 18);
    g.add(seat);
    g.add(cyl(0.05, 0.05, 0.55, benchLegMat, 0, 0.3, 0, 10));
    const ring = new THREE.Mesh(new THREE.TorusGeometry(0.24, 0.025, 8, 20), benchLegMat);
    ring.rotation.x = Math.PI / 2;
    ring.position.y = 0.22;
    g.add(ring);
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * Math.PI * 2 + 0.4;
      const leg = cyl(0.025, 0.025, 0.34, benchLegMat, Math.cos(a) * 0.2, 0.06, Math.sin(a) * 0.2, 6);
      leg.rotation.z = Math.cos(a) * 0.5;
      leg.rotation.x = -Math.sin(a) * 0.5;
      g.add(leg);
    }
    g.position.set(x, 0, z);
    room.add(g);
    markProp(g);
    return g;
  }

  function workbench(x, z, len, seedBase) {
    const g = new THREE.Group();
    g.add(box(len, 0.09, 1.25, benchTopMat, 0, 0.875, 0));
    g.add(box(len - 0.3, 0.06, 1.0, benchLegMat, 0, 0.28, 0));
    for (const sx of [-1, 1]) {
      g.add(box(0.09, 0.84, 0.09, benchLegMat, sx * (len / 2 - 0.18), 0.42, -0.48));
      g.add(box(0.09, 0.84, 0.09, benchLegMat, sx * (len / 2 - 0.18), 0.42, 0.48));
    }
    // Back cable tray with a power strip and its amber switch light.
    g.add(box(len - 0.6, 0.1, 0.14, benchLegMat, 0, 0.99, -0.52, false));
    g.add(box(0.5, 0.06, 0.1, std(0xe2e8f0, { roughness: 0.6 }), -len / 4, 1.06, -0.52, false));
    const sw = new THREE.Mesh(new THREE.SphereGeometry(0.022, 8, 8), ledAmberMat);
    sw.position.set(-len / 4 + 0.18, 1.1, -0.52);
    g.add(sw);
    // Two stations per bench: monitor, keyboard, lamp, mug, clutter.
    const stations = len >= 7 ? [-len / 4 - 0.4, len / 4 + 0.2] : [0];
    stations.forEach((sx, si) => {
      g.add(monitor(sx, -0.28, 0, seedBase + si * 3));
      g.add(keyboard(sx, 0.28, 0));
      g.add(taskLamp(sx - 0.85, -0.35, 0.5));
      g.add(cyl(0.055, 0.045, 0.11, std(mugCols[(seedBase + si) % 4], { roughness: 0.6 }), sx + 0.72, 0.975, 0.3, 10));
      // Notebook and a small parts tray.
      const nb = box(0.42, 0.02, 0.3, std(0xe8e2d2, { roughness: 0.95 }), sx + 0.68, 0.93, -0.18, false);
      nb.rotation.y = 0.3;
      g.add(nb);
      g.add(box(0.34, 0.05, 0.24, std(0x475569, { roughness: 0.8 }), sx - 0.68, 0.945, 0.32, false));
      for (let b = 0; b < 4; b++) {
        g.add(cyl(0.018, 0.018, 0.03, toolMetal, sx - 0.76 + (b % 2) * 0.14, 0.98, 0.26 + Math.floor(b / 2) * 0.1, 6));
      }
    });
    g.position.set(x, 0, z);
    room.add(g);
    markProp(g);
    return g;
  }
  workbench(-3.4, -3.55, 9.6, 1);
  workbench(-3.4, 1.65, 9.6, 5);
  stool(-4.9, -2.15, 0);
  stool(-1.6, -2.15, 1);
  stool(-4.9, 3.05, 1);
  stool(-1.6, 3.05, 0);
  stool(1.9, -2.15, 1);
  stool(1.9, 3.05, 0);

  // A standing desk along the left wall with a wide monitor.
  {
    const g = new THREE.Group();
    g.add(box(1.1, 0.08, 3.6, benchTopMat, 0, 1.12, 0));
    for (const sz of [-1, 1]) {
      g.add(box(0.08, 1.08, 0.08, benchLegMat, -0.42, 0.54, sz * 1.62));
      g.add(box(0.08, 1.08, 0.08, benchLegMat, 0.42, 0.54, sz * 1.62));
    }
    const mon = monitor(0, 0, Math.PI / 2, 9);
    mon.position.set(-0.25, 1.16, 0);
    g.add(mon);
    const kb = keyboard(0, 0, Math.PI / 2);
    kb.position.set(0.28, 1.16, 0);
    g.add(kb);
    g.add(taskLamp(0, -1.45, -0.6));
    g.children[g.children.length - 1].position.y = 1.16;
    g.position.set(-HX + 0.85, 0, 0.4);
    room.add(g);
    markProp(g);
  }

  // --- Soldering and 3D-printer corner (front right) -------------------
  // A corner bench: printer with frame, bed, extruder and filament
  // spool on one side; soldering station with iron stand, board,
  // helping-hands and a fume fan on the other.
  {
    const g = new THREE.Group();
    g.add(box(3.6, 0.09, 1.3, benchTopMat, 0, 0.875, 0));
    for (const sx of [-1, 1]) {
      g.add(box(0.09, 0.84, 0.09, benchLegMat, sx * 1.62, 0.42, -0.5));
      g.add(box(0.09, 0.84, 0.09, benchLegMat, sx * 1.62, 0.42, 0.5));
    }
    g.add(box(3.3, 0.06, 1.05, benchLegMat, 0, 0.28, 0));
    // 3D printer (left half of the bench).
    const printer = new THREE.Group();
    const frameMat = std(0x1f2937, { roughness: 0.45, metalness: 0.55 });
    printer.add(box(0.95, 0.07, 0.85, frameMat, 0, 0.035, 0));
    for (const sx of [-1, 1]) printer.add(box(0.06, 1.0, 0.06, frameMat, sx * 0.42, 0.55, -0.36));
    printer.add(box(0.9, 0.06, 0.06, frameMat, 0, 1.06, -0.36));
    printer.add(box(0.06, 1.0, 0.06, frameMat, -0.42, 0.55, 0.36));
    printer.add(box(0.06, 1.0, 0.06, frameMat, 0.42, 0.55, 0.36));
    printer.add(box(0.8, 0.05, 0.7, std(0x111827, { roughness: 0.3 }), 0, 0.1, 0)); // bed
    // A half-printed little boat-like form on the bed.
    const print = box(0.3, 0.16, 0.18, std(0x22d3ee, { roughness: 0.6 }), 0, 0.2, 0);
    printer.add(print);
    printer.add(box(0.34, 0.05, 0.22, std(0x164e63, { roughness: 0.6 }), 0, 0.14, 0));
    // Gantry bar + extruder block.
    printer.add(box(0.86, 0.07, 0.09, frameMat, 0, 0.78, 0));
    printer.add(box(0.16, 0.18, 0.14, std(0x374151, { roughness: 0.5, metalness: 0.4 }), 0.08, 0.66, 0));
    printer.add(cyl(0.012, 0.03, 0.08, toolMetal, 0.08, 0.53, 0, 8));
    // Filament spool on a side arm.
    const spool = new THREE.Mesh(new THREE.TorusGeometry(0.19, 0.07, 10, 22), std(0xf59e0b, { roughness: 0.55 }));
    spool.position.set(0.68, 0.78, -0.3);
    spool.rotation.y = Math.PI / 2;
    spool.castShadow = true;
    printer.add(spool);
    const spoolArm = cyl(0.03, 0.03, 0.3, frameMat, 0.55, 0.78, -0.3, 8);
    spoolArm.rotation.z = Math.PI / 2;
    printer.add(spoolArm);
    printer.position.set(-0.95, 0.92, 0);
    g.add(printer);
    // Soldering station (right half).
    const solder = new THREE.Group();
    solder.add(box(0.62, 0.02, 0.44, std(0x14532d, { roughness: 0.7 }), 0, 0.01, 0.05, false)); // board mat
    const pcb = box(0.4, 0.02, 0.28, std(0x166534, { roughness: 0.55 }), 0, 0.03, 0.05, false);
    solder.add(pcb);
    for (let i = 0; i < 5; i++) {
      solder.add(box(0.07, 0.025, 0.05, std(0x111827, { roughness: 0.5 }), -0.14 + (i % 3) * 0.13, 0.05, 0.0 + Math.floor(i / 3) * 0.12, false));
    }
    // Iron in its coil stand.
    const stand = new THREE.Mesh(new THREE.TorusGeometry(0.09, 0.02, 8, 16), toolMetal);
    stand.position.set(0.48, 0.06, -0.2);
    stand.rotation.x = Math.PI / 2;
    solder.add(stand);
    const iron = cyl(0.016, 0.028, 0.42, std(0x1f2937, { roughness: 0.6 }), 0.42, 0.12, -0.12, 8);
    iron.rotation.z = 1.1;
    iron.rotation.x = 0.4;
    solder.add(iron);
    // Brass sponge tin and solder wire spool.
    solder.add(cyl(0.07, 0.07, 0.04, std(0xc9a24a, { roughness: 0.4, metalness: 0.7 }), 0.48, 0.02, 0.28, 12));
    solder.add(cyl(0.06, 0.06, 0.1, toolMetal, -0.48, 0.05, -0.25, 12));
    // Fume fan: frame + dark grille disc.
    const fan = new THREE.Group();
    fan.add(box(0.3, 0.3, 0.08, std(0x1f2937, { roughness: 0.6 }), 0, 0.15, 0));
    const grille = cyl(0.11, 0.11, 0.02, std(0x0b0e11, { roughness: 0.8 }), 0, 0.15, 0.05, 18);
    grille.rotation.x = Math.PI / 2;
    fan.add(grille);
    fan.position.set(-0.45, 0, -0.32);
    fan.rotation.y = 0.5;
    solder.add(fan);
    solder.position.set(0.95, 0.92, 0);
    g.add(solder);
    g.add(taskLamp(-1.55, -0.4, 0.4));
    g.position.set(7.55, 0, 4.35);
    g.rotation.y = Math.PI; // face into the room
    room.add(g);
    markProp(g);
  }
  stool(6.6, 3.15, 0);
  stool(8.6, 3.15, 1);

  // Rolling cart with drawers near the benches.
  {
    const g = new THREE.Group();
    g.add(box(0.95, 0.08, 0.6, benchLegMat, 0, 0.78, 0));
    for (let i = 0; i < 3; i++) {
      g.add(box(0.85, 0.18, 0.52, std(i === 1 ? 0x0e7490 : 0x39424c, { roughness: 0.65 }), 0, 0.18 + i * 0.21, 0));
      g.add(box(0.3, 0.035, 0.03, toolMetal, 0, 0.2 + i * 0.21, 0.28, false));
    }
    for (const [sx, sz] of [[-0.38, -0.22], [0.38, -0.22], [-0.38, 0.22], [0.38, 0.22]]) {
      g.add(cyl(0.055, 0.055, 0.06, std(0x14171a, { roughness: 0.6 }), sx, 0.03, sz, 10));
    }
    // Parts organizer and a handheld meter on top.
    g.add(box(0.4, 0.12, 0.3, std(0xe2e8f0, { roughness: 0.7 }), -0.2, 0.88, 0, false));
    g.add(box(0.16, 0.05, 0.26, std(0xf59e0b, { roughness: 0.6 }), 0.28, 0.85, 0, false));
    g.position.set(3.6, 0, -0.6);
    g.rotation.y = -0.25;
    room.add(g);
    markProp(g);
  }

  // Whiteboard on the left wall with a sketchy diagram (lines only,
  // no words) and a marker tray.
  {
    const boardTex = makeCanvas(384, 256, (c, w, h) => {
      c.fillStyle = "#f4f7f8";
      c.fillRect(0, 0, w, h);
      c.strokeStyle = "rgba(14,116,144,.8)";
      c.lineWidth = 3;
      c.strokeRect(28, 30, 90, 60);
      c.strokeRect(168, 30, 90, 60);
      c.beginPath(); c.moveTo(118, 60); c.lineTo(168, 60); c.stroke();
      c.beginPath(); c.moveTo(213, 90); c.lineTo(213, 140); c.stroke();
      c.strokeRect(150, 140, 126, 62);
      c.strokeStyle = "rgba(194,65,12,.75)";
      c.beginPath(); c.arc(70, 165, 34, 0, 7); c.stroke();
      c.beginPath(); c.moveTo(70, 131); c.lineTo(70, 199); c.moveTo(36, 165); c.lineTo(104, 165); c.stroke();
      c.strokeStyle = "rgba(51,65,85,.6)";
      c.lineWidth = 2;
      for (let y = 222; y < 248; y += 9) {
        c.beginPath(); c.moveTo(28, y); c.lineTo(28 + 120 + ((y * 13) % 60), y); c.stroke();
      }
    });
    const g = new THREE.Group();
    const board = new THREE.Mesh(new THREE.PlaneGeometry(3.4, 2.25), std(0xffffff, { map: boardTex, roughness: 0.35 }));
    board.rotation.y = Math.PI / 2;
    board.position.set(0, 2.5, 0);
    g.add(board);
    g.add(box(0.08, 2.4, 3.55, trimMat, -0.03, 2.5, 0, false));
    g.add(box(0.16, 0.06, 1.2, trimMat, 0.08, 1.32, 0, false));
    const marker1 = cyl(0.02, 0.02, 0.16, std(0xc2410c, { roughness: 0.6 }), 0.08, 1.38, -0.2, 8);
    marker1.rotation.x = Math.PI / 2;
    g.add(marker1);
    const marker2 = cyl(0.02, 0.02, 0.16, std(0x0e7490, { roughness: 0.6 }), 0.08, 1.38, 0.05, 8);
    marker2.rotation.x = Math.PI / 2;
    g.add(marker2);
    g.position.set(-HX + 0.05, 0, -3.4);
    room.add(g);
    markProp(g);
  }

  // Shelf unit on the left wall: bins, boxes and a spare monitor.
  {
    const g = new THREE.Group();
    const shelfMat = std(0x2c333a, { roughness: 0.6, metalness: 0.3 });
    for (let s = 0; s < 3; s++) g.add(box(0.55, 0.06, 3.2, shelfMat, 0, 0.7 + s * 0.85, 0));
    for (const sz of [-1.55, 1.55]) {
      g.add(box(0.5, 2.5, 0.06, shelfMat, 0, 1.25, sz));
    }
    const cols = [0x0e7490, 0x475569, 0xb45309, 0x334155, 0x7c2d12];
    let seed = 7;
    const rnd = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    for (let s = 0; s < 3; s++) {
      for (let i = 0; i < 3; i++) {
        if (s === 2 && i === 1) continue; // spare monitor slot
        g.add(box(0.42, 0.34 + rnd() * 0.14, 0.62, std(cols[(s * 3 + i) % 5], { roughness: 0.85 }), 0, 0.92 + s * 0.85, -1.05 + i * 1.05));
      }
    }
    const spare = box(0.06, 0.62, 1.0, std(0x14171a, { roughness: 0.4 }), 0, 2.95 - 0.85, 0);
    g.add(spare);
    g.position.set(-HX + 0.45, 0, 2.6);
    room.add(g);
    markProp(g);
  }

  // A couple of floor plants soften the front corners (accurate
  // scale: potted, not trees).
  function pottedPlant(x, z, s = 1) {
    const g = new THREE.Group();
    g.add(cyl(0.3 * s, 0.24 * s, 0.5 * s, std(0x334155, { roughness: 0.9 }), 0, 0.25 * s, 0, 12));
    g.add(cyl(0.05 * s, 0.07 * s, 0.8 * s, std(0x5b4632, { roughness: 1 }), 0, 0.85 * s, 0, 8));
    const leafMat = std(0x3f7a4d, { roughness: 0.9 });
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      const leaf = new THREE.Mesh(new THREE.SphereGeometry(0.4 * s, 8, 6), leafMat);
      leaf.scale.set(1.3, 0.4, 0.65);
      leaf.position.set(Math.cos(a) * 0.4 * s, 1.35 * s, Math.sin(a) * 0.4 * s);
      leaf.rotation.y = -a;
      leaf.castShadow = true;
      g.add(leaf);
    }
    g.position.set(x, 0, z);
    room.add(g);
  }
  pottedPlant(-9.1, 5.3, 1.05);
  pottedPlant(-9.1, -5.3, 0.9);

  // --- Avatars ---------------------------------------------------------
  // The same fluffy muse creature as the cafe and lobby views: smooth
  // pale face, no ears, color cap, little arms and feet. Identical
  // geometry and materials so an agent looks the same in every room.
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
    if (ci.mode === "resident") return " - awake";
    if (ci.mode === "interval" && av.checkAnchor) {
      const remain = checkRemainMs(ci, av.checkAnchor, nowMs);
      return remain < 1000 ? " - checking..." : " - " + fmtCountdown(remain);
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
      new THREE.MeshBasicMaterial({ color: 0x0e7490, transparent: true, opacity: 0, side: THREE.DoubleSide })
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
    color: 0x0e7490, transparent: true, opacity: 0.5, side: THREE.DoubleSide,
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
  // Tap (not drag) resolves avatars first, then props, then open
  // floor. Prop and floor taps focus the camera and report through
  // onFloor with server coordinates, like the lobby view.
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
      const hp = pHits[0].point;
      const sx = Math.round(hp.x / PX + 500);
      const sy = Math.round(hp.z / PX + 310);
      return { kind: "prop", x: sx, y: sy, world: hp.clone() };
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
    new THREE.MeshBasicMaterial({ color: 0x22d3ee, transparent: true, opacity: 0.85, side: THREE.DoubleSide })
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
      } else if (hit.kind === "prop" || hit.kind === "floor") {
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
      for (const pl of taskLights) pl.intensity = poolBase * fl;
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
