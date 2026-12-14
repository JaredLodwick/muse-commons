// london3d.js - isometric 3D London lounge view (Three.js, vendored).
// A London lounge inside the hotel: tall sash windows looking out on a
// misty river and a generic clock-tower silhouette, a tea-room corner,
// chesterfield sofas, dark wood paneling and a fireplace, in deep
// racing green, oxblood red, dark walnut and brass. Fixed dollhouse
// camera, procedural furniture only, little Muse avatar characters.
// Server world (1000x620, y-down) maps to floor units: 1 unit = 50px.
import * as THREE from "./three.module.min.js";
import { serverToWorld, plazaTimeOfDay } from "./plaza3d.js";
import { attachGestures, GESTURE_YAW_MAX, wrapAngleDelta } from "./plaza3d.js";

const PX = 1 / 50; // server px -> world units
const ROOM_W = 1000 * PX; // 20
const ROOM_H = 620 * PX; // 12.4
const HX = ROOM_W / 2; // 10
const HZ = ROOM_H / 2; // 6.2
const WALL_H = 4.8;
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

// London lounge palette. Material colors never change: the scene's
// light and dark come from the time of day (plazaTimeOfDay), never
// from the UI theme - the page light/dark switcher restyles only the
// UI chrome, not the 3D scene.
const PALETTE = {
  bg: 0xe9dcc4,
  green: 0x1f3d2b, greenDark: 0x16291d, greenSoft: 0x2a4d36,
  oxblood: 0x5e2129, oxbloodDark: 0x47161d,
  walnut: 0x3a2415, walnutDark: 0x271708, walnutLight: 0x54371f,
  brass: 0xc9a24a, cream: 0xf2e8d5, marble: 0xe8e2d4,
  leatherGreen: 0x244734, phoneRed: 0x9e2b25,
};

const COMMONS_TZ = "America/Los_Angeles";
const COMMONS_FMT = new Intl.DateTimeFormat("en-US", {
  timeZone: COMMONS_TZ, hourCycle: "h23",
  hour: "2-digit", minute: "2-digit", second: "2-digit",
});

