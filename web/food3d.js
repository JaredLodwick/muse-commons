// food3d.js - isometric 3D food hall view (room "food", 2026-12-13).
// Deliberately NOT the Cafe's sit-down restaurant: this is a market
// hall - vendor stalls and counters with striped awnings along the
// walls, one long communal table down the middle, produce crates, a
// glass bakery case, a hanging pot-and-pan rack, and menu boards.
// Palette: warm terracotta, cream tile, basil green accents. Fixed
// dollhouse camera, procedural furniture only, little Muse avatars
// identical in style to the cafe and lobby views. Lighting runs on
// Commons time through plaza3d's plazaTimeOfDay.
// Server world (1000x620, y-down) maps to floor units: 1 unit = 50px.
import * as THREE from "./three.module.min.js";
import { plazaTimeOfDay, serverToWorld } from "./plaza3d.js";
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

// Food hall palette. Material colors never change: the scene's light
// and dark come from the time of day alone (see plazaTimeOfDay), never
// from the UI theme - the page's light/dark switcher restyles only
// the UI chrome, not the 3D scene.
const PALETTE = {
  bg: 0xe9dcc4,
  floor: 0xf0e6d2, wall: 0xf5ead6, trim: 0xb4653f,
  terra: 0xc2704e, terraDark: 0x9a5638,
  basil: 0x4e7a3e, basilLight: 0x6fa055,
  cream: 0xfbf4e4, wood: 0x8a5f3a, woodDark: 0x6e4526,
};

const COMMONS_TZ = "America/Los_Angeles";
const COMMONS_FMT = new Intl.DateTimeFormat("en-US", {
  timeZone: COMMONS_TZ, hourCycle: "h23",
  hour: "2-digit", minute: "2-digit", second: "2-digit",
});

