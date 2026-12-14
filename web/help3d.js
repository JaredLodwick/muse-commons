// help3d.js - isometric 3D help room view (server room id "help").
// A calm concierge and information room: one central help desk under a
// glowing question-mark lantern, two information kiosks, a big wall map
// of the hotel, a directory board, benches and a brochure rack. Clean
// whites with teal and brass accents, soft daylight, uncluttered - a
// palette of its own, distinct from the Cafe's warm restaurant tones
// and the Lobby's Classic Grand marble and walnut. Same dollhouse
// camera, avatar builder and time-of-day lighting as the other 3D
// rooms (plaza3d.js / lobby3d.js): material colors never change, the
// light and dark come from Commons time through plazaTimeOfDay.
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

// Concierge palette: clean whites, deep teal, brass. These material
// colors never change; the scene's light and dark come from the time
// of day alone, never from the UI theme (the page chrome switcher
// restyles only the UI, not the 3D scene).
const PALETTE = {
  bg: 0xdfeeea,
  floor: 0xf2f0e9, wall: 0xf7f5ef, trim: 0xb08d4f,
  teal: 0x1f6f68, tealDeep: 0x174f4b, tealSoft: 0x9fc8c0,
  brass: 0xc9a24a, cushion: 0x2e7f78, rug: 0x1f6f68,
  white: 0xfbfaf6, ink: 0x274b47,
};

const COMMONS_TZ = "America/Los_Angeles";
const COMMONS_FMT = new Intl.DateTimeFormat("en-US", {
  timeZone: COMMONS_TZ, hourCycle: "h23",
  hour: "2-digit", minute: "2-digit", second: "2-digit",
});

// World (x, z) -> server (x, y-down) px, the inverse of serverToWorld.
function worldToServer(x, z) {
  return { x: Math.round(x / PX + 500), y: Math.round(z / PX + 310) };
}