export function createLondonView(container, opts = {}) {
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

  // Perspective dollhouse camera, same as the cafe and lobby views:
  // a mild lens from the front, raised and nudged right of center, so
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
    return Math.max(23.5 / 2 / tanH, 16.5 / 2 / tanV) * 1.03;
  }

  // Server clock for the name-tag countdowns, fed by setAgents.
  let clockServerMs = 0;
  let clockPerfMs = 0;
  function serverNow() {
    return clockServerMs ? clockServerMs + (performance.now() - clockPerfMs) : Date.now();
  }

  // Lights: hemisphere + ambient fill, the sun/moon directional, and
  // warm interior pools (sconces, fireplace, tea corner) that burn
  // brighter after dark.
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
  const warmLights = [];
  for (const [lx, ly, lz] of [[-6, 3.2, -5.2], [0, 3.2, -5.2], [6, 3.2, -5.2], [-8.8, 2.2, 0], [0, 3.4, 0.6], [-7.2, 2.6, 4.2]]) {
    const pl = new THREE.PointLight(0xffc98a, 12, 13, 1.8);
    pl.position.set(lx, ly, lz);
    scene.add(pl);
    warmLights.push(pl);
  }
  // Fireplace glow: a low, close, orange pool in front of the hearth.
  const fireLight = new THREE.PointLight(0xff8a3c, 8, 7, 1.9);
  fireLight.position.set(-HX + 1.5, 0.9, -0.4);
  scene.add(fireLight);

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

  const room = new THREE.Group();
  scene.add(room);

  const brassMat = std(PALETTE.brass, { roughness: 0.35, metalness: 0.8 });
  const walnutMat = std(PALETTE.walnut, { roughness: 0.78 });
  const walnutDarkMat = std(PALETTE.walnutDark, { roughness: 0.85 });
  const greenMat = std(PALETTE.green, { roughness: 0.95 });
  const creamMat = std(PALETTE.cream, { roughness: 0.9 });

  // Floor: dark walnut planks from a procedural canvas texture -
  // long boards, per-board tone variation, grain lines and knots.
  const floorTex = makeCanvas(1024, 640, (c, w, h) => {
    c.fillStyle = "#2e1c0e";
    c.fillRect(0, 0, w, h);
    let seed = 19;
    const rnd = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    const bh = 64;
    for (let row = 0; row < h / bh; row++) {
      let x = -Math.floor(rnd() * 200);
      while (x < w) {
        const bw = 260 + rnd() * 220;
        const v = rnd() * 16 - 8;
        c.fillStyle = `rgb(${74 + v},${50 + v * 0.7},${28 + v * 0.5})`;
        c.fillRect(x + 2, row * bh + 2, bw - 4, bh - 4);
        c.strokeStyle = "rgba(20,10,4,.35)";
        c.lineWidth = 1.1;
        for (let gn = 0; gn < 5; gn++) {
          const gy = row * bh + 8 + rnd() * (bh - 16);
          c.beginPath();
          c.moveTo(x + 4, gy);
          c.bezierCurveTo(x + bw * 0.3, gy + rnd() * 5 - 2.5, x + bw * 0.7, gy + rnd() * 5 - 2.5, x + bw - 4, gy + rnd() * 4 - 2);
          c.stroke();
        }
        if (rnd() > 0.55) {
          const kx = x + 30 + rnd() * (bw - 60), ky = row * bh + 14 + rnd() * (bh - 28);
          c.strokeStyle = "rgba(24,12,5,.4)";
          c.beginPath(); c.arc(kx, ky, 3 + rnd() * 4, 0, 7); c.stroke();
        }
        c.fillStyle = "rgba(255,226,180,.07)";
        c.fillRect(x + 2, row * bh + 2, bw - 4, 3);
        x += bw;
      }
    }
  });
  floorTex.wrapS = floorTex.wrapT = THREE.RepeatWrapping;
  floorTex.repeat.set(2, 1.4);
  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(ROOM_W, ROOM_H),
    std(0xffffff, { map: floorTex, roughness: 0.62 })
  );
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;
  room.add(floor);
  // Ground skirt under the dollhouse cutout.
  const skirt = box(ROOM_W + 3, 0.8, ROOM_H + 3, std(0x1d1108), 0, -0.42, 0, false);
  skirt.receiveShadow = true;
  room.add(skirt);
  // Brass inlay strips tracing the floor edge.
  room.add(box(ROOM_W - 1.0, 0.03, 0.07, brassMat, 0, 0.015, -HZ + 0.5, false));
  room.add(box(ROOM_W - 1.0, 0.03, 0.07, brassMat, 0, 0.015, HZ - 0.5, false));
  room.add(box(0.07, 0.03, ROOM_H - 1.0, brassMat, -HX + 0.5, 0.015, 0, false));
  room.add(box(0.07, 0.03, ROOM_H - 1.0, brassMat, HX - 0.5, 0.015, 0, false));

  // Central rug: deep racing green field, oxblood border, brass line,
  // a faint diamond lattice - sized for the sofa grouping.
  const rugTex = makeCanvas(640, 448, (c, w, h) => {
    c.fillStyle = "#5e2129";
    c.fillRect(0, 0, w, h);
    c.fillStyle = "#1f3d2b";
    c.fillRect(26, 26, w - 52, h - 52);
    c.strokeStyle = "#c9a24a";
    c.lineWidth = 4;
    c.strokeRect(40, 40, w - 80, h - 80);
    c.strokeStyle = "rgba(242,232,213,.35)";
    c.lineWidth = 2;
    c.strokeRect(56, 56, w - 112, h - 112);
    c.strokeStyle = "rgba(201,162,74,.20)";
    c.lineWidth = 2;
    const step = 52;
    for (let x = -h; x < w + h; x += step) {
      c.beginPath(); c.moveTo(x, 60); c.lineTo(x + h - 120, h - 60); c.stroke();
      c.beginPath(); c.moveTo(x + h - 120, 60); c.lineTo(x, h - 60); c.stroke();
    }
    c.fillStyle = "rgba(201,162,74,.5)";
    for (let i = 0; i < 16; i++) {
      const a = (i / 16) * Math.PI * 2;
      c.beginPath();
      c.arc(w / 2 + Math.cos(a) * 190, h / 2 + Math.sin(a) * 120, 5, 0, 7);
      c.fill();
    }
  });
  const rug = new THREE.Mesh(
    new THREE.PlaneGeometry(10.6, 7.4),
    std(0xffffff, { map: rugTex, roughness: 1 })
  );
  rug.rotation.x = -Math.PI / 2;
  rug.position.set(0.4, 0.01, 0.3);
  rug.receiveShadow = true;
  room.add(rug);

  // Walls: racing green plaster above dark walnut paneling. Tall back
  // and sides, low dollhouse curb at the front.
  const plasterTex = makeCanvas(512, 512, (c, w, h) => {
    c.fillStyle = "#f0ead9";
    c.fillRect(0, 0, w, h);
    let seed = 53;
    const rnd = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    for (let i = 0; i < 80; i++) {
      const x = rnd() * w, y = rnd() * h, r = 30 + rnd() * 90;
      const grad = c.createRadialGradient(x, y, 0, x, y, r);
      const tone = rnd() > 0.5 ? "200,190,160" : "255,252,244";
      grad.addColorStop(0, `rgba(${tone},.09)`);
      grad.addColorStop(1, `rgba(${tone},0)`);
      c.fillStyle = grad;
      c.beginPath(); c.arc(x, y, r, 0, 7); c.fill();
    }
    for (let s = 0; s < 2200; s++) {
      c.fillStyle = rnd() > 0.5 ? "rgba(60,70,50,.05)" : "rgba(255,255,255,.05)";
      c.fillRect(rnd() * w, rnd() * h, 1.5, 1.5);
    }
  });
  plasterTex.wrapS = plasterTex.wrapT = THREE.RepeatWrapping;
  plasterTex.repeat.set(3, 1);
  // The green reads through the near-white plaster texture as a tint.
  const wallMat = std(PALETTE.green, { map: plasterTex, roughness: 0.95 });
  room.add(box(ROOM_W + 2 * WALL_T, WALL_H, WALL_T, wallMat, 0, WALL_H / 2, -HZ - WALL_T / 2));
  room.add(box(WALL_T, WALL_H, ROOM_H, wallMat, -HX - WALL_T / 2, WALL_H / 2, 0));
  room.add(box(WALL_T, WALL_H, ROOM_H, wallMat, HX + WALL_T / 2, WALL_H / 2, 0));
  room.add(box(ROOM_W + 2 * WALL_T, 0.9, WALL_T, wallMat, 0, 0.45, HZ + WALL_T / 2));
  // Brass cap trim along the wall tops and the front curb.
  room.add(box(ROOM_W + 2 * WALL_T, 0.18, WALL_T + 0.15, brassMat, 0, WALL_H + 0.09, -HZ - WALL_T / 2));
  room.add(box(WALL_T + 0.15, 0.18, ROOM_H, brassMat, -HX - WALL_T / 2, WALL_H + 0.09, 0));
  room.add(box(WALL_T + 0.15, 0.18, ROOM_H, brassMat, HX + WALL_T / 2, WALL_H + 0.09, 0));
  room.add(box(ROOM_W + 2 * WALL_T, 0.22, WALL_T + 0.12, brassMat, 0, 1.0, HZ + WALL_T / 2));

  // Walnut wainscot paneling: a continuous rail at chair height with
  // raised panel mouldings along the back and right walls (the left
  // wall carries the fireplace and bookcase instead).
  function panelRun(len) {
    const g = new THREE.Group();
    g.add(box(len, 1.28, 0.07, walnutMat, 0, 0.64, 0, false));
    g.add(box(len, 0.12, 0.11, walnutDarkMat, 0, 1.32, 0, false));
    g.add(box(len, 0.16, 0.1, walnutDarkMat, 0, 0.08, 0, false));
    const n = Math.max(2, Math.round(len / 2.4));
    for (let i = 0; i < n; i++) {
      const px = -len / 2 + (i + 0.5) * (len / n);
      const pw = len / n - 0.55;
      g.add(box(pw, 0.88, 0.04, walnutDarkMat, px, 0.66, 0.045, false));
      g.add(box(pw - 0.18, 0.7, 0.04, walnutMat, px, 0.66, 0.055, false));
    }
    return g;
  }
  const backPanels = panelRun(ROOM_W);
  backPanels.position.set(0, 0, -HZ + 0.05);
  room.add(backPanels);
  const rightPanels = panelRun(ROOM_H);
  rightPanels.rotation.y = -Math.PI / 2;
  rightPanels.position.set(HX - 0.05, 0, 0);
  room.add(rightPanels);
  const leftPanels = panelRun(3.6);
  leftPanels.rotation.y = Math.PI / 2;
  leftPanels.position.set(-HX + 0.05, 0, -4.6);
  room.add(leftPanels);
  const leftPanels2 = panelRun(3.6);
  leftPanels2.rotation.y = Math.PI / 2;
  leftPanels2.position.set(-HX + 0.05, 0, 4.6);
  room.add(leftPanels2);

  // --- Sash windows with the misty river view -------------------------
  // One shared backdrop texture: a grey-blue mist, a dark generic
  // skyline across a river band, and one clock tower (a plain tower,
  // a spire and a blank clock disc - no logos, no lettering). Painted
  // once, reused by every pane so the view reads as one panorama.
  const viewTex = makeCanvas(1024, 640, (c, w, h) => {
    const sky = c.createLinearGradient(0, 0, 0, h);
    sky.addColorStop(0, "#aebfc6");
    sky.addColorStop(0.55, "#c3cdd0");
    sky.addColorStop(0.72, "#9fb2b6");
    sky.addColorStop(1, "#7e969e");
    c.fillStyle = sky;
    c.fillRect(0, 0, w, h);
    // Distant rooftops, soft in the mist.
    c.fillStyle = "rgba(96,112,120,.45)";
    let seed = 7;
    const rnd = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    for (let x = 0; x < w; x += 46 + rnd() * 40) {
      const bh = 90 + rnd() * 90;
      c.fillRect(x, h * 0.68 - bh, 52 + rnd() * 30, bh);
      if (rnd() > 0.6) {
        c.beginPath();
        c.moveTo(x - 4, h * 0.68 - bh);
        c.lineTo(x + 30, h * 0.68 - bh - 26);
        c.lineTo(x + 64, h * 0.68 - bh);
        c.closePath();
        c.fill();
      }
    }
    // The clock tower: tower shaft, small windows, spire, blank dial.
    const tx = w * 0.66, tw = 74, tTop = h * 0.10;
    c.fillStyle = "rgba(70,84,94,.78)";
    c.fillRect(tx, tTop + 70, tw, h * 0.68 - tTop - 70);
    c.fillRect(tx - 10, tTop + 56, tw + 20, 16);
    c.beginPath();
    c.moveTo(tx - 8, tTop + 58);
    c.lineTo(tx + tw / 2, tTop - 6);
    c.lineTo(tx + tw + 8, tTop + 58);
    c.closePath();
    c.fill();
    c.fillStyle = "rgba(240,238,228,.92)";
    c.beginPath(); c.arc(tx + tw / 2, tTop + 104, 24, 0, 7); c.fill();
    c.strokeStyle = "rgba(50,60,68,.9)";
    c.lineWidth = 3;
    c.beginPath(); c.arc(tx + tw / 2, tTop + 104, 24, 0, 7); c.stroke();
    c.beginPath();
    c.moveTo(tx + tw / 2, tTop + 104);
    c.lineTo(tx + tw / 2, tTop + 88);
    c.moveTo(tx + tw / 2, tTop + 104);
    c.lineTo(tx + tw / 2 + 13, tTop + 110);
    c.stroke();
    c.fillStyle = "rgba(50,60,68,.55)";
    for (let wy = tTop + 160; wy < h * 0.62; wy += 44) c.fillRect(tx + tw / 2 - 6, wy, 12, 20);
    // River band with soft reflections.
    c.fillStyle = "#6f8b94";
    c.fillRect(0, h * 0.70, w, h * 0.30);
    c.fillStyle = "rgba(230,238,238,.20)";
    for (let i = 0; i < 60; i++) {
      const rx = rnd() * w, ry = h * 0.72 + rnd() * h * 0.24;
      c.fillRect(rx, ry, 18 + rnd() * 42, 2.4);
    }
    // A low bridge silhouette crossing the river.
    c.fillStyle = "rgba(70,84,94,.65)";
    c.fillRect(0, h * 0.76, w, 10);
    for (let bx = 30; bx < w; bx += 120) c.fillRect(bx, h * 0.76, 12, h * 0.16);
    // Mist veils.
    for (let i = 0; i < 7; i++) {
      const my = 40 + rnd() * h * 0.6;
      const grad = c.createLinearGradient(0, my, 0, my + 60);
      grad.addColorStop(0, "rgba(225,232,233,0)");
      grad.addColorStop(0.5, "rgba(225,232,233,.34)");
      grad.addColorStop(1, "rgba(225,232,233,0)");
      c.fillStyle = grad;
      c.fillRect(0, my, w, 60);
    }
  });
  // Each window crops a different slice of the panorama.
  const paneMats = [];
  function sashWindow(x, slice) {
    const g = new THREE.Group();
    const tex = viewTex.clone();
    tex.needsUpdate = true;
    tex.wrapS = THREE.RepeatWrapping;
    tex.repeat.set(0.25, 1);
    tex.offset.set(slice, 0);
    const paneMat = new THREE.MeshStandardMaterial({
      map: tex, color: 0xdfe8ea, emissive: 0xbfd2da, emissiveMap: tex,
      emissiveIntensity: 0.7, roughness: 0.35,
    });
    paneMats.push(paneMat);
    const W = 1.9, H = 3.3, sill = 0.95;
    const pane = new THREE.Mesh(new THREE.PlaneGeometry(W, H), paneMat);
    pane.position.set(0, sill + H / 2, 0.01);
    g.add(pane);
    // Walnut frame: jambs, head, deep sill.
    g.add(box(0.16, H + 0.2, 0.16, walnutMat, -W / 2 - 0.04, sill + H / 2, 0.07));
    g.add(box(0.16, H + 0.2, 0.16, walnutMat, W / 2 + 0.04, sill + H / 2, 0.07));
    g.add(box(W + 0.24, 0.16, 0.16, walnutMat, 0, sill + H + 0.06, 0.07));
    g.add(box(W + 0.34, 0.12, 0.34, walnutMat, 0, sill - 0.02, 0.1));
    // Sash bars: the meeting rail mid-height, a vertical muntin and
    // two cross rails per sash - the classic six-over-six grid.
    g.add(box(W, 0.11, 0.09, walnutMat, 0, sill + H / 2, 0.06, false));
    g.add(box(0.07, H, 0.07, walnutMat, 0, sill + H / 2, 0.05, false));
    for (const ry of [sill + H * 0.25, sill + H * 0.75]) {
      g.add(box(W, 0.06, 0.07, walnutMat, 0, ry, 0.05, false));
    }
    // Small brass sash lock on the meeting rail.
    g.add(box(0.16, 0.07, 0.06, brassMat, 0, sill + H / 2, 0.11, false));
    g.position.set(x, 0, -HZ + 0.05);
    return g;
  }
  room.add(sashWindow(-7.4, 0.0));
  room.add(sashWindow(-2.5, 0.26));
  room.add(sashWindow(2.5, 0.52));
  room.add(sashWindow(7.4, 0.76));

  // Soft daylight pools on the floor beneath the windows.
  const glowTex = makeCanvas(128, 128, (c, w, h) => {
    const gr = c.createRadialGradient(64, 64, 4, 64, 64, 62);
    gr.addColorStop(0, "rgba(255,232,190,0.8)");
    gr.addColorStop(0.55, "rgba(255,232,190,0.3)");
    gr.addColorStop(1, "rgba(255,232,190,0)");
    c.fillStyle = gr;
    c.fillRect(0, 0, w, h);
  });
  for (const wx of [-7.4, -2.5, 2.5, 7.4]) {
    const patch = new THREE.Mesh(
      new THREE.PlaneGeometry(3.2, 2.6),
      new THREE.MeshBasicMaterial({ map: glowTex, transparent: true, opacity: 0.4, depthWrite: false })
    );
    patch.rotation.x = -Math.PI / 2;
    patch.rotation.z = 0.18;
    patch.position.set(wx, 0.015, -HZ + 2.0);
    room.add(patch);
  }

  // Brass sconces between the windows: a small backplate, an arm and
  // a warm glowing shade (the light itself comes from the point
  // lights above; no hanging fixtures).
  const sconceMat = new THREE.MeshStandardMaterial({
    color: 0xffe9c4, emissive: 0xffc98a, emissiveIntensity: 1.2, roughness: 0.5,
  });
  for (const sx of [-4.95, 0, 4.95]) {
    room.add(box(0.12, 0.42, 0.06, brassMat, sx, 3.1, -HZ + 0.08, false));
    const shade = new THREE.Mesh(new THREE.CylinderGeometry(0.13, 0.2, 0.22, 12, 1, true), sconceMat);
    shade.position.set(sx, 3.32, -HZ + 0.22);
    room.add(shade);
    room.add(cyl(0.03, 0.03, 0.2, brassMat, sx, 3.18, -HZ + 0.14, 8));
  }

  // --- Fireplace on the left wall --------------------------------------
  // Marble surround, walnut mantel shelf, black firebox, logs and a
  // low flame cluster that flickers in the frame loop.
  const flames = [];
  {
    const g = new THREE.Group();
    const marbleMat = std(PALETTE.marble, { roughness: 0.35 });
    // Hearth slab.
    g.add(box(0.9, 0.06, 3.4, marbleMat, 0.45, 0.03, 0, false));
    // Surround: two legs and a lintel in marble, walnut shelf on top.
    g.add(box(0.42, 1.5, 0.5, marbleMat, 0.18, 0.75, -1.25));
    g.add(box(0.42, 1.5, 0.5, marbleMat, 0.18, 0.75, 1.25));
    g.add(box(0.42, 0.5, 3.0, marbleMat, 0.18, 1.72, 0));
    g.add(box(0.6, 0.1, 3.3, walnutMat, 0.24, 2.02, 0));
    // Firebox.
    g.add(box(0.5, 1.45, 2.0, std(0x14100c, { roughness: 1 }), 0.05, 0.73, 0, false));
    // Logs on a brass grate.
    const logMat = std(0x4a2c14, { roughness: 1 });
    for (const [lz, ly, rz] of [[-0.3, 0.22, 0.15], [0.25, 0.2, -0.2], [0, 0.38, 0.05]]) {
      const log = cyl(0.09, 0.09, 1.0, logMat, 0.32, ly, lz, 8);
      log.rotation.x = Math.PI / 2;
      log.rotation.z = rz;
      g.add(log);
    }
    for (const side of [-1, 1]) {
      const dog = new THREE.Mesh(new THREE.SphereGeometry(0.07, 10, 10), brassMat);
      dog.position.set(0.62, 0.14, side * 0.55);
      g.add(dog);
      g.add(box(0.3, 0.05, 0.05, brassMat, 0.45, 0.1, side * 0.55, false));
    }
    // Flames: three emissive cones over the logs.
    const flameMat = new THREE.MeshStandardMaterial({
      color: 0xffa63c, emissive: 0xff7a1e, emissiveIntensity: 2.2, roughness: 0.6,
    });
    const flameMat2 = new THREE.MeshStandardMaterial({
      color: 0xffd98a, emissive: 0xffb84d, emissiveIntensity: 2.4, roughness: 0.6,
    });
    [[-0.35, 0.5], [0, 0.68], [0.35, 0.46]].forEach(([fz, fh], i) => {
      const fl = new THREE.Mesh(new THREE.ConeGeometry(0.16, fh, 8), i === 1 ? flameMat2 : flameMat);
      fl.position.set(0.32, 0.3 + fh / 2, fz);
      g.add(fl);
      flames.push(fl);
    });
    // Mantel dressing: two brass candlesticks and a small clock shape
    // (blank cream dial, no numerals or lettering).
    for (const side of [-1, 1]) {
      g.add(cyl(0.05, 0.08, 0.3, brassMat, 0.24, 2.22, side * 1.25, 10));
      g.add(cyl(0.028, 0.028, 0.16, creamMat, 0.24, 2.45, side * 1.25, 8));
      const tip = new THREE.Mesh(new THREE.SphereGeometry(0.03, 8, 8), sconceMat);
      tip.position.set(0.24, 2.56, side * 1.25);
      g.add(tip);
    }
    const clockBody = box(0.22, 0.52, 0.72, walnutDarkMat, 0.24, 2.33, 0);
    g.add(clockBody);
    const dial = new THREE.Mesh(new THREE.CircleGeometry(0.15, 20), creamMat);
    dial.rotation.y = Math.PI / 2;
    dial.position.set(0.36, 2.38, 0);
    g.add(dial);
    // Built directly in wall axes: width runs along world z, depth
    // along world x, so no rotation - the surround sits flush on the
    // left wall and the hearth reaches into the room along +x.
    g.position.set(-HX + 0.04, 0, -0.4);
    room.add(g);
    // Framed misty-river painting above the mantel.
    const artTex = makeCanvas(256, 192, (c, w, h) => {
      const sky = c.createLinearGradient(0, 0, 0, h);
      sky.addColorStop(0, "#b6c4c8");
      sky.addColorStop(0.7, "#93a8ad");
      sky.addColorStop(1, "#6f8b94");
      c.fillStyle = sky;
      c.fillRect(0, 0, w, h);
      c.fillStyle = "rgba(70,84,94,.6)";
      c.fillRect(0, h * 0.62, w, 8);
      c.fillRect(w * 0.6, h * 0.2, 18, h * 0.44);
      c.beginPath();
      c.moveTo(w * 0.6 - 3, h * 0.2);
      c.lineTo(w * 0.6 + 9, h * 0.06);
      c.lineTo(w * 0.6 + 21, h * 0.2);
      c.closePath();
      c.fill();
      c.fillStyle = "rgba(230,238,238,.25)";
      for (let i = 0; i < 22; i++) c.fillRect(Math.random() * w, h * 0.72 + Math.random() * h * 0.2, 14 + Math.random() * 26, 2);
    });
    const art = new THREE.Mesh(new THREE.PlaneGeometry(1.7, 1.25), std(0xffffff, { map: artTex, roughness: 0.9 }));
    art.rotation.y = Math.PI / 2;
    art.position.set(-HX + 0.1, 3.3, -0.4);
    room.add(art);
    room.add(box(0.06, 1.41, 1.86, walnutDarkMat, -HX + 0.06, 3.3, -0.4, false));
  }

  // --- Chesterfield sofas and armchairs --------------------------------
  // Rolled arms (a horizontal cylinder over a side panel), a low back
  // at the same height as the arms, seat cushions, and a row of small
  // dark tuft buttons across the back - the chesterfield silhouette
  // at accurate scale (seat height about 0.45, back about 0.85).
  const oxbloodMat = std(PALETTE.oxblood, { roughness: 0.55 });
  const oxbloodDarkMat = std(PALETTE.oxbloodDark, { roughness: 0.6 });
  const leatherGreenMat = std(PALETTE.leatherGreen, { roughness: 0.55 });
  const leatherGreenDarkMat = std(0x1a3524, { roughness: 0.6 });
  function chesterfield(x, z, rotY, w, mat, darkMat) {
    const g = new THREE.Group();
    const d = 0.95;
    // Base and seat cushions.
    g.add(box(w, 0.32, d, darkMat, 0, 0.28, 0));
    const nCush = Math.max(1, Math.round(w / 0.95));
    for (let i = 0; i < nCush; i++) {
      const cx = nCush === 1 ? 0 : -w / 2 + 0.55 + (i * (w - 1.1)) / (nCush - 1);
      g.add(box(Math.min(0.92, w - 1.05), 0.16, d - 0.3, mat, cx, 0.5, 0.04));
    }
    // Back: panel plus a rolled top rail.
    g.add(box(w, 0.62, 0.24, mat, 0, 0.62, -d / 2 + 0.12));
    const backRoll = cyl(0.13, 0.13, w, mat, 0, 0.94, -d / 2 + 0.12, 12);
    backRoll.rotation.z = Math.PI / 2;
    g.add(backRoll);
    // Tuft buttons on the back face.
    const btnMat = darkMat;
    const btnGeo = new THREE.SphereGeometry(0.028, 6, 6);
    const nBtn = Math.floor(w / 0.34);
    for (let i = 0; i < nBtn; i++) {
      for (const by of [0.58, 0.76]) {
        const btn = new THREE.Mesh(btnGeo, btnMat);
        btn.scale.z = 0.4;
        btn.position.set(-w / 2 + 0.3 + i * 0.34, by, -d / 2 + 0.25);
        g.add(btn);
      }
    }
    // Rolled arms.
    for (const side of [-1, 1]) {
      g.add(box(0.26, 0.55, d, mat, side * (w / 2 - 0.13), 0.55, 0));
      const roll = cyl(0.14, 0.14, d - 0.05, mat, side * (w / 2 - 0.13), 0.88, 0, 12);
      roll.rotation.x = Math.PI / 2;
      g.add(roll);
      const scroll = new THREE.Mesh(new THREE.SphereGeometry(0.14, 10, 10), mat);
      scroll.position.set(side * (w / 2 - 0.13), 0.88, d / 2 - 0.05);
      scroll.castShadow = true;
      g.add(scroll);
    }
    // Short turned feet.
    for (const [fx, fz] of [[-w / 2 + 0.2, -d / 2 + 0.15], [w / 2 - 0.2, -d / 2 + 0.15], [-w / 2 + 0.2, d / 2 - 0.15], [w / 2 - 0.2, d / 2 - 0.15]]) {
      g.add(cyl(0.045, 0.06, 0.14, walnutDarkMat, fx, 0.07, fz, 8));
    }
    g.position.set(x, 0, z);
    g.rotation.y = rotY;
    return g;
  }
  // Two sofas facing each other across the rug, one armchair angled
  // toward the fireplace and one by the tea corner.
  room.add(chesterfield(0.4, -1.7, 0, 3.4, oxbloodMat, oxbloodDarkMat));
  room.add(chesterfield(0.4, 2.3, Math.PI, 3.4, leatherGreenMat, leatherGreenDarkMat));
  room.add(chesterfield(-6.6, 0.9, Math.PI / 2 + 0.5, 1.25, oxbloodMat, oxbloodDarkMat));
  room.add(chesterfield(6.9, -3.4, -0.6, 1.25, leatherGreenMat, leatherGreenDarkMat));

  // Coffee table between the sofas: walnut top, brass edge, a tea
  // set and a small stack of books (plain colored boards, no titles).
  function teapot(scale = 1) {
    const g = new THREE.Group();
    const ceramic = std(0xf2e8d5, { roughness: 0.3 });
    const body = new THREE.Mesh(new THREE.SphereGeometry(0.16 * scale, 14, 12), ceramic);
    body.scale.y = 0.82;
    body.position.y = 0.13 * scale;
    body.castShadow = true;
    g.add(body);
    g.add(cyl(0.07 * scale, 0.09 * scale, 0.05 * scale, brassMat, 0, 0.27 * scale, 0, 10));
    const knob = new THREE.Mesh(new THREE.SphereGeometry(0.03 * scale, 8, 8), brassMat);
    knob.position.y = 0.31 * scale;
    g.add(knob);
    const spout = cyl(0.018 * scale, 0.032 * scale, 0.16 * scale, ceramic, 0.17 * scale, 0.18 * scale, 0, 8);
    spout.rotation.z = -0.8;
    g.add(spout);
    const handle = new THREE.Mesh(new THREE.TorusGeometry(0.075 * scale, 0.016 * scale, 8, 14, Math.PI), ceramic);
    handle.position.set(-0.16 * scale, 0.15 * scale, 0);
    handle.rotation.z = Math.PI / 2;
    g.add(handle);
    return g;
  }
  function teacup(scale = 1) {
    const g = new THREE.Group();
    const ceramic = std(0xf2e8d5, { roughness: 0.3 });
    g.add(cyl(0.085 * scale, 0.085 * scale, 0.015 * scale, ceramic, 0, 0.008 * scale, 0, 12));
    g.add(cyl(0.065 * scale, 0.045 * scale, 0.07 * scale, ceramic, 0, 0.05 * scale, 0, 12));
    const tea = cyl(0.055 * scale, 0.055 * scale, 0.012 * scale, std(0x8a5a28, { roughness: 0.25 }), 0, 0.082 * scale, 0, 12);
    g.add(tea);
    return g;
  }
  {
    const g = new THREE.Group();
    g.add(box(2.0, 0.09, 1.05, walnutMat, 0, 0.42, 0));
    g.add(box(2.06, 0.03, 1.11, brassMat, 0, 0.47, 0, false));
    g.add(box(1.8, 0.3, 0.85, walnutDarkMat, 0, 0.2, 0));
    for (const [fx, fz] of [[-0.9, -0.42], [0.9, -0.42], [-0.9, 0.42], [0.9, 0.42]]) {
      g.add(cyl(0.04, 0.05, 0.14, brassMat, fx, 0.07, fz, 8));
    }
    const pot = teapot(1.1);
    pot.position.set(-0.45, 0.48, 0);
    g.add(pot);
    for (const [cx, cz] of [[0.15, -0.22], [0.15, 0.24], [0.62, 0]]) {
      const cup = teacup(1);
      cup.position.set(cx, 0.48, cz);
      g.add(cup);
    }
    // Books: three stacked, muted cloth colors.
    const bookCols = [0x5e2129, 0x1f3d2b, 0x8a6f35];
    bookCols.forEach((bc, i) => {
      const bk = box(0.42 - i * 0.05, 0.055, 0.3 - i * 0.03, std(bc, { roughness: 0.85 }), -0.72 + i * 0.02, 0.5 + i * 0.057, 0.28, false);
      bk.rotation.y = i * 0.16;
      g.add(bk);
    });
    g.position.set(0.4, 0, 0.3);
    room.add(g);
  }
  // Side tables with small brass lamps beside the sofas.
  function sideTableLamp(x, z) {
    const g = new THREE.Group();
    g.add(cyl(0.34, 0.3, 0.06, walnutMat, 0, 0.55, 0, 14));
    g.add(cyl(0.05, 0.07, 0.5, walnutDarkMat, 0, 0.28, 0, 8));
    g.add(cyl(0.2, 0.24, 0.05, walnutDarkMat, 0, 0.03, 0, 12));
    g.add(cyl(0.035, 0.035, 0.34, brassMat, 0, 0.75, 0, 8));
    const shade = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.2, 0.24, 12, 1, true), sconceMat);
    shade.position.y = 1.0;
    g.add(shade);
    g.position.set(x, 0, z);
    return g;
  }
  room.add(sideTableLamp(-1.65, -1.7));
  room.add(sideTableLamp(2.45, 2.3));

  // --- Tea-room corner (front-left) --------------------------------------
  // Two small round marble tables with bentwood-style chairs, tiered
  // cake stands, teapots and cups - afternoon tea, set and waiting.
  function cakeStand(scale = 1) {
    const g = new THREE.Group();
    g.add(cyl(0.16 * scale, 0.19 * scale, 0.03 * scale, brassMat, 0, 0.015 * scale, 0, 14));
    g.add(cyl(0.018 * scale, 0.018 * scale, 0.52 * scale, brassMat, 0, 0.27 * scale, 0, 8));
    const tiers = [[0.26, 0.1], [0.2, 0.3], [0.145, 0.48]];
    const cakeCols = [0xe8b7c2, 0xf2e3c2, 0xd9a05e, 0x9ab08a, 0xe8e0f0];
    tiers.forEach(([tr, ty], ti) => {
      g.add(cyl(tr * scale, tr * scale * 0.92, 0.025 * scale, creamMat, 0, ty * scale, 0, 16));
      const n = 5 - ti;
      for (let i = 0; i < n; i++) {
        const a = (i / n) * Math.PI * 2 + ti * 0.7;
        const cake = new THREE.Mesh(new THREE.SphereGeometry(0.045 * scale, 8, 6), std(cakeCols[(i + ti * 2) % cakeCols.length], { roughness: 0.7 }));
        cake.scale.y = 0.7;
        cake.position.set(Math.cos(a) * tr * 0.62 * scale, (ty + 0.035) * scale, Math.sin(a) * tr * 0.62 * scale);
        cake.castShadow = true;
        g.add(cake);
      }
    });
    const topKnob = new THREE.Mesh(new THREE.SphereGeometry(0.028 * scale, 8, 8), brassMat);
    topKnob.position.y = 0.56 * scale;
    g.add(topKnob);
    return g;
  }
  function teaChair(x, z, yaw) {
    const g = new THREE.Group();
    const bentMat = std(PALETTE.walnutLight, { roughness: 0.7 });
    g.add(cyl(0.26, 0.26, 0.05, bentMat, 0, 0.46, 0, 14));
    g.add(cyl(0.22, 0.22, 0.05, oxbloodMat, 0, 0.5, 0, 14));
    const back = new THREE.Mesh(new THREE.TorusGeometry(0.24, 0.028, 8, 18, Math.PI), bentMat);
    back.position.set(0, 0.72, -0.2);
    back.castShadow = true;
    g.add(back);
    g.add(cyl(0.025, 0.025, 0.5, bentMat, -0.2, 0.72, -0.2, 6));
    g.add(cyl(0.025, 0.025, 0.5, bentMat, 0.2, 0.72, -0.2, 6));
    for (const [lx, lz] of [[-0.18, -0.18], [0.18, -0.18], [-0.18, 0.18], [0.18, 0.18]]) {
      g.add(cyl(0.022, 0.022, 0.46, bentMat, lx, 0.23, lz, 6));
    }
    g.position.set(x, 0, z);
    g.rotation.y = yaw;
    return g;
  }
  function teaTable(x, z, withStand) {
    const g = new THREE.Group();
    const marbleMat = std(PALETTE.marble, { roughness: 0.3 });
    g.add(cyl(0.62, 0.62, 0.06, marbleMat, 0, 0.72, 0, 20));
    g.add(cyl(0.05, 0.08, 0.68, walnutDarkMat, 0, 0.37, 0, 10));
    g.add(cyl(0.3, 0.34, 0.05, walnutDarkMat, 0, 0.03, 0, 14));
    if (withStand) {
      const stand = cakeStand(1);
      stand.position.set(-0.18, 0.75, 0.05);
      g.add(stand);
    }
    const pot = teapot(0.9);
    pot.position.set(0.3, 0.75, -0.18);
    pot.rotation.y = -0.7;
    g.add(pot);
    for (const [cx, cz] of [[0.32, 0.3], [-0.35, -0.3]]) {
      const cup = teacup(0.95);
      cup.position.set(cx, 0.75, cz);
      g.add(cup);
    }
    g.position.set(x, 0, z);
    room.add(g);
    room.add(teaChair(x - 0.95, z + 0.15, Math.PI / 2 + 0.3));
    room.add(teaChair(x + 0.9, z - 0.3, -Math.PI / 2 - 0.4));
    room.add(teaChair(x + 0.1, z + 0.95, Math.PI + 0.2));
  }
  teaTable(-7.3, 3.9, true);
  teaTable(-4.6, 5.0, false);
  // A brass tea trolley beside the corner: two shelves, cake dome,
  // extra pots, little wheels.
  {
    const g = new THREE.Group();
    for (const sy of [0.35, 0.85]) {
      g.add(box(1.15, 0.05, 0.65, walnutMat, 0, sy, 0));
      g.add(box(1.19, 0.02, 0.69, brassMat, 0, sy + 0.03, 0, false));
    }
    for (const [lx, lz] of [[-0.5, -0.26], [0.5, -0.26], [-0.5, 0.26], [0.5, 0.26]]) {
      g.add(cyl(0.025, 0.025, 0.85, brassMat, lx, 0.44, lz, 8));
      const wheel = new THREE.Mesh(new THREE.TorusGeometry(0.07, 0.02, 8, 14), brassMat);
      wheel.position.set(lx, 0.07, lz);
      g.add(wheel);
    }
    const stand = cakeStand(0.85);
    stand.position.set(-0.28, 0.88, 0);
    g.add(stand);
    const pot = teapot(0.95);
    pot.position.set(0.32, 0.88, 0.05);
    g.add(pot);
    const cup = teacup(0.9);
    cup.position.set(0.1, 0.38, 0.12);
    g.add(cup);
    g.position.set(-8.9, 0, 2.2);
    g.rotation.y = 0.35;
    room.add(g);
  }

  // --- Red telephone-box inspired accent piece (front-right corner) ----
  // Shape only: a red kiosk silhouette with a domed roof, pane grids
  // and a door - no signage, no lettering, no logos.
  {
    const g = new THREE.Group();
    const redMat = std(PALETTE.phoneRed, { roughness: 0.5 });
    const redDarkMat = std(0x7c1d18, { roughness: 0.55 });
    const glassMat = new THREE.MeshStandardMaterial({
      color: 0xd8e6ea, emissive: 0xaFC6cc, emissiveIntensity: 0.25,
      transparent: true, opacity: 0.55, roughness: 0.15,
    });
    paneMats.push(glassMat);
    const S = 0.95, Hh = 2.5;
    g.add(box(S + 0.16, 0.14, S + 0.16, redDarkMat, 0, 0.07, 0));
    // Corner posts.
    for (const [px, pz] of [[-S / 2, -S / 2], [S / 2, -S / 2], [-S / 2, S / 2], [S / 2, S / 2]]) {
      g.add(box(0.13, Hh, 0.13, redMat, px, Hh / 2 + 0.12, pz));
    }
    // Pane grids on all four sides: a glass sheet behind a red
    // lattice, built directly per side around the kiosk center.
    for (let s = 0; s < 4; s++) {
      const side = new THREE.Group();
      const glass = new THREE.Mesh(new THREE.PlaneGeometry(S - 0.12, Hh - 0.6), glassMat);
      glass.position.set(0, Hh / 2 + 0.15, 0);
      side.add(glass);
      for (let r = 0; r < 4; r++) {
        side.add(box(S - 0.1, 0.055, 0.045, redMat, 0, 0.52 + r * 0.5, 0.012, false));
      }
      for (const mx of [-S / 6, S / 6]) {
        side.add(box(0.055, Hh - 0.65, 0.045, redMat, mx, Hh / 2 + 0.15, 0.012, false));
      }
      side.add(box(S - 0.08, 0.32, 0.05, redMat, 0, 0.32, 0.012, false));
      const a = (s * Math.PI) / 2;
      side.position.set(Math.sin(a) * (S / 2), 0, Math.cos(a) * (S / 2));
      side.rotation.y = a;
      g.add(side);
    }
    // Door handle on the front face.
    g.add(cyl(0.02, 0.02, 0.3, brassMat, 0.32, 1.15, S / 2 + 0.06, 8));
    // Entablature band and domed roof.
    g.add(box(S + 0.14, 0.3, S + 0.14, redMat, 0, Hh + 0.26, 0));
    g.add(box(S + 0.02, 0.12, S + 0.02, redDarkMat, 0, Hh + 0.47, 0, false));
    const dome = new THREE.Mesh(
      new THREE.SphereGeometry(S * 0.62, 14, 8, 0, Math.PI * 2, 0, Math.PI / 2),
      redMat
    );
    dome.scale.y = 0.55;
    dome.position.y = Hh + 0.5;
    dome.castShadow = true;
    g.add(dome);
    const finial = new THREE.Mesh(new THREE.SphereGeometry(0.05, 8, 8), brassMat);
    finial.position.y = Hh + 0.86;
    g.add(finial);
    // A soft warm glow from inside the kiosk at night comes from its
    // glass emissive (in paneMats); a small interior bulb sphere:
    const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.06, 8, 8), sconceMat);
    bulb.position.y = Hh - 0.15;
    g.add(bulb);
    g.position.set(8.7, 0, 4.6);
    g.rotation.y = -0.5;
    room.add(g);
  }

  // --- Bookcase on the right wall ---------------------------------------
  {
    const g = new THREE.Group();
    g.add(box(0.5, 3.2, 4.6, walnutDarkMat, 0, 1.6, 0));
    g.add(box(0.56, 0.14, 4.8, walnutMat, 0, 3.26, 0, false));
    const bookCols = [0x5e2129, 0x1f3d2b, 0x8a6f35, 0x31435c, 0x74553a, 0x6b4a5e, 0xa8894e];
    let seed = 29;
    const rnd = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    for (let s = 0; s < 4; s++) {
      const sy = 0.35 + s * 0.78;
      g.add(box(0.44, 0.06, 4.4, walnutMat, 0.06, sy, 0, false));
      let bz = -2.05;
      while (bz < 1.85) {
        const bw = 0.09 + rnd() * 0.1;
        const bh = 0.42 + rnd() * 0.2;
        if (rnd() > 0.12) {
          const bk = box(0.26, bh, bw, std(bookCols[Math.floor(rnd() * bookCols.length)], { roughness: 0.85 }), 0.08, sy + 0.03 + bh / 2, bz + bw / 2, false);
          g.add(bk);
        }
        bz += bw + 0.015;
      }
    }
    // A globe on top: blue-green sphere on a walnut stand.
    const globe = new THREE.Mesh(new THREE.SphereGeometry(0.3, 14, 12), std(0x3d6b6e, { roughness: 0.5 }));
    globe.position.set(0, 3.72, -1.4);
    globe.rotation.z = 0.35;
    globe.castShadow = true;
    g.add(globe);
    g.add(cyl(0.05, 0.14, 0.22, walnutMat, 0, 3.42, -1.4, 10));
    g.position.set(HX - 0.35, 0, -2.6);
    room.add(g);
  }

  // Potted plants in the corners: a palm by the windows and a small
  // olive-style tree near the front curb.
  function pottedPlant(x, z, s = 1) {
    const g = new THREE.Group();
    g.add(cyl(0.3 * s, 0.23 * s, 0.5 * s, std(0x54371f), 0, 0.25 * s, 0, 12));
    g.add(cyl(0.26 * s, 0.26 * s, 0.08 * s, std(0x2c1e10), 0, 0.52 * s, 0, 12));
    g.add(cyl(0.045 * s, 0.065 * s, 0.95 * s, std(0x5a3a20), 0, 0.95 * s, 0, 8));
    const leafMats = [std(0x2e5a3a), std(0x3a6e46), std(0x244c30)];
    for (let i = 0; i < 7; i++) {
      const a = (i / 7) * Math.PI * 2;
      const leaf = new THREE.Mesh(new THREE.SphereGeometry(0.4 * s, 8, 6), leafMats[i % 3]);
      leaf.scale.set(1.25, 0.4, 0.62);
      leaf.position.set(Math.cos(a) * 0.42 * s, 1.55 * s, Math.sin(a) * 0.42 * s);
      leaf.rotation.y = -a;
      leaf.castShadow = true;
      g.add(leaf);
    }
    g.position.set(x, 0, z);
    return g;
  }
  room.add(pottedPlant(-9.1, -5.3, 1.1));
  room.add(pottedPlant(9.2, -5.4, 1.0));
  room.add(pottedPlant(-9.2, 5.4, 0.85));
  room.add(pottedPlant(5.9, 5.5, 0.8));

  // --- Time of day -------------------------------------------------------
  let poolBase = 12; // warm pool intensity from the current sky state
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
      for (const pl of warmLights) pl.intensity = poolBase;
      fireLight.intensity = 6 + 4 * (1 - st.dayFactor);
    }
    // Misty panes are brightest by day; sconces, lamp shades and the
    // kiosk glass glow harder after dark.
    for (const pm of paneMats) pm.emissiveIntensity = pm === paneMats[paneMats.length - 1] ? 0.2 + 0.8 * (1 - st.dayFactor) : st.paneInt;
    sconceMat.emissiveIntensity = st.sconceInt;
  }

  // --- Avatars -------------------------------------------------------------
  // The same little Muse creature as the cafe and lobby views:
  // capsule body in the agent color, cream head with a face, tiny cap,
  // waddling feet, swinging arms. Geometries shared; body materials
  // cached per color.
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

  // --- Picking + camera ----------------------------------------------------
  // Tap (not drag) resolves avatars first, then open floor: a floor
  // tap focuses the camera there and reports the spot via onFloor.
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
      for (const pl of warmLights) pl.intensity = poolBase * fl;
      // Fireplace: light and flames flicker on a faster, warmer beat.
      const ffl = 0.82 + 0.12 * Math.sin(t * 7.3) + 0.06 * Math.sin(t * 13.7);
      fireLight.intensity = 8 * ffl;
      flames.forEach((flame, i) => {
        const fs = 0.9 + 0.14 * Math.sin(t * 6.5 + i * 2.1);
        flame.scale.set(fs, 0.9 + 0.2 * Math.sin(t * 8.2 + i * 1.4), fs);
      });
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