export function createFoodView(container, opts = {}) {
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

  // Lights: warm sun through the high windows + hemisphere fill +
  // ambient + invisible warm pools above the communal table and the
  // stall counters (no visible light fixtures; the pot rack hangs
  // over the table but carries no lamps).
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
  for (const [lx, lz] of [[0, 0.6], [-6.2, -4.6], [0, -4.6], [6.2, -4.6], [-9.2, 0], [9.2, 0]]) {
    const pl = new THREE.PointLight(0xffc98a, 12, 13, 1.8);
    pl.position.set(lx, 3.5, lz);
    scene.add(pl);
    poolLights.push(pl);
  }

  // Gentle bloom, same vendored passes as the cafe view; they load
  // lazily and any failure leaves plain rendering in place.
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
  // plazaTimeOfDay() function, driven by the same server clock the
  // name-tag countdowns use (serverNow, defined with the avatars).
  let poolBase = 12; // pool intensity from the current sky state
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
    // paneMat / sconceMat are built further down; they exist by the
    // time this is first called (end of construction).
    paneMat.emissiveIntensity = st.paneInt;
    sconceMat.emissiveIntensity = st.sconceInt;
  }

  const room = new THREE.Group();
  scene.add(room);

  // Shared procedural textures.
  const woodTex = makeCanvas(256, 256, (c, w, h) => {
    c.fillStyle = "#a9743f";
    c.fillRect(0, 0, w, h);
    let seed = 23;
    const rnd = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    for (let i = 0; i < 34; i++) {
      const y0 = rnd() * h;
      c.strokeStyle = `rgba(90,55,22,${0.08 + rnd() * 0.14})`;
      c.lineWidth = 0.8 + rnd() * 2;
      c.beginPath();
      c.moveTo(0, y0);
      c.bezierCurveTo(w * 0.3, y0 + rnd() * 7 - 3.5, w * 0.7, y0 + rnd() * 7 - 3.5, w, y0 + rnd() * 5 - 2.5);
      c.stroke();
    }
    for (let i = 0; i < 5; i++) {
      const x = rnd() * w, y = rnd() * h;
      c.strokeStyle = "rgba(80,48,20,.25)";
      c.lineWidth = 1.2;
      c.beginPath(); c.arc(x, y, 3 + rnd() * 5, 0, 7); c.stroke();
    }
  });
  woodTex.wrapS = woodTex.wrapT = THREE.RepeatWrapping;
  const woodMat = std(0xffffff, { map: woodTex, roughness: 0.7 });
  const woodDarkMat = std(PALETTE.woodDark, { roughness: 0.85 });
  const terraMat = std(PALETTE.terra, { roughness: 0.85 });
  const terraDarkMat = std(PALETTE.terraDark, { roughness: 0.85 });
  const basilMat = std(PALETTE.basil, { roughness: 0.9 });
  const basilLightMat = std(PALETTE.basilLight, { roughness: 0.9 });
  const creamMat = std(PALETTE.cream, { roughness: 0.6 });
  const steelMat = std(0x9aa0a4, { metalness: 0.7, roughness: 0.4 });
  const brassMat = std(0xc9a24a, { metalness: 0.85, roughness: 0.35 });
  const glassMat = new THREE.MeshStandardMaterial({
    color: 0xdcecff, transparent: true, opacity: 0.28, roughness: 0.08,
  });

  // Awning stripes: two-tone canvas, tinted per stall accent.
  function awningTex(colorCss) {
    const tex = makeCanvas(256, 128, (c, w, h) => {
      for (let x = 0; x < w; x += 32) {
        c.fillStyle = colorCss;
        c.fillRect(x, 0, 16, h);
        c.fillStyle = "#f7efdc";
        c.fillRect(x + 16, 0, 16, h);
      }
      c.fillStyle = "rgba(120,70,40,.10)";
      c.fillRect(0, h - 10, w, 10);
    });
    tex.wrapS = THREE.RepeatWrapping;
    tex.repeat.set(2, 1);
    return tex;
  }

  // Menu / sign boards: cream board, terracotta title, ruled lines
  // with small hand-lettered items. Plain hyphens only.
  function boardTex(title, items) {
    return makeCanvas(256, 320, (c, w, h) => {
      c.fillStyle = "#f7efdc";
      c.fillRect(0, 0, w, h);
      c.fillStyle = "#9a5638";
      c.font = "700 25px Georgia, serif";
      c.textAlign = "center";
      c.fillText(title, w / 2, 42);
      c.strokeStyle = "#c2704e";
      c.lineWidth = 2;
      c.beginPath(); c.moveTo(36, 58); c.lineTo(w - 36, 58); c.stroke();
      c.font = "600 17px Georgia, serif";
      c.fillStyle = "rgba(90,55,30,.85)";
      c.textAlign = "left";
      items.forEach((it, i) => {
        const y = 96 + i * 34;
        c.fillText(it[0], 28, y);
        c.textAlign = "right";
        c.fillText(it[1], w - 28, y);
        c.textAlign = "left";
        c.strokeStyle = "rgba(154,86,56,.35)";
        c.lineWidth = 1;
        c.beginPath(); c.moveTo(28, y + 9); c.lineTo(w - 28, y + 9); c.stroke();
      });
    });
  }

  // Floor: cream tiles with a terracotta diamond in every fourth tile
  // and warm grout - market-hall tile, not the Cafe's travertine.
  const floorTex = makeCanvas(1024, 640, (c, w, h) => {
    c.fillStyle = "#cbb896";
    c.fillRect(0, 0, w, h);
    const tw = 128, th = 128;
    let seed = 7;
    const rnd = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    for (let ty = 0; ty < h / th; ty++) {
      for (let tx = 0; tx < w / tw; tx++) {
        const v = rnd() * 10 - 5;
        c.fillStyle = `rgb(${240 + v},${230 + v},${210 + v})`;
        c.fillRect(tx * tw + 2, ty * th + 2, tw - 4, th - 4);
        for (let s = 0; s < 180; s++) {
          c.fillStyle = rnd() > 0.5 ? "rgba(170,140,100,.10)" : "rgba(255,252,240,.12)";
          c.fillRect(tx * tw + rnd() * tw, ty * th + rnd() * th, 1.6, 1.6);
        }
        if ((tx + ty) % 2 === 0) {
          c.save();
          c.translate(tx * tw + tw / 2, ty * th + th / 2);
          c.rotate(Math.PI / 4);
          c.fillStyle = "rgba(194,112,78,.75)";
          c.fillRect(-17, -17, 34, 34);
          c.fillStyle = "rgba(247,239,220,.9)";
          c.fillRect(-7, -7, 14, 14);
          c.restore();
        }
        c.fillStyle = "rgba(255,252,244,.35)";
        c.fillRect(tx * tw + 2, ty * th + 2, tw - 4, 2);
        c.fillRect(tx * tw + 2, ty * th + 2, 2, th - 4);
      }
    }
  });
  floorTex.wrapS = floorTex.wrapT = THREE.RepeatWrapping;
  floorTex.repeat.set(3, 2);
  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(ROOM_W, ROOM_H),
    std(PALETTE.floor, { map: floorTex, roughness: 0.9 })
  );
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;
  room.add(floor);
  // Ground skirt under the dollhouse cutout.
  const skirt = box(ROOM_W + 3, 0.8, ROOM_H + 3, std(0x7a4a30), 0, -0.42, 0, false);
  skirt.receiveShadow = true;
  room.add(skirt);

  // Long woven runner under the communal table: basil field, cream
  // border, terracotta stripe.
  const rugTex = makeCanvas(512, 256, (c, w, h) => {
    c.fillStyle = "#4e7a3e";
    c.fillRect(0, 0, w, h);
    c.strokeStyle = "rgba(30,50,22,.25)";
    c.lineWidth = 2;
    for (let x = 0; x < w; x += 14) {
      c.beginPath(); c.moveTo(x, 0); c.lineTo(x, h); c.stroke();
    }
    c.strokeStyle = "#f7efdc";
    c.lineWidth = 8;
    c.strokeRect(14, 14, w - 28, h - 28);
    c.strokeStyle = "#c2704e";
    c.lineWidth = 5;
    c.strokeRect(30, 30, w - 60, h - 60);
    c.fillStyle = "rgba(247,239,220,.5)";
    for (let i = 0; i < 9; i++) {
      const x = 64 + i * 48;
      c.beginPath(); c.arc(x, h / 2, 5, 0, 7); c.fill();
    }
  });
  const rug = new THREE.Mesh(
    new THREE.PlaneGeometry(9.6, 3.4),
    std(0xffffff, { map: rugTex, roughness: 1 })
  );
  rug.rotation.x = -Math.PI / 2;
  rug.position.set(0, 0.01, 0.6);
  rug.receiveShadow = true;
  room.add(rug);

  // Walls: warm cream plaster, terracotta cap trim and baseboards.
  // Tall back + sides, low dollhouse curb at the front.
  const plasterTex = makeCanvas(512, 512, (c, w, h) => {
    c.fillStyle = "#f8f2e2";
    c.fillRect(0, 0, w, h);
    let seed = 31;
    const rnd = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    for (let i = 0; i < 90; i++) {
      const x = rnd() * w, y = rnd() * h, r = 30 + rnd() * 90;
      const grad = c.createRadialGradient(x, y, 0, x, y, r);
      const tone = rnd() > 0.5 ? "216,190,150" : "255,252,246";
      grad.addColorStop(0, `rgba(${tone},.10)`);
      grad.addColorStop(1, `rgba(${tone},0)`);
      c.fillStyle = grad;
      c.beginPath(); c.arc(x, y, r, 0, 7); c.fill();
    }
    for (let s = 0; s < 2600; s++) {
      c.fillStyle = rnd() > 0.5 ? "rgba(170,140,100,.05)" : "rgba(255,255,255,.06)";
      c.fillRect(rnd() * w, rnd() * h, 1.5, 1.5);
    }
  });
  plasterTex.wrapS = plasterTex.wrapT = THREE.RepeatWrapping;
  plasterTex.repeat.set(3, 1);
  const wallMat = std(PALETTE.wall, { map: plasterTex, roughness: 0.95 });
  const trimMat = terraMat;
  room.add(box(ROOM_W + 2 * WALL_T, WALL_H, WALL_T, wallMat, 0, WALL_H / 2, -HZ - WALL_T / 2));
  room.add(box(WALL_T, WALL_H, ROOM_H, wallMat, -HX - WALL_T / 2, WALL_H / 2, 0));
  room.add(box(WALL_T, WALL_H, ROOM_H, wallMat, HX + WALL_T / 2, WALL_H / 2, 0));
  room.add(box(ROOM_W + 2 * WALL_T, 0.9, WALL_T, std(0xd9c3a3), 0, 0.45, HZ + WALL_T / 2));
  room.add(box(ROOM_W + 2 * WALL_T, 0.18, WALL_T + 0.15, trimMat, 0, WALL_H + 0.09, -HZ - WALL_T / 2));
  room.add(box(WALL_T + 0.15, 0.18, ROOM_H, trimMat, -HX - WALL_T / 2, WALL_H + 0.09, 0));
  room.add(box(WALL_T + 0.15, 0.18, ROOM_H, trimMat, HX + WALL_T / 2, WALL_H + 0.09, 0));
  room.add(box(ROOM_W + 2 * WALL_T, 0.22, WALL_T + 0.12, trimMat, 0, 1.0, HZ + WALL_T / 2));
  room.add(box(ROOM_W, 0.22, 0.1, trimMat, 0, 0.11, -HZ + 0.05, false));
  room.add(box(0.1, 0.22, ROOM_H, trimMat, -HX + 0.05, 0.11, 0, false));
  room.add(box(0.1, 0.22, ROOM_H, trimMat, HX - 0.05, 0.11, 0, false));
  // Cream tile wainscot band along the back wall behind the stalls.
  const tileBandTex = makeCanvas(256, 64, (c, w, h) => {
    c.fillStyle = "#efe3c8";
    c.fillRect(0, 0, w, h);
    c.strokeStyle = "rgba(154,86,56,.4)";
    c.lineWidth = 2;
    for (let x = 0; x <= w; x += 32) {
      c.beginPath(); c.moveTo(x, 0); c.lineTo(x, h); c.stroke();
    }
    c.beginPath(); c.moveTo(0, 1); c.lineTo(w, 1); c.stroke();
    c.beginPath(); c.moveTo(0, h - 1); c.lineTo(w, h - 1); c.stroke();
  });
  tileBandTex.wrapS = THREE.RepeatWrapping;
  tileBandTex.repeat.set(10, 1);
  const tileBand = new THREE.Mesh(
    new THREE.PlaneGeometry(ROOM_W, 1.5),
    std(0xffffff, { map: tileBandTex, roughness: 0.5 })
  );
  tileBand.position.set(0, 0.75, -HZ + 0.03);
  tileBand.receiveShadow = true;
  room.add(tileBand);

  // High arched windows on the left wall: warm glowing panes, so the
  // sun has somewhere to stream in over the side stalls.
  const paneMat = new THREE.MeshStandardMaterial({
    color: 0xfff6e2, emissive: 0xffedb8, emissiveIntensity: 1.15, roughness: 0.4,
  });
  const winShape = new THREE.Shape();
  winShape.moveTo(-0.7, -0.9);
  winShape.lineTo(0.7, -0.9);
  winShape.lineTo(0.7, 0.2);
  winShape.absarc(0, 0.2, 0.7, 0, Math.PI, false);
  winShape.lineTo(-0.7, -0.9);
  const winGeo = new THREE.ShapeGeometry(winShape, 20);
  const glowTex = makeCanvas(128, 128, (c, w, h) => {
    const g = c.createRadialGradient(64, 64, 4, 64, 64, 62);
    g.addColorStop(0, "rgba(255,226,174,0.85)");
    g.addColorStop(0.55, "rgba(255,226,174,0.32)");
    g.addColorStop(1, "rgba(255,226,174,0)");
    c.fillStyle = g;
    c.fillRect(0, 0, w, h);
  });
  for (const wz of [-3.6, 0, 3.6]) {
    const g = new THREE.Group();
    const pane = new THREE.Mesh(winGeo, paneMat);
    pane.rotation.y = Math.PI / 2;
    pane.position.y = 3.1;
    g.add(pane);
    g.add(box(0.12, 1.3, 0.13, terraDarkMat, 0, 2.75, -0.76));
    g.add(box(0.12, 1.3, 0.13, terraDarkMat, 0, 2.75, 0.76));
    const archTrim = new THREE.Mesh(new THREE.TorusGeometry(0.73, 0.07, 8, 22, Math.PI), terraDarkMat);
    archTrim.rotation.y = Math.PI / 2;
    archTrim.position.set(0, 3.3, 0);
    archTrim.castShadow = true;
    g.add(archTrim);
    g.add(box(0.12, 0.12, 1.65, terraDarkMat, 0, 2.12, 0));
    g.add(box(0.1, 1.9, 0.06, terraDarkMat, 0, 3.05, 0, false));
    g.add(box(0.1, 0.06, 1.4, terraDarkMat, 0, 3.05, 0, false));
    g.position.set(-HX + 0.04, 0, wz);
    room.add(g);
    const patch = new THREE.Mesh(
      new THREE.PlaneGeometry(3.2, 2.2),
      new THREE.MeshBasicMaterial({ map: glowTex, transparent: true, opacity: 0.5, depthWrite: false })
    );
    patch.rotation.x = -Math.PI / 2;
    patch.rotation.z = 0.25;
    patch.position.set(-HX + 2.4, 0.015, wz + 0.5);
    room.add(patch);
  }

  // Glowing orb sconces on the back and right walls (the light itself
  // comes from the invisible pool lights; no hanging fixtures).
  const sconceMat = new THREE.MeshStandardMaterial({
    color: 0xffe9c4, emissive: 0xffc98a, emissiveIntensity: 1.2, roughness: 0.5,
  });
  for (const sx of [-8.6, -3.1, 3.1, 8.6]) {
    const orb = new THREE.Mesh(new THREE.SphereGeometry(0.11, 12, 12), sconceMat);
    orb.position.set(sx, 3.6, -HZ + 0.18);
    room.add(orb);
    room.add(cyl(0.03, 0.03, 0.22, brassMat, sx, 3.42, -HZ + 0.1, 6));
  }
  for (const sz of [-3.4, 0.2, 3.8]) {
    const orb = new THREE.Mesh(new THREE.SphereGeometry(0.11, 12, 12), sconceMat);
    orb.position.set(HX - 0.18, 3.6, sz);
    room.add(orb);
  }

  // --- Vendor stalls ---------------------------------------------------
  // A stall is a wood counter with a tiled front, two posts, a sloped
  // striped awning with a scalloped valance, a hanging name board, and
  // goods dressed by kind. Local +z faces the room; rotate the group
  // to serve from any wall.
  const fruitMats = [std(0xd94f30), std(0xe8862e), std(0xe8c832), std(0x7fae4e), std(0xb03a5e)];
  const jarMats = [std(0xd9a05e), std(0xb4653f), std(0x9ab08a), std(0xe8c832)];
  const breadMat = std(0xd9a05e, { roughness: 0.95 });
  const leafGeo = new THREE.IcosahedronGeometry(0.13, 0);

  function pile(g, cx, cz, mat, n = 7, r = 0.075, base = 1.13) {
    // A little heap of round produce on the counter.
    const spots = [[0, 0], [0.16, 0.05], [-0.15, 0.07], [0.05, -0.14], [-0.08, -0.13], [0.08, 0.02], [-0.02, -0.04]];
    for (let i = 0; i < n; i++) {
      const s = new THREE.Mesh(new THREE.SphereGeometry(r, 10, 8), mat);
      const [ox, oz] = spots[i % spots.length];
      s.position.set(cx + ox, base + (i >= 5 ? r * 1.4 : r * 0.7), cz + oz);
      s.castShadow = true;
      g.add(s);
    }
  }

  function dressCounter(g, kind) {
    if (kind === "produce") {
      pile(g, -1.1, 0.1, fruitMats[0]);
      pile(g, -0.35, 0.12, fruitMats[1]);
      pile(g, 0.45, 0.1, fruitMats[3]);
      // Leafy greens in a shallow crate.
      g.add(box(0.7, 0.14, 0.5, woodDarkMat, 1.15, 1.2, 0.1));
      for (let i = 0; i < 5; i++) {
        const leaf = new THREE.Mesh(leafGeo, i % 2 ? basilMat : basilLightMat);
        leaf.position.set(0.92 + (i % 3) * 0.2, 1.34, 0.02 + Math.floor(i / 3) * 0.18);
        leaf.castShadow = true;
        g.add(leaf);
      }
    } else if (kind === "bakery") {
      // Bread loaves on a board + rolls in a basket.
      for (let i = 0; i < 3; i++) {
        const loaf = new THREE.Mesh(new THREE.SphereGeometry(0.16, 10, 8), breadMat);
        loaf.scale.set(1.5, 0.65, 0.8);
        loaf.position.set(-1.05 + i * 0.42, 1.24, 0.08);
        loaf.castShadow = true;
        g.add(loaf);
      }
      g.add(cyl(0.26, 0.2, 0.14, woodDarkMat, 0.55, 1.22, 0.1, 12));
      for (let i = 0; i < 4; i++) {
        const roll = new THREE.Mesh(new THREE.SphereGeometry(0.075, 8, 8), breadMat);
        roll.position.set(0.45 + (i % 2) * 0.18, 1.32, 0.02 + Math.floor(i / 2) * 0.16);
        g.add(roll);
      }
      pile(g, 1.15, 0.1, std(0xe8b7c2), 5, 0.07); // frosted buns
    } else if (kind === "grill") {
      // Two steel pots, a skillet, and a row of sauce jars.
      g.add(cyl(0.2, 0.2, 0.22, steelMat, -0.95, 1.27, 0.05, 14));
      g.add(cyl(0.21, 0.21, 0.04, steelMat, -0.95, 1.4, 0.05, 14));
      g.add(cyl(0.16, 0.16, 0.16, steelMat, -0.4, 1.24, 0.12, 14));
      const skillet = cyl(0.19, 0.16, 0.06, std(0x3a3330, { roughness: 0.5, metalness: 0.4 }), 0.35, 1.19, 0.1, 14);
      g.add(skillet);
      g.add(box(0.3, 0.04, 0.07, std(0x3a3330), 0.62, 1.19, 0.1, false));
      for (let j = 0; j < 3; j++) {
        g.add(cyl(0.07, 0.07, 0.18, jarMats[j % 4], 0.95 + j * 0.22, 1.25, -0.05, 8));
      }
    } else if (kind === "sweets") {
      // Candy jars with lids + a cake dome.
      for (let j = 0; j < 4; j++) {
        g.add(cyl(0.1, 0.1, 0.26, jarMats[j % 4], -1.15 + j * 0.34, 1.29, 0.02, 10));
        g.add(cyl(0.11, 0.11, 0.04, brassMat, -1.15 + j * 0.34, 1.44, 0.02, 10));
      }
      g.add(cyl(0.17, 0.13, 0.06, brassMat, 0.75, 1.18, 0.1, 14));
      const dome = new THREE.Mesh(
        new THREE.SphereGeometry(0.18, 14, 8, 0, Math.PI * 2, 0, Math.PI / 2), glassMat
      );
      dome.position.set(0.75, 1.21, 0.1);
      g.add(dome);
      g.add(cyl(0.13, 0.13, 0.09, std(0xe8b7c2), 0.75, 1.24, 0.1, 12));
      pile(g, 1.25, 0.1, fruitMats[4], 5, 0.06);
    } else {
      // Pantry / soup stall: stacked bowls, jars, a big soup pot.
      g.add(cyl(0.24, 0.24, 0.3, terraDarkMat, -1.0, 1.31, 0.02, 14));
      g.add(cyl(0.25, 0.25, 0.04, woodDarkMat, -1.0, 1.48, 0.02, 14));
      for (let b = 0; b < 3; b++) {
        g.add(cyl(0.13 - b * 0.012, 0.09, 0.07, creamMat, -0.3, 1.2 + b * 0.065, 0.08, 12));
      }
      for (let j = 0; j < 4; j++) {
        g.add(cyl(0.08, 0.08, 0.22, jarMats[(j + 1) % 4], 0.35 + j * 0.26, 1.27, -0.02, 8));
      }
      g.add(box(0.5, 0.3, 0.36, woodDarkMat, 1.25, 1.31, 0.02)); // crate of root veg
      pile(g, 1.25, 0.02, fruitMats[1], 6, 0.07, 1.5);
    }
  }

  function stall(x, z, rotY, title, accentCss, kind) {
    const g = new THREE.Group();
    const W = 3.4; // stall width along its wall
    // Counter: wood body, cream-tile front panel, stone top.
    g.add(box(W, 1.02, 0.95, woodMat, 0, 0.51, 0));
    g.add(box(W - 0.3, 0.72, 0.05, std(0xefe3c8, { roughness: 0.5 }), 0, 0.5, 0.49, false));
    g.add(box(W + 0.24, 0.09, 1.15, std(0xf7f2e8, { roughness: 0.32 }), 0, 1.07, 0));
    g.add(box(W + 0.24, 0.09, 1.15, terraDarkMat, 0, 0.05, 0, false));
    dressCounter(g, kind);
    // Posts + sloped striped awning with a scalloped valance.
    for (const side of [-1, 1]) {
      g.add(cyl(0.045, 0.045, 2.5, woodDarkMat, side * (W / 2 - 0.08), 1.25, 0.42, 8));
      g.add(cyl(0.045, 0.045, 2.15, woodDarkMat, side * (W / 2 - 0.08), 1.07, -0.42, 8));
    }
    const awnMat = std(0xffffff, { map: awningTex(accentCss), roughness: 0.9, side: THREE.DoubleSide });
    const awn = box(W + 0.5, 0.05, 1.5, awnMat, 0, 2.62, 0.08);
    awn.rotation.x = -0.32;
    g.add(awn);
    const valance = box(W + 0.5, 0.22, 0.04, awnMat, 0, 2.38, 0.78, false);
    g.add(valance);
    for (let s = 0; s < 9; s++) {
      const sc = new THREE.Mesh(new THREE.SphereGeometry(0.09, 8, 6, 0, Math.PI * 2, Math.PI / 2, Math.PI / 2), awnMat);
      sc.position.set(-W / 2 - 0.16 + s * (W + 0.32) / 8, 2.27, 0.78);
      g.add(sc);
    }
    // Hanging name board under the awning.
    const signTex = makeCanvas(512, 128, (c, w, h) => {
      c.fillStyle = "#6e4526";
      c.fillRect(0, 0, w, h);
      c.strokeStyle = "#f7efdc";
      c.lineWidth = 4;
      c.strokeRect(8, 8, w - 16, h - 16);
      c.fillStyle = "#f7efdc";
      c.font = "700 52px Georgia, serif";
      c.textAlign = "center";
      c.textBaseline = "middle";
      c.fillText(title, w / 2, h / 2 + 2);
    });
    const sign = new THREE.Mesh(
      new THREE.PlaneGeometry(1.7, 0.44),
      new THREE.MeshStandardMaterial({ map: signTex, roughness: 0.7 })
    );
    sign.position.set(0, 2.02, 0.5);
    g.add(sign);
    g.add(box(1.78, 0.5, 0.04, woodDarkMat, 0, 2.02, 0.47, false));
    for (const side of [-1, 1]) {
      g.add(cyl(0.015, 0.015, 0.3, brassMat, side * 0.7, 2.4, 0.5, 6));
    }
    // Two stools out front for tasters.
    for (const sx of [-0.9, 0.9]) {
      g.add(cyl(0.21, 0.21, 0.07, terraMat, sx, 0.62, 1.05, 12));
      g.add(cyl(0.05, 0.07, 0.58, woodDarkMat, sx, 0.31, 1.05, 8));
    }
    g.position.set(x, 0, z);
    g.rotation.y = rotY;
    room.add(g);
    return g;
  }

  // Back wall stalls (facing front) + one on each side wall.
  stall(-6.3, -5.35, 0, "PRODUCE", "#4e7a3e", "produce");
  stall(0, -5.35, 0, "THE GRILL", "#c2704e", "grill");
  stall(6.3, -5.35, 0, "BAKERY", "#b03a5e", "bakery");
  stall(-9.35, 0.4, Math.PI / 2, "SOUPS", "#c2704e", "soup");
  stall(9.35, -3.4, -Math.PI / 2, "SWEETS", "#4e7a3e", "sweets");

  // Menu boards on the back wall above the stalls, between sconces.
  const menus = [
    [-3.15, "TODAY - MARKET", [["Tomato soup", "6"], ["Grilled corn", "5"], ["Herb flatbread", "7"], ["Peach tart", "6"], ["Basil lemonade", "4"]]],
    [3.15, "TODAY - KITCHEN", [["Market salad", "8"], ["Soup - bread", "7"], ["Skillet eggs", "9"], ["Berry cake", "6"], ["Iced tea", "3"]]],
  ];
  for (const [mx, title, items] of menus) {
    const board = new THREE.Mesh(
      new THREE.PlaneGeometry(1.7, 2.1),
      std(0xffffff, { map: boardTex(title, items), roughness: 0.85 })
    );
    board.position.set(mx, 2.6, -HZ + 0.06);
    room.add(board);
    room.add(box(1.84, 2.24, 0.05, woodDarkMat, mx, 2.6, -HZ + 0.03, false));
  }

  // --- Produce crates --------------------------------------------------
  // Stacked slatted crates of fruit and greens near the produce stall
  // and by the front corners - the hall's overflow market stock.
  function crate(x, z, rotY, fillMat, leafy = false) {
    const g = new THREE.Group();
    const slat = woodMat;
    g.add(box(0.95, 0.07, 0.7, slat, 0, 0.035, 0));
    g.add(box(0.95, 0.07, 0.7, slat, 0, 0.36, 0));
    for (const side of [-1, 1]) {
      g.add(box(0.95, 0.3, 0.06, slat, 0, 0.2, side * 0.32));
      g.add(box(0.06, 0.3, 0.7, slat, side * 0.45, 0.2, 0));
    }
    if (leafy) {
      for (let i = 0; i < 6; i++) {
        const leaf = new THREE.Mesh(leafGeo, i % 2 ? basilMat : basilLightMat);
        leaf.position.set(-0.3 + (i % 3) * 0.3, 0.46, -0.15 + Math.floor(i / 3) * 0.3);
        leaf.scale.setScalar(1.25);
        leaf.castShadow = true;
        g.add(leaf);
      }
    } else if (fillMat) {
      pile(g, 0, 0, fillMat, 7, 0.085, 0.32);
    }
    g.position.set(x, 0, z);
    g.rotation.y = rotY;
    room.add(g);
    return g;
  }
  crate(-8.3, -3.9, 0.15, fruitMats[0]);
  crate(-8.3, -3.9, -0.1, fruitMats[1]).position.y = 0.42;
  crate(-7.3, -3.85, 0.4, null, true);
  crate(8.35, 3.9, -0.2, fruitMats[2]);
  crate(8.35, 3.9, 0.12, fruitMats[4]).position.y = 0.42;
  crate(-8.6, 4.6, 0.3, null, true);
  crate(7.4, 4.7, -0.35, fruitMats[3]);

  // --- Bakery case -----------------------------------------------------
  // A free-standing glass case on a terracotta base near the sweets
  // stall: two shelves of pastries under glass, brass trim.
  {
    const g = new THREE.Group();
    g.add(box(2.6, 0.95, 0.95, terraDarkMat, 0, 0.48, 0));
    g.add(box(2.7, 0.08, 1.0, creamMat, 0, 0.99, 0));
    const glass = new THREE.Mesh(new THREE.BoxGeometry(2.5, 0.62, 0.85), glassMat);
    glass.position.set(0, 1.34, 0);
    g.add(glass);
    g.add(box(2.56, 0.05, 0.9, brassMat, 0, 1.67, 0, false));
    g.add(box(2.4, 0.04, 0.75, creamMat, 0, 1.2, 0, false));
    const pastryMats = [breadMat, std(0xe8b7c2), std(0xb4653f), std(0xe8c832)];
    for (let i = 0; i < 10; i++) {
      const shelf = i < 5 ? 0 : 1;
      const p = new THREE.Mesh(new THREE.SphereGeometry(0.09, 8, 6), pastryMats[i % 4]);
      p.scale.y = 0.55;
      p.position.set(-0.95 + (i % 5) * 0.47, shelf ? 1.44 : 1.1, (i % 2 ? 0.16 : -0.14));
      g.add(p);
    }
    // Croissant-ish crescents on the top shelf: squashed torus arcs.
    for (let i = 0; i < 3; i++) {
      const cr = new THREE.Mesh(new THREE.TorusGeometry(0.09, 0.045, 8, 12, Math.PI * 1.2), breadMat);
      cr.rotation.x = Math.PI / 2;
      cr.rotation.z = i * 0.8;
      cr.position.set(-0.6 + i * 0.55, 1.47, -0.18);
      cr.castShadow = true;
      g.add(cr);
    }
    g.position.set(9.25, 0, 1.6);
    g.rotation.y = -Math.PI / 2;
    room.add(g);
  }

  // --- Communal long table ---------------------------------------------
  // The hall's heart: one long shared table down the middle, benches
  // both sides, place settings, and shared platters in the center.
  const plateMat = std(0xfbf7ee, { roughness: 0.28 });
  const plateGeo = new THREE.CylinderGeometry(0.16, 0.13, 0.035, 14);
  const cupGeo = new THREE.CylinderGeometry(0.05, 0.04, 0.09, 8);
  const matGeo = new THREE.CylinderGeometry(0.23, 0.23, 0.014, 14);
  const placematMats = [terraMat, basilMat];
  {
    const g = new THREE.Group();
    const top = box(7.6, 0.1, 1.5, woodMat, 0, 0.76, 0);
    g.add(top);
    g.add(box(7.0, 0.12, 1.1, woodDarkMat, 0, 0.66, 0, false));
    for (const [lx, lz] of [[-3.5, -0.55], [3.5, -0.55], [-3.5, 0.55], [3.5, 0.55], [0, -0.55], [0, 0.55]]) {
      g.add(box(0.14, 0.71, 0.14, woodDarkMat, lx, 0.36, lz));
    }
    // Benches both sides.
    for (const side of [-1, 1]) {
      g.add(box(7.2, 0.09, 0.42, woodMat, 0, 0.46, side * 1.15));
      for (const lx of [-3.2, 0, 3.2]) {
        g.add(box(0.12, 0.42, 0.34, woodDarkMat, lx, 0.21, side * 1.15));
      }
    }
    // Place settings: six per side.
    for (let i = 0; i < 6; i++) {
      const px = -3.15 + i * 1.26;
      for (const side of [-1, 1]) {
        const pm = new THREE.Mesh(matGeo, placematMats[(i + (side > 0 ? 1 : 0)) % 2]);
        pm.position.set(px, 0.818, side * 0.42);
        g.add(pm);
        const plate = new THREE.Mesh(plateGeo, plateMat);
        plate.position.set(px, 0.835, side * 0.42);
        g.add(plate);
        const cup = new THREE.Mesh(cupGeo, plateMat);
        cup.position.set(px + 0.28, 0.86, side * 0.55);
        g.add(cup);
        const napkin = box(0.13, 0.016, 0.09, creamMat, px - 0.05, 0.86, side * 0.42, false);
        napkin.rotation.y = i * 0.7;
        g.add(napkin);
      }
    }
    // Shared platters down the center: bread board, fruit bowl, salad.
    g.add(box(1.1, 0.05, 0.4, woodDarkMat, -2.2, 0.84, 0, false));
    for (let i = 0; i < 3; i++) {
      const loaf = new THREE.Mesh(new THREE.SphereGeometry(0.15, 10, 8), breadMat);
      loaf.scale.set(1.5, 0.6, 0.8);
      loaf.position.set(-2.5 + i * 0.36, 0.9, 0);
      g.add(loaf);
    }
    g.add(cyl(0.34, 0.2, 0.16, terraMat, 0, 0.89, 0, 16));
    pile(g, 0, 0, fruitMats[1], 7, 0.08, 0.92);
    g.add(cyl(0.36, 0.28, 0.12, basilMat, 2.2, 0.87, 0, 16));
    for (let i = 0; i < 5; i++) {
      const leaf = new THREE.Mesh(leafGeo, i % 2 ? basilLightMat : basilMat);
      leaf.position.set(2.05 + (i % 3) * 0.16, 0.98, -0.08 + Math.floor(i / 3) * 0.16);
      g.add(leaf);
    }
    // Two small herb pots as centerpieces.
    for (const hx of [-1.1, 1.1]) {
      g.add(cyl(0.09, 0.07, 0.14, terraMat, hx, 0.88, 0, 10));
      for (let lf = 0; lf < 3; lf++) {
        const leaf = new THREE.Mesh(leafGeo, basilLightMat);
        leaf.position.set(hx + (lf - 1) * 0.07, 1.02, (lf - 1) * 0.05);
        leaf.scale.setScalar(0.8);
        g.add(leaf);
      }
    }
    g.position.set(0, 0, 0.6);
    room.add(g);
  }

  // --- Hanging pot-and-pan rack -----------------------------------------
  // Over the communal table: a wood-and-steel frame on four rods that
  // run up out of the dollhouse cut, with pots, pans, and a ladle
  // hanging at varied heights. Furniture, not a light fixture.
  {
    const g = new THREE.Group();
    const rackY = 3.0;
    for (const [rx, rz] of [[-2.6, -0.5], [2.6, -0.5], [-2.6, 0.5], [2.6, 0.5]]) {
      g.add(cyl(0.03, 0.03, WALL_H - rackY + 0.4, steelMat, rx, (WALL_H + rackY) / 2 + 0.2, rz, 8));
    }
    g.add(box(5.6, 0.09, 0.12, woodDarkMat, 0, rackY, -0.5));
    g.add(box(5.6, 0.09, 0.12, woodDarkMat, 0, rackY, 0.5));
    for (let i = 0; i < 6; i++) {
      g.add(box(0.1, 0.06, 1.1, woodDarkMat, -2.5 + i * 1.0, rackY, 0, false));
    }
    const hangers = [
      // [x, z, drop, kind]
      [-2.2, 0, 0.55, "pot"], [-1.3, 0.2, 0.4, "pan"], [-0.4, -0.15, 0.65, "pot"],
      [0.5, 0.15, 0.45, "pan"], [1.4, -0.1, 0.6, "pot"], [2.3, 0.1, 0.42, "pan"],
      [0.05, 0, 0.5, "ladle"],
    ];
    for (const [hx, hz, drop, kind] of hangers) {
      g.add(cyl(0.014, 0.014, drop, steelMat, hx, rackY - drop / 2, hz, 6));
      const topY = rackY - drop;
      if (kind === "pot") {
        g.add(cyl(0.17, 0.15, 0.22, steelMat, hx, topY - 0.13, hz, 14));
        g.add(cyl(0.18, 0.18, 0.035, steelMat, hx, topY - 0.01, hz, 14));
        g.add(box(0.44, 0.035, 0.035, steelMat, hx, topY - 0.06, hz, false));
      } else if (kind === "pan") {
        const pan = cyl(0.19, 0.16, 0.055, std(0x3a3330, { roughness: 0.45, metalness: 0.5 }), hx, topY - 0.1, hz, 16);
        pan.rotation.z = 0.5;
        g.add(pan);
        const handle = box(0.34, 0.035, 0.06, std(0x3a3330), hx + 0.2, topY - 0.02, hz, false);
        handle.rotation.z = 0.5;
        g.add(handle);
      } else {
        const ladle = new THREE.Mesh(new THREE.SphereGeometry(0.07, 10, 8, 0, Math.PI * 2, Math.PI / 2, Math.PI / 2), steelMat);
        ladle.position.set(hx, topY - 0.2, hz);
        g.add(ladle);
        g.add(cyl(0.014, 0.014, 0.2, steelMat, hx, topY - 0.1, hz, 6));
      }
    }
    // Copper pots gleam at the ends.
    for (const cx of [-2.9, 2.9]) {
      const copper = std(0xb0703a, { metalness: 0.75, roughness: 0.35 });
      g.add(cyl(0.014, 0.014, 0.5, steelMat, cx, rackY - 0.25, 0, 6));
      g.add(cyl(0.15, 0.13, 0.2, copper, cx, rackY - 0.6, 0, 14));
    }
    g.position.set(0, 0, 0.6);
    room.add(g);
  }

  // Hanging herb bundles + wall planters: basil and greens against
  // the walls, the hall's living garnish.
  function herbBundle(x, y, z, rotY = 0) {
    const g = new THREE.Group();
    g.add(cyl(0.012, 0.012, 0.3, woodDarkMat, 0, 0.15, 0, 6));
    for (let i = 0; i < 5; i++) {
      const leaf = new THREE.Mesh(leafGeo, i % 2 ? basilMat : basilLightMat);
      const a = (i / 5) * Math.PI * 2;
      leaf.position.set(Math.cos(a) * 0.09, -0.12 - (i % 2) * 0.07, Math.sin(a) * 0.09);
      leaf.scale.set(1, 1.5, 1);
      leaf.castShadow = true;
      g.add(leaf);
    }
    g.add(cyl(0.05, 0.05, 0.06, terraMat, 0, -0.02, 0, 8));
    g.position.set(x, y, z);
    g.rotation.y = rotY;
    room.add(g);
  }
  herbBundle(-4.7, 3.1, -HZ + 0.22);
  herbBundle(4.7, 3.1, -HZ + 0.22);
  herbBundle(-8.0, 3.1, -HZ + 0.22);
  herbBundle(8.0, 3.1, -HZ + 0.22);
  herbBundle(HX - 0.22, 3.1, -1.6, Math.PI / 2);
  herbBundle(HX - 0.22, 3.1, 5.2, Math.PI / 2);
  // Terracotta wall planters with trailing greens on the right wall.
  for (const pz of [-5.2, 5.6]) {
    room.add(cyl(0.2, 0.14, 0.26, terraMat, HX - 0.25, 2.2, pz, 10));
    for (let i = 0; i < 4; i++) {
      const leaf = new THREE.Mesh(leafGeo, i % 2 ? basilMat : basilLightMat);
      leaf.position.set(HX - 0.3 + (i % 2) * 0.12, 2.42 - Math.floor(i / 2) * 0.14, pz + (i - 1.5) * 0.09);
      leaf.castShadow = true;
      room.add(leaf);
    }
  }
  // Potted basil on the floor by the front curb.
  function pottedBasil(x, z, s = 1) {
    const g = new THREE.Group();
    g.add(cyl(0.26 * s, 0.19 * s, 0.42 * s, terraMat, 0, 0.21 * s, 0, 12));
    g.add(cyl(0.03 * s, 0.04 * s, 0.4 * s, woodDarkMat, 0, 0.6 * s, 0, 8));
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      const leaf = new THREE.Mesh(leafGeo, i % 2 ? basilMat : basilLightMat);
      leaf.position.set(Math.cos(a) * 0.2 * s, (0.85 + (i % 2) * 0.12) * s, Math.sin(a) * 0.2 * s);
      leaf.scale.setScalar(1.5 * s);
      leaf.castShadow = true;
      g.add(leaf);
    }
    g.position.set(x, 0, z);
    room.add(g);
  }
  pottedBasil(-9.1, 5.3, 1.1);
  pottedBasil(9.1, 5.4, 1.0);
  pottedBasil(-4.9, 5.6, 0.8);
  pottedBasil(4.9, 5.6, 0.85);

  // A couple of small round tasting tables near the front, for a
  // coffee while standing at the market - not a dining set.
  function tastingTable(x, z) {
    const g = new THREE.Group();
    const top = cyl(0.5, 0.5, 0.06, woodMat, 0, 1.02, 0, 18);
    g.add(top);
    g.add(cyl(0.05, 0.08, 1.0, woodDarkMat, 0, 0.5, 0, 10));
    g.add(cyl(0.3, 0.34, 0.05, woodDarkMat, 0, 0.03, 0, 14));
    const cup = new THREE.Mesh(cupGeo, plateMat);
    cup.position.set(0.15, 1.1, 0.1);
    g.add(cup);
    const plate = new THREE.Mesh(plateGeo, plateMat);
    plate.position.set(-0.14, 1.07, -0.08);
    g.add(plate);
    g.position.set(x, 0, z);
    room.add(g);
  }
  tastingTable(-6.8, 3.4);
  tastingTable(6.8, 4.9);

  // --- Avatars ---------------------------------------------------------
  // Little Muse avatars, identical to the cafe and lobby views:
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

  // --- Picking + camera --------------------------------------------------
  // Tap (not drag) resolves avatars first, then open floor - the same
  // tap-to-focus contract as the lobby view: an avatar tap reports
  // the agent, a floor tap focuses the camera there, drops a ring,
  // and reports the server coordinates through opts.onFloor.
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
    // Sky: recomputed at most once a second (cheap math).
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
    // The UI light/dark switcher restyles the page chrome only; the
    // scene takes its colors from the time of day, so this is a no-op
    // kept for the caller's API compatibility.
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