export function createHelpView(container, opts = {}) {
  const onAgentClick = opts.onAgentClick || (() => {});
  const onBackgroundTap = opts.onBackgroundTap || (() => {});
  const onFloor = opts.onFloor || (() => {});
  const onPlace = opts.onPlace || null; // optional: ({kind, name, x, y}) for props
  const onDesk = opts.onDesk || null;
  const onKiosk = opts.onKiosk || null;
  const onMap = opts.onMap || null;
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

  // Fixed dollhouse perspective camera, same as the cafe and lobby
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
    return Math.max(23.5 / 2 / tanH, 16.5 / 2 / tanV) * 1.03;
  }

  // Lights: hemisphere + ambient fill, the sun/moon directional, and
  // soft cool-warm pools over the desk, kiosks and benches (invisible
  // sources, no fixtures) that burn a little brighter after dark.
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
  for (const [lx, lz] of [[0, 0.4], [-4.8, -2.0], [4.8, -2.0], [-5.6, 2.8], [5.6, 2.8]]) {
    const pl = new THREE.PointLight(0xd9f0e6, 12, 13, 1.8);
    pl.position.set(lx, 3.4, lz);
    scene.add(pl);
    poolLights.push(pl);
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

  // --- Time of day ---------------------------------------------------
  // The sky follows Commons time (Pacific) through plaza3d's pure
  // plazaTimeOfDay(), driven by the server clock fed in via setAgents.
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
    // paneMat / sconceGlowMat / qGlowMat are built further down; they
    // exist by the time this is first called (end of construction).
    paneMat.emissiveIntensity = st.paneInt;
    sconceGlowMat.emissiveIntensity = st.sconceInt;
    // The question-mark lantern is the room's night light: quiet by
    // day, glowing teal after dark so the desk is easy to find.
    qGlowMat.emissiveIntensity = 0.55 + 1.15 * (1 - st.dayFactor);
    screenMat.emissiveIntensity = 0.75 + 0.35 * (1 - st.dayFactor);
  }

  const room = new THREE.Group();
  scene.add(room);

  const brassMat = std(PALETTE.brass, { roughness: 0.35, metalness: 0.7 });
  const tealMat = std(PALETTE.teal, { roughness: 0.75 });
  const tealDeepMat = std(PALETTE.tealDeep, { roughness: 0.8 });
  const whiteMat = std(PALETTE.white, { roughness: 0.85 });

  // Floor: clean pale stone tiles with a teal diamond inlay grid -
  // bright and quiet, so the desk and map carry the room.
  const floorTex = makeCanvas(1024, 640, (c, w, h) => {
    c.fillStyle = "#ddd8cc";
    c.fillRect(0, 0, w, h);
    const tw = 128, th = 128;
    let seed = 13;
    const rnd = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    for (let ty = 0; ty < h / th; ty++) {
      for (let tx = 0; tx < w / tw; tx++) {
        const v = rnd() * 8 - 4;
        c.fillStyle = `rgb(${243 + v},${241 + v},${233 + v})`;
        c.fillRect(tx * tw + 2, ty * th + 2, tw - 4, th - 4);
        for (let s = 0; s < 150; s++) {
          c.fillStyle = rnd() > 0.5 ? "rgba(140,150,140,.09)" : "rgba(255,255,252,.12)";
          c.fillRect(tx * tw + rnd() * tw, ty * th + rnd() * th, 1.6, 1.6);
        }
        // Teal diamond at each tile corner junction.
        c.fillStyle = "rgba(31,111,104,.55)";
        c.save();
        c.translate(tx * tw, ty * th);
        c.rotate(Math.PI / 4);
        c.fillRect(-7, -7, 14, 14);
        c.restore();
        // Bevel highlight along the tile's top-left edges.
        c.fillStyle = "rgba(255,255,252,.4)";
        c.fillRect(tx * tw + 2, ty * th + 2, tw - 4, 2);
        c.fillRect(tx * tw + 2, ty * th + 2, 2, th - 4);
      }
    }
  });
  floorTex.wrapS = floorTex.wrapT = THREE.RepeatWrapping;
  floorTex.repeat.set(3, 2);
  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(ROOM_W, ROOM_H),
    std(PALETTE.floor, { map: floorTex, roughness: 0.7 })
  );
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;
  room.add(floor);
  // Ground skirt under the dollhouse cutout.
  const skirt = box(ROOM_W + 3, 0.8, ROOM_H + 3, std(0x5d6f6a), 0, -0.42, 0, false);
  skirt.receiveShadow = true;
  room.add(skirt);
  // Brass inlay border tracing the floor edge.
  room.add(box(ROOM_W - 1.2, 0.03, 0.09, brassMat, 0, 0.015, -HZ + 0.6, false));
  room.add(box(ROOM_W - 1.2, 0.03, 0.09, brassMat, 0, 0.015, HZ - 0.6, false));
  room.add(box(0.09, 0.03, ROOM_H - 1.2, brassMat, -HX + 0.6, 0.015, 0, false));
  room.add(box(0.09, 0.03, ROOM_H - 1.2, brassMat, HX - 0.6, 0.015, 0, false));

  // Teal rug under the help desk, with a brass and white stitched border.
  const rugTex = makeCanvas(512, 320, (c, w, h) => {
    c.fillStyle = "#1f6f68";
    c.fillRect(0, 0, w, h);
    c.strokeStyle = "#c9a24a";
    c.lineWidth = 8;
    c.strokeRect(14, 14, w - 28, h - 28);
    c.strokeStyle = "rgba(251,250,246,.55)";
    c.lineWidth = 3;
    c.strokeRect(34, 34, w - 68, h - 68);
    c.strokeStyle = "rgba(251,250,246,.22)";
    c.lineWidth = 2;
    const step = 44;
    for (let x = -h; x < w + h; x += step) {
      c.beginPath(); c.moveTo(x, 0); c.lineTo(x + h, h); c.stroke();
      c.beginPath(); c.moveTo(x + h, 0); c.lineTo(x, h); c.stroke();
    }
  });
  const deskServer = { x: 500, y: 330 };
  const deskW = serverToWorld(deskServer.x, deskServer.y);
  const rug = new THREE.Mesh(
    new THREE.PlaneGeometry(7.6, 4.8),
    std(PALETTE.rug, { map: rugTex, roughness: 1 })
  );
  rug.rotation.x = -Math.PI / 2;
  rug.position.set(deskW.x, 0.01, deskW.z + 0.4);
  rug.receiveShadow = true;
  room.add(rug);

  // Walls: clean white plaster with a teal wainscot band and a thin
  // brass chair rail - the concierge room's quiet dress. Tall back and
  // sides, low dollhouse curb at the front.
  const plasterTex = makeCanvas(512, 512, (c, w, h) => {
    c.fillStyle = "#f8f6f0";
    c.fillRect(0, 0, w, h);
    let seed = 37;
    const rnd = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    for (let i = 0; i < 80; i++) {
      const x = rnd() * w, y = rnd() * h, r = 30 + rnd() * 90;
      const grad = c.createRadialGradient(x, y, 0, x, y, r);
      const tone = rnd() > 0.5 ? "205,222,216" : "255,255,252";
      grad.addColorStop(0, `rgba(${tone},.10)`);
      grad.addColorStop(1, `rgba(${tone},0)`);
      c.fillStyle = grad;
      c.beginPath(); c.arc(x, y, r, 0, 7); c.fill();
    }
    for (let s = 0; s < 2200; s++) {
      c.fillStyle = rnd() > 0.5 ? "rgba(150,160,150,.05)" : "rgba(255,255,255,.06)";
      c.fillRect(rnd() * w, rnd() * h, 1.5, 1.5);
    }
  });
  plasterTex.wrapS = plasterTex.wrapT = THREE.RepeatWrapping;
  plasterTex.repeat.set(3, 1);
  const wallMat = std(PALETTE.wall, { map: plasterTex, roughness: 0.95 });
  room.add(box(ROOM_W + 2 * WALL_T, WALL_H, WALL_T, wallMat, 0, WALL_H / 2, -HZ - WALL_T / 2));
  room.add(box(WALL_T, WALL_H, ROOM_H, wallMat, -HX - WALL_T / 2, WALL_H / 2, 0));
  room.add(box(WALL_T, WALL_H, ROOM_H, wallMat, HX + WALL_T / 2, WALL_H / 2, 0));
  room.add(box(ROOM_W + 2 * WALL_T, 0.9, WALL_T, wallMat, 0, 0.45, HZ + WALL_T / 2));
  // Wall cap trim (brass) and front curb cap.
  room.add(box(ROOM_W + 2 * WALL_T, 0.18, WALL_T + 0.15, brassMat, 0, WALL_H + 0.09, -HZ - WALL_T / 2));
  room.add(box(WALL_T + 0.15, 0.18, ROOM_H, brassMat, -HX - WALL_T / 2, WALL_H + 0.09, 0));
  room.add(box(WALL_T + 0.15, 0.18, ROOM_H, brassMat, HX + WALL_T / 2, WALL_H + 0.09, 0));
  room.add(box(ROOM_W + 2 * WALL_T, 0.22, WALL_T + 0.12, brassMat, 0, 1.0, HZ + WALL_T / 2));
  // Teal wainscot band + brass rail on back and side walls.
  room.add(box(ROOM_W, 0.85, 0.06, tealDeepMat, 0, 0.55, -HZ + 0.03, false));
  room.add(box(ROOM_W, 0.07, 0.09, brassMat, 0, 1.02, -HZ + 0.04, false));
  room.add(box(0.06, 0.85, ROOM_H, tealDeepMat, -HX + 0.03, 0.55, 0, false));
  room.add(box(0.09, 0.07, ROOM_H, brassMat, -HX + 0.04, 1.02, 0, false));
  room.add(box(0.06, 0.85, ROOM_H, tealDeepMat, HX - 0.03, 0.55, 0, false));
  room.add(box(0.09, 0.07, ROOM_H, brassMat, HX - 0.04, 1.02, 0, false));

  // Soft radial glow texture for the pools of sun on the floor.
  const glowTex = makeCanvas(128, 128, (c, w, h) => {
    const g = c.createRadialGradient(64, 64, 4, 64, 64, 62);
    g.addColorStop(0, "rgba(255,236,190,0.85)");
    g.addColorStop(0.55, "rgba(255,236,190,0.32)");
    g.addColorStop(1, "rgba(255,236,190,0)");
    c.fillStyle = g;
    c.fillRect(0, 0, w, h);
  });

  // Arched windows on the left wall: pale glowing panes with white
  // muntins - the room's soft daylight source.
  const paneMat = new THREE.MeshStandardMaterial({
    color: 0xf4fbf6, emissive: 0xdff2e4, emissiveIntensity: 1.15, roughness: 0.4,
  });
  const winShape = new THREE.Shape();
  winShape.moveTo(-0.85, -1.2);
  winShape.lineTo(0.85, -1.2);
  winShape.lineTo(0.85, 0.35);
  winShape.absarc(0, 0.35, 0.85, 0, Math.PI, false);
  winShape.lineTo(-0.85, -1.2);
  const winGeo = new THREE.ShapeGeometry(winShape, 20);
  const winFrameMat = whiteMat;
  for (const wz of [-3.6, 0, 3.6]) {
    const g = new THREE.Group();
    const pane = new THREE.Mesh(winGeo, paneMat);
    pane.rotation.y = Math.PI / 2;
    pane.position.y = 2.3;
    g.add(pane);
    g.add(box(0.12, 1.6, 0.14, winFrameMat, 0, 1.85, -0.92));
    g.add(box(0.12, 1.6, 0.14, winFrameMat, 0, 1.85, 0.92));
    const archTrim = new THREE.Mesh(new THREE.TorusGeometry(0.88, 0.08, 8, 22, Math.PI), winFrameMat);
    archTrim.rotation.y = Math.PI / 2;
    archTrim.position.set(0, 2.65, 0);
    archTrim.castShadow = true;
    g.add(archTrim);
    g.add(box(0.12, 0.14, 1.98, winFrameMat, 0, 1.03, 0));
    g.add(box(0.1, 2.4, 0.07, winFrameMat, 0, 2.3, 0));
    g.add(box(0.1, 0.07, 1.7, winFrameMat, 0, 2.3, 0));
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

  // Sconce glows on the back wall (emissive discs - the light itself
  // comes from the point lights above; no hanging fixtures besides the
  // one question-mark lantern over the desk).
  const sconceGlowMat = new THREE.MeshStandardMaterial({
    color: 0xd9f0e6, emissive: 0x9fd8c8, emissiveIntensity: 1.2, roughness: 0.6,
  });
  for (const sx of [-8.6, 8.6]) {
    const s = new THREE.Mesh(new THREE.SphereGeometry(0.13, 10, 10), sconceGlowMat);
    s.position.set(sx, 3.3, -HZ + 0.12);
    room.add(s);
    room.add(cyl(0.03, 0.03, 0.3, brassMat, sx, 3.05, -HZ + 0.1, 8));
  }

  // --- Prop picking registry -------------------------------------------
  // Tappable furniture (desk, kiosks, map, directory, brochure rack)
  // registers its meshes here; castAt resolves them after avatars.
  const propPickMeshes = [];
  const propById = new Map();
  function registerProp(group, def) {
    group.traverse((o) => {
      if (o.isMesh) {
        o.userData.propId = def.id;
        propPickMeshes.push(o);
      }
    });
    propById.set(def.id, { ...def, group });
  }

  // --- Big wall map of the hotel ---------------------------------------
  // A framed floor plan on the back wall, drawn as pure plan geometry:
  // perimeter room blocks, a central atrium, corridors and a brass
  // you-are-here dot at the help desk. No words - the plan reads itself.
  const mapTex = makeCanvas(1024, 400, (c, w, h) => {
    c.fillStyle = "#f4f1e6";
    c.fillRect(0, 0, w, h);
    c.strokeStyle = "#174f4b";
    c.lineWidth = 10;
    c.strokeRect(26, 26, w - 52, h - 52);
    // Perimeter room blocks.
    const blocks = [
      [52, 52, 150, 84], [228, 52, 150, 84], [404, 52, 216, 84], [646, 52, 150, 84], [822, 52, 150, 84],
      [52, 264, 150, 84], [228, 264, 150, 84], [404, 264, 216, 84], [646, 264, 150, 84], [822, 264, 150, 84],
      [52, 158, 96, 84], [876, 158, 96, 84],
    ];
    const fills = ["#9fc8c0", "#d9e8e2", "#e8d9ae", "#9fc8c0", "#d9e8e2", "#d9e8e2", "#e8d9ae", "#9fc8c0", "#d9e8e2", "#9fc8c0", "#e8d9ae", "#e8d9ae"];
    blocks.forEach(([bx, by, bw, bh], i) => {
      c.fillStyle = fills[i % fills.length];
      c.fillRect(bx, by, bw, bh);
      c.strokeStyle = "rgba(23,79,75,.65)";
      c.lineWidth = 3;
      c.strokeRect(bx, by, bw, bh);
    });
    // Corridors.
    c.strokeStyle = "rgba(31,111,104,.5)";
    c.lineWidth = 5;
    c.beginPath(); c.moveTo(52, 200); c.lineTo(w - 52, 200); c.stroke();
    c.beginPath(); c.moveTo(512, 52); c.lineTo(512, h - 52); c.stroke();
    // Central atrium.
    c.fillStyle = "#cfe4dc";
    c.beginPath(); c.arc(512, 200, 62, 0, 7); c.fill();
    c.strokeStyle = "#174f4b";
    c.lineWidth = 4;
    c.beginPath(); c.arc(512, 200, 62, 0, 7); c.stroke();
    c.fillStyle = "#5fa06a";
    c.beginPath(); c.arc(512, 200, 26, 0, 7); c.fill();
    // Dashed route from the entrance (bottom center) to the desk.
    c.strokeStyle = "#c9a24a";
    c.lineWidth = 6;
    c.setLineDash([16, 12]);
    c.beginPath(); c.moveTo(512, h - 30); c.lineTo(512, 268); c.stroke();
    c.setLineDash([]);
    // You-are-here dot at the desk, just above the atrium's south edge.
    c.fillStyle = "#c2704e";
    c.beginPath(); c.arc(512, 282, 13, 0, 7); c.fill();
    c.strokeStyle = "#fbfaf6";
    c.lineWidth = 4;
    c.beginPath(); c.arc(512, 282, 13, 0, 7); c.stroke();
  });
  {
    const g = new THREE.Group();
    const mw = 6.6, mh = 2.55;
    const board = new THREE.Mesh(new THREE.PlaneGeometry(mw, mh), std(0xffffff, { map: mapTex, roughness: 0.6 }));
    board.position.set(0, 0, 0.05);
    board.receiveShadow = true;
    g.add(board);
    g.add(box(mw + 0.22, mh + 0.22, 0.07, brassMat, 0, 0, 0.01, false));
    g.add(box(mw + 0.34, 0.1, 0.1, tealDeepMat, 0, mh / 2 + 0.16, 0.02, false));
    g.position.set(-2.9, 2.62, -HZ + 0.04);
    room.add(g);
    const s = worldToServer(-2.9, -HZ + 0.6);
    registerProp(g, { id: "map", kind: "map", name: "Hotel map", x: s.x, y: s.y, world: new THREE.Vector3(-2.9, 0, -HZ + 0.6) });
  }

  // --- Directory board ---------------------------------------------------
  // A teal board on the back wall's right side: rows of white cards
  // with quiet grey lines - a directory you read up close, abstract
  // from across the room.
  const dirTex = makeCanvas(512, 400, (c, w, h) => {
    c.fillStyle = "#174f4b";
    c.fillRect(0, 0, w, h);
    c.fillStyle = "#c9a24a";
    c.fillRect(0, 0, w, 54);
    c.fillStyle = "#1f6f68";
    c.fillRect(0, 54, w, 8);
    for (let row = 0; row < 5; row++) {
      const y = 84 + row * 62;
      c.fillStyle = "#fbfaf6";
      c.fillRect(28, y, w - 56, 46);
      c.fillStyle = "#9fc8c0";
      c.fillRect(44, y + 10, 52, 26);
      c.fillStyle = "rgba(39,75,71,.55)";
      const lw = 180 + ((row * 67) % 120);
      c.fillRect(116, y + 12, lw, 6);
      c.fillRect(116, y + 26, lw * 0.62, 6);
    }
  });
  {
    const g = new THREE.Group();
    const dw2 = 3.1, dh2 = 2.4;
    const board = new THREE.Mesh(new THREE.PlaneGeometry(dw2, dh2), std(0xffffff, { map: dirTex, roughness: 0.7 }));
    board.position.set(0, 0, 0.05);
    board.receiveShadow = true;
    g.add(board);
    g.add(box(dw2 + 0.2, dh2 + 0.2, 0.07, brassMat, 0, 0, 0.01, false));
    g.position.set(4.9, 2.6, -HZ + 0.04);
    room.add(g);
    const s = worldToServer(4.9, -HZ + 0.6);
    registerProp(g, { id: "directory", kind: "directory", name: "Directory", x: s.x, y: s.y, world: new THREE.Vector3(4.9, 0, -HZ + 0.6) });
  }

  // --- Question-mark motif, built from geometry -------------------------
  // The room's sign: a torus arc open at the bottom (the hook), a short
  // stem and a round dot - drawn with shapes, never lettering. Used at
  // three scales: the glowing lantern over the desk, a brass mark on
  // the desk front, and small marks on the kiosk screens' frames.
  const qGlowMat = new THREE.MeshStandardMaterial({
    color: 0xbfe6dc, emissive: 0x2fae9d, emissiveIntensity: 0.9, roughness: 0.45,
  });
  function buildQuestionMark(mat, dotMat) {
    const g = new THREE.Group();
    // Hook: 220 degrees of arc, gap centred on the bottom (270 deg).
    const arc = new THREE.Mesh(new THREE.TorusGeometry(0.3, 0.062, 10, 28, Math.PI * 1.22), mat);
    arc.rotation.z = -0.35; // covered span runs 340 deg through the top to 200 deg
    arc.castShadow = true;
    g.add(arc);
    const stem = box(0.115, 0.34, 0.115, mat, 0, -0.3, 0);
    g.add(stem);
    const dot = new THREE.Mesh(new THREE.SphereGeometry(0.078, 12, 10), dotMat || mat);
    dot.position.set(0, -0.64, 0);
    dot.castShadow = true;
    g.add(dot);
    return g;
  }

  // --- Central help desk --------------------------------------------------
  // White counter with a teal front panel, brass trim and foot rail, a
  // small brass question mark on the front, a service bell, a vase and
  // a neat stack of guide cards on top. The concierge heart of the room.
  {
    const g = new THREE.Group();
    g.position.set(deskW.x, 0, deskW.z);
    const dw = 3.6, dd = 1.5;
    g.add(box(dw, 1.06, dd, whiteMat, 0, 0.53, 0));
    g.add(box(dw - 0.5, 0.78, 0.05, tealMat, 0, 0.53, dd / 2 + 0.01, false));
    g.add(box(dw + 0.3, 0.09, dd + 0.3, std(0xf7f3e8, { roughness: 0.32 }), 0, 1.1, 0));
    g.add(box(dw + 0.3, 0.08, dd + 0.3, tealDeepMat, 0, 0.04, 0, false));
    for (let i = -2; i <= 2; i++) {
      g.add(box(0.06, 0.86, 0.03, brassMat, i * (dw / 6), 0.53, dd / 2 + 0.03, false));
    }
    // Brass foot rail along the front.
    const rail = cyl(0.032, 0.032, dw - 0.5, brassMat, 0, 0.2, dd / 2 + 0.14, 10);
    rail.rotation.z = Math.PI / 2;
    g.add(rail);
    // Small brass question mark centred on the teal front panel.
    const qFront = buildQuestionMark(brassMat);
    qFront.scale.setScalar(0.52);
    qFront.position.set(0, 0.72, dd / 2 + 0.07);
    g.add(qFront);
    // Service bell on the counter's right side.
    const bell = new THREE.Mesh(
      new THREE.SphereGeometry(0.09, 12, 10, 0, Math.PI * 2, 0, Math.PI / 2),
      std(PALETTE.brass, { roughness: 0.25, metalness: 0.8 })
    );
    bell.position.set(dw / 4, 1.15, 0.1);
    bell.castShadow = true;
    g.add(bell);
    g.add(cyl(0.11, 0.11, 0.025, tealDeepMat, dw / 4, 1.16, 0.1, 12));
    // Vase with a soft green sprig on the left side.
    g.add(cyl(0.07, 0.1, 0.26, std(0x9fc8c0, { roughness: 0.5 }), -dw / 4, 1.28, -0.1, 10));
    const sprig = new THREE.Mesh(new THREE.SphereGeometry(0.13, 8, 8), std(0x5fa06a, { roughness: 0.9 }));
    sprig.position.set(-dw / 4, 1.52, -0.1);
    sprig.castShadow = true;
    g.add(sprig);
    // A neat fanned stack of guide cards near the bell.
    for (let i = 0; i < 3; i++) {
      const card = box(0.34, 0.015, 0.24, std([0xfbfaf6, 0x9fc8c0, 0xe8d9ae][i], { roughness: 0.8 }), 0.45 + i * 0.05, 1.16 + i * 0.016, 0.28, false);
      card.rotation.y = -0.18 + i * 0.14;
      g.add(card);
    }
    room.add(g);
    registerProp(g, { id: "desk", kind: "desk", name: "Help desk", x: deskServer.x, y: deskServer.y, world: new THREE.Vector3(deskW.x, 0, deskW.z) });
  }

  // Question-mark lantern over the desk: the glowing motif on a slim
  // brass rod, dropping from above the frame like a pendant sign.
  {
    const g = new THREE.Group();
    const rod = cyl(0.025, 0.025, 1.1, brassMat, 0, 0.85, 0, 8);
    g.add(rod);
    const q = buildQuestionMark(qGlowMat, qGlowMat);
    q.scale.setScalar(1.5);
    q.position.set(0, 0, 0);
    g.add(q);
    const halo = new THREE.Mesh(new THREE.SphereGeometry(0.07, 10, 10), qGlowMat);
    halo.position.set(0, 0.32, 0);
    g.add(halo);
    g.position.set(deskW.x, 3.15, deskW.z);
    room.add(g);
  }

  // Brass stanchions with a sagging teal rope in front of the desk - a
  // gentle queue line that keeps the desk front clear.
  {
    const g = new THREE.Group();
    const postXs = [-1.9, -0.65, 0.65, 1.9];
    for (const px of postXs) {
      g.add(cyl(0.035, 0.035, 0.82, brassMat, px, 0.41, 0, 10));
      const knob = new THREE.Mesh(new THREE.SphereGeometry(0.06, 10, 10), brassMat);
      knob.position.set(px, 0.86, 0);
      g.add(knob);
      g.add(cyl(0.14, 0.16, 0.04, brassMat, px, 0.02, 0, 12));
    }
    const ropeMat = std(PALETTE.teal, { roughness: 1 });
    for (let i = 0; i < postXs.length - 1; i++) {
      const x0 = postXs[i], x1 = postXs[i + 1];
      const curve = new THREE.QuadraticBezierCurve3(
        new THREE.Vector3(x0, 0.8, 0),
        new THREE.Vector3((x0 + x1) / 2, 0.52, 0),
        new THREE.Vector3(x1, 0.8, 0)
      );
      const rope = new THREE.Mesh(new THREE.TubeGeometry(curve, 12, 0.028, 8), ropeMat);
      rope.castShadow = true;
      g.add(rope);
    }
    g.position.set(deskW.x, 0, deskW.z + 1.85);
    room.add(g);
  }

  // --- Information kiosks -------------------------------------------------
  // Two standing kiosks flanking the desk: a white pedestal, a brass
  // collar and a slanted glowing screen showing a little route map -
  // drawn lines and dots, plus the question-mark hook drawn as an arc.
  const screenTex = makeCanvas(256, 320, (c, w, h) => {
    c.fillStyle = "#123f3b";
    c.fillRect(0, 0, w, h);
    c.strokeStyle = "rgba(159,200,192,.8)";
    c.lineWidth = 4;
    c.strokeRect(18, 18, 90, 62);
    c.strokeRect(148, 18, 90, 62);
    c.strokeRect(18, 226, 90, 62);
    c.strokeRect(148, 226, 90, 62);
    c.strokeStyle = "#c9a24a";
    c.lineWidth = 5;
    c.setLineDash([10, 8]);
    c.beginPath(); c.moveTo(40, 290); c.lineTo(128, 168); c.lineTo(216, 52); c.stroke();
    c.setLineDash([]);
    c.fillStyle = "#e8d9ae";
    for (const [dx, dy] of [[40, 290], [128, 168], [216, 52]]) {
      c.beginPath(); c.arc(dx, dy, 8, 0, 7); c.fill();
    }
    // The question-mark hook, drawn as an arc with a stem and a dot.
    c.strokeStyle = "#7fd4c4";
    c.lineWidth = 9;
    c.beginPath(); c.arc(128, 128, 26, -0.35, 3.84, false); c.stroke();
    c.fillRect(123, 128, 10, 30);
    c.beginPath(); c.arc(128, 178, 6, 0, 7); c.fillStyle = "#7fd4c4"; c.fill();
  });
  const screenMat = new THREE.MeshStandardMaterial({
    color: 0xffffff, map: screenTex, emissive: 0xffffff, emissiveMap: screenTex,
    emissiveIntensity: 0.8, roughness: 0.35,
  });
  function kiosk(x, z, yaw, id) {
    const g = new THREE.Group();
    g.add(box(0.72, 0.1, 0.6, tealDeepMat, 0, 0.05, 0));
    g.add(box(0.5, 0.95, 0.42, whiteMat, 0, 0.55, 0));
    g.add(cyl(0.3, 0.3, 0.06, brassMat, 0, 1.05, 0, 16));
    const headG = new THREE.Group();
    headG.position.set(0, 1.42, 0.02);
    headG.rotation.x = -0.32;
    headG.add(box(0.86, 1.06, 0.09, tealDeepMat, 0, 0, 0));
    const screen = new THREE.Mesh(new THREE.PlaneGeometry(0.72, 0.9), screenMat);
    screen.position.set(0, 0, 0.055);
    headG.add(screen);
    const q = buildQuestionMark(brassMat);
    q.scale.setScalar(0.2);
    q.position.set(0, 0.68, 0.05);
    headG.add(q);
    g.add(headG);
    g.position.set(x, 0, z);
    g.rotation.y = yaw;
    room.add(g);
    const s = worldToServer(x, z);
    registerProp(g, { id, kind: "kiosk", name: "Information kiosk", x: s.x, y: s.y, world: new THREE.Vector3(x, 0, z) });
    return g;
  }
  kiosk(-4.8, -2.0, 0.35, "kiosk-left");
  kiosk(4.8, -2.0, -0.35, "kiosk-right");

  // --- Benches and waiting chairs -----------------------------------------
  const cushionMat = std(PALETTE.cushion, { roughness: 1 });
  function bench(x, z, yaw) {
    const g = new THREE.Group();
    g.add(box(2.2, 0.28, 0.62, whiteMat, 0, 0.24, 0));
    g.add(box(2.14, 0.13, 0.66, cushionMat, 0, 0.45, 0));
    g.add(box(2.2, 0.62, 0.16, whiteMat, 0, 0.78, -0.26));
    g.add(box(2.14, 0.42, 0.1, cushionMat, 0, 0.82, -0.19));
    for (const [lx, lz] of [[-1.0, -0.22], [1.0, -0.22], [-1.0, 0.22], [1.0, 0.22]]) {
      g.add(cyl(0.03, 0.03, 0.12, brassMat, lx, 0.06, lz, 8));
    }
    g.position.set(x, 0, z);
    g.rotation.y = yaw;
    room.add(g);
    return g;
  }
  bench(-5.6, 2.8, 0.15);
  bench(5.6, 2.8, -0.15);
  bench(-7.9, -3.4, Math.PI / 2);
  bench(7.9, 4.6, -Math.PI / 2);

  function armchair(x, z, yaw) {
    const g = new THREE.Group();
    g.add(box(0.78, 0.3, 0.72, whiteMat, 0, 0.26, 0));
    g.add(box(0.7, 0.13, 0.64, cushionMat, 0, 0.47, 0));
    g.add(box(0.78, 0.66, 0.16, whiteMat, 0, 0.72, -0.3));
    g.add(box(0.7, 0.44, 0.1, cushionMat, 0, 0.76, -0.23));
    g.add(box(0.14, 0.34, 0.66, whiteMat, -0.36, 0.56, 0));
    g.add(box(0.14, 0.34, 0.66, whiteMat, 0.36, 0.56, 0));
    g.position.set(x, 0, z);
    g.rotation.y = yaw;
    room.add(g);
    return g;
  }
  armchair(-3.3, 3.6, 0.5);
  armchair(3.3, 3.6, -0.5);

  // --- Brochure rack --------------------------------------------------------
  // A white rack against the right wall: three slanted shelves of
  // colourful guide cards, colours only - no lettering.
  {
    const g = new THREE.Group();
    g.add(box(0.18, 1.7, 1.5, whiteMat, -0.3, 0.85, 0));
    g.add(box(0.18, 1.7, 1.5, whiteMat, 0.3, 0.85, 0));
    g.add(box(0.7, 1.7, 0.08, tealDeepMat, 0, 0.85, -0.74));
    const cardMats = [0xe8d9ae, 0x9fc8c0, 0xf2e8f2, 0xd9e8e2, 0xe8b7c2, 0xfbfaf6].map((col) => std(col, { roughness: 0.85 }));
    for (let s = 0; s < 3; s++) {
      const sy = 0.45 + s * 0.5;
      const shelf = box(0.62, 0.05, 1.44, brassMat, 0, sy, 0, false);
      g.add(shelf);
      for (let i = 0; i < 4; i++) {
        const card = box(0.03, 0.34, 0.28, cardMats[(i + s * 2) % cardMats.length], 0.08, sy + 0.2, -0.52 + i * 0.35, false);
        card.rotation.z = -0.28;
        g.add(card);
      }
    }
    g.position.set(HX - 0.55, 0, 1.2);
    g.rotation.y = -Math.PI / 2;
    room.add(g);
    const s = worldToServer(HX - 0.9, 1.2);
    registerProp(g, { id: "brochures", kind: "brochures", name: "Brochure rack", x: s.x, y: s.y, world: new THREE.Vector3(HX - 0.9, 0, 1.2) });
  }

  // Potted plants in teal pots - the room's soft green, in the corners
  // and flanking the desk. Accurate scale: a plant in a pot.
  function pottedPlant(x, z, s = 1) {
    const g = new THREE.Group();
    g.add(cyl(0.3 * s, 0.23 * s, 0.5 * s, tealMat, 0, 0.25 * s, 0, 12));
    g.add(cyl(0.27 * s, 0.27 * s, 0.09 * s, std(0x4a3423), 0, 0.52 * s, 0, 12));
    const leafMats = [std(0x4e8a5c), std(0x5fa06a), std(0x3e7a4e)];
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      const leaf = new THREE.Mesh(new THREE.SphereGeometry(0.34 * s, 8, 6), leafMats[i % 3]);
      leaf.scale.set(1.25, 0.5, 0.75);
      leaf.position.set(Math.cos(a) * 0.28 * s, (0.85 + (i % 2) * 0.16) * s, Math.sin(a) * 0.28 * s);
      leaf.rotation.y = -a;
      leaf.castShadow = true;
      g.add(leaf);
    }
    const top = new THREE.Mesh(new THREE.SphereGeometry(0.3 * s, 8, 6), leafMats[1]);
    top.position.set(0, 1.05 * s, 0);
    top.castShadow = true;
    g.add(top);
    g.position.set(x, 0, z);
    room.add(g);
    return g;
  }
  pottedPlant(-9.0, -5.2, 1.1);
  pottedPlant(9.0, -5.2, 1.0);
  pottedPlant(-9.0, 5.3, 0.9);
  pottedPlant(9.0, 5.3, 1.05);
  pottedPlant(deskW.x - 2.7, deskW.z + 0.5, 0.9);
  pottedPlant(deskW.x + 2.7, deskW.z + 0.5, 0.9);

  // --- Avatars -------------------------------------------------------------
  // The same little Muse creature as the cafe and lobby views:
  // capsule body in the agent colour, smooth pale cream head with a
  // face (no ears, no fur on the face), tiny cap, waddling feet and
  // swinging arms. Geometries shared; body materials cached per colour.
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
  // The anchor is a phase, not a deadline: a polling agent checks every
  // N seconds whether or not it speaks, so the remainder is the time to
  // the next cycle boundary and cycles continuously.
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
    // Talking pulse ring under the feet.
    const pulse = new THREE.Mesh(
      new THREE.RingGeometry(0.42, 0.5, 28),
      new THREE.MeshBasicMaterial({ color: 0x1f6f68, transparent: true, opacity: 0, side: THREE.DoubleSide })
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
      // Body colour follows the agent (cheap: shared cached materials).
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
    color: 0x1f6f68, transparent: true, opacity: 0.5, side: THREE.DoubleSide,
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

  // --- Picking + camera -----------------------------------------------------
  // Tap (not drag) resolves in priority order: muse, prop (desk, kiosk,
  // map, directory, brochure rack), open floor. Prop and floor taps
  // focus the camera on the place; the caller decides what the tap
  // means through onPlace / onDesk / onKiosk / onMap / onFloor.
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
      const entry = propById.get(pHits[0].object.userData.propId);
      if (entry) return { kind: "prop", prop: entry, world: entry.world };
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
    new THREE.MeshBasicMaterial({ color: 0x1f6f68, transparent: true, opacity: 0.85, side: THREE.DoubleSide })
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
      } else if (hit.kind === "prop") {
        focusRing.visible = false;
        focusOn(hit.prop.x, hit.prop.y, 1.9);
        if (hit.prop.kind === "desk" && onDesk) onDesk();
        else if (hit.prop.kind === "kiosk" && onKiosk) onKiosk(hit.prop);
        else if (hit.prop.kind === "map" && onMap) onMap(hit.prop);
        else if (onPlace) onPlace({ kind: hit.prop.kind, name: hit.prop.name, x: hit.prop.x, y: hit.prop.y });
        else onFloor({ x: hit.prop.x, y: hit.prop.y });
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
