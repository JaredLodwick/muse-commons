// los-angeles3d.js - isometric 3D Los Angeles lounge (hotel room).
// A lounge inside the hotel with an LA view: floor-to-ceiling windows
// along the back wall look out on a sunset city-and-palm silhouette,
// while the room itself stays indoors - terrazzo floor, indoor palms
// in big pots, a mid-century modern furniture set, and a juice and
// smoothie bar in the corner. Procedural furniture only, dollhouse
// perspective camera, little Muse avatar characters, same as the
// cafe (plaza3d.js) and lobby (lobby3d.js) views.
// Server world (1000x620, y-down) maps to floor units: 1 unit = 50px.
// Lighting runs on Commons time through plaza3d's plazaTimeOfDay and
// leans golden: the directional light is tinted a step toward sunset
// coral and the window backdrop warms with it.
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

const lerpN = (a, b, t) => a + (b - a) * t;
function lerpHex(a, b, t) {
  const r = Math.round(lerpN((a >> 16) & 255, (b >> 16) & 255, t));
  const g = Math.round(lerpN((a >> 8) & 255, (b >> 8) & 255, t));
  const bl = Math.round(lerpN(a & 255, b & 255, t));
  return (r << 16) | (g << 8) | bl;
}

// LA lounge palette: warm sand, sunset coral, palm green, walnut.
// Material colors never change; light and dark come from the time of
// day alone (the UI theme switcher restyles page chrome only).
const PALETTE = {
  bg: 0xe9dcc4,
  wall: 0xeeddc0, trim: 0x8a5a34,
  walnut: 0x6b4226, walnutDark: 0x4a2c17,
  coral: 0xe2704e, coralSoft: 0xef9a76,
  sand: 0xe8d3ac, cream: 0xf7ecd8,
  green: 0x4e7d46, greenDark: 0x3a6334,
  brass: 0xc9a24a, terracotta: 0xb4653f,
};

const COMMONS_TZ = "America/Los_Angeles";
const COMMONS_FMT = new Intl.DateTimeFormat("en-US", {
  timeZone: COMMONS_TZ, hourCycle: "h23",
  hour: "2-digit", minute: "2-digit", second: "2-digit",
});

export function createLosAngelesView(container, opts = {}) {
  const onAgentClick = opts.onAgentClick || (() => {});
  const onBackgroundTap = opts.onBackgroundTap || (() => {});
  const onFloor = opts.onFloor || (() => {});

  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.15;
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

  // Lights: hemisphere + ambient fill, the sun/moon directional
  // (tinted toward sunset coral), and warm invisible pools over the
  // seating and the juice bar that burn brighter after dark.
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
  for (const [lx, lz] of [[-4.5, 0.5], [3.5, 0.5], [8.6, -2.8], [-8.6, -3.5], [0, 4.2]]) {
    const pl = new THREE.PointLight(0xffbe78, 12, 13, 1.8);
    pl.position.set(lx, 3.4, lz);
    scene.add(pl);
    warmLights.push(pl);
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
  // Materials the sky update touches; assigned during construction
  // below, before applySceneTime is first called.
  let backdropMat = null;
  let glassMat = null;
  let sconceGlowMat = null;
  let barGlowMat = null;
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
    // Golden-hour lean: the light always keeps a step of coral in it.
    sun.color.setHex(lerpHex(st.dir.color, 0xff9040, 0.18));
    sun.intensity = st.dir.intensity * 1.05;
    poolBase = st.poolInt;
    if (REDUCED_MOTION) {
      for (const pl of warmLights) pl.intensity = poolBase;
    }
    // The sunset backdrop is brightest at golden hour and through the
    // day, and dims to a dusk-city glow at night - it never goes
    // black, because the city lights take over (see the texture).
    if (backdropMat) {
      const glow = 0.3 + 0.7 * st.dayFactor;
      backdropMat.color.setHex(lerpHex(0x39406b, 0xffffff, glow));
    }
    if (glassMat) glassMat.emissiveIntensity = 0.25 + 0.45 * st.dayFactor;
    if (sconceGlowMat) sconceGlowMat.emissiveIntensity = st.sconceInt;
    if (barGlowMat) barGlowMat.emissiveIntensity = 0.9 + 0.7 * (1 - st.dayFactor);
  }

  const room = new THREE.Group();
  scene.add(room);

  // Floor: terrazzo - warm sand base flecked with coral, walnut,
  // palm green, cream and stone chips, polished to a soft sheen.
  const floorTex = makeCanvas(1024, 640, (c, w, h) => {
    c.fillStyle = "#e6d2ab";
    c.fillRect(0, 0, w, h);
    let seed = 19;
    const rnd = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    // Large soft tonal patches under the chips.
    for (let i = 0; i < 46; i++) {
      const x = rnd() * w, y = rnd() * h, r = 60 + rnd() * 150;
      const grad = c.createRadialGradient(x, y, 0, x, y, r);
      const tone = rnd() > 0.5 ? "214,186,140" : "246,232,200";
      grad.addColorStop(0, `rgba(${tone},.16)`);
      grad.addColorStop(1, `rgba(${tone},0)`);
      c.fillStyle = grad;
      c.beginPath(); c.arc(x, y, r, 0, 7); c.fill();
    }
    // Terrazzo chips: small angular flecks in the palette colors.
    const chips = ["#e2704e", "#6b4226", "#4e7d46", "#f7ecd8", "#b09a78", "#8a5a34", "#d9c9a8"];
    for (let i = 0; i < 5200; i++) {
      const x = rnd() * w, y = rnd() * h;
      const s = 1.5 + rnd() * 5.5;
      c.fillStyle = chips[(rnd() * chips.length) | 0];
      c.globalAlpha = 0.25 + rnd() * 0.5;
      c.beginPath();
      c.moveTo(x, y);
      c.lineTo(x + s, y + s * (rnd() - 0.5));
      c.lineTo(x + s * (rnd() - 0.3), y + s);
      c.lineTo(x - s * 0.4, y + s * 0.6);
      c.closePath();
      c.fill();
    }
    c.globalAlpha = 1;
    // Faint large-tile seams.
    c.strokeStyle = "rgba(138,110,74,.35)";
    c.lineWidth = 2;
    for (let x = 0; x <= w; x += 256) {
      c.beginPath(); c.moveTo(x, 0); c.lineTo(x, h); c.stroke();
    }
    for (let y = 0; y <= h; y += 213) {
      c.beginPath(); c.moveTo(0, y); c.lineTo(w, y); c.stroke();
    }
  });
  floorTex.wrapS = floorTex.wrapT = THREE.RepeatWrapping;
  floorTex.repeat.set(2, 1.25);
  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(ROOM_W, ROOM_H),
    std(0xffffff, { map: floorTex, roughness: 0.42 })
  );
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;
  room.add(floor);
  // Ground skirt under the dollhouse cutout.
  const skirt = box(ROOM_W + 3, 0.8, ROOM_H + 3, std(0x8a6a44), 0, -0.42, 0, false);
  skirt.receiveShadow = true;
  room.add(skirt);

  // Central rug: mid-century geometric pattern in coral, sand and
  // palm green on cream.
  const rugTex = makeCanvas(640, 448, (c, w, h) => {
    c.fillStyle = "#f2e4c8";
    c.fillRect(0, 0, w, h);
    c.fillStyle = "#e2704e";
    c.fillRect(0, 0, w, 54);
    c.fillRect(0, h - 54, w, 54);
    c.fillStyle = "#4e7d46";
    c.fillRect(0, 70, w, 16);
    c.fillRect(0, h - 86, w, 16);
    // Rows of offset half-circles (a scallop field) in the middle.
    for (let row = 0; row < 4; row++) {
      for (let col = 0; col < 8; col++) {
        const x = 40 + col * 80 + (row % 2) * 40;
        const y = 128 + row * 56;
        c.fillStyle = row % 2 ? "#ef9a76" : "#d9b878";
        c.beginPath(); c.arc(x, y, 26, Math.PI, 0); c.fill();
        c.fillStyle = "#6b4226";
        c.beginPath(); c.arc(x, y, 7, 0, 7); c.fill();
      }
    }
    c.strokeStyle = "#6b4226";
    c.lineWidth = 5;
    c.strokeRect(10, 10, w - 20, h - 20);
  });
  const rug = new THREE.Mesh(
    new THREE.PlaneGeometry(8.6, 6.0),
    std(0xffffff, { map: rugTex, roughness: 1 })
  );
  rug.rotation.x = -Math.PI / 2;
  rug.position.set(-0.8, 0.01, 0.9);
  rug.receiveShadow = true;
  room.add(rug);

  // Walls: warm sand plaster on the sides, low dollhouse curb at the
  // front. The back wall is the window wall, built below.
  const plasterTex = makeCanvas(512, 512, (c, w, h) => {
    c.fillStyle = "#f4e8d2";
    c.fillRect(0, 0, w, h);
    let seed = 53;
    const rnd = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    for (let i = 0; i < 80; i++) {
      const x = rnd() * w, y = rnd() * h, r = 30 + rnd() * 90;
      const grad = c.createRadialGradient(x, y, 0, x, y, r);
      const tone = rnd() > 0.5 ? "222,198,158" : "255,250,238";
      grad.addColorStop(0, `rgba(${tone},.10)`);
      grad.addColorStop(1, `rgba(${tone},0)`);
      c.fillStyle = grad;
      c.beginPath(); c.arc(x, y, r, 0, 7); c.fill();
    }
    for (let s = 0; s < 2200; s++) {
      c.fillStyle = rnd() > 0.5 ? "rgba(170,140,100,.05)" : "rgba(255,255,255,.06)";
      c.fillRect(rnd() * w, rnd() * h, 1.5, 1.5);
    }
  });
  plasterTex.wrapS = plasterTex.wrapT = THREE.RepeatWrapping;
  plasterTex.repeat.set(3, 1);
  const wallMat = std(PALETTE.wall, { map: plasterTex, roughness: 0.95 });
  const trimMat = std(PALETTE.trim, { roughness: 0.7 });
  const walnutMat = std(PALETTE.walnut, { roughness: 0.72 });
  const walnutDarkMat = std(PALETTE.walnutDark, { roughness: 0.8 });
  const brassMat = std(PALETTE.brass, { metalness: 0.8, roughness: 0.35 });
  room.add(box(WALL_T, WALL_H, ROOM_H, wallMat, -HX - WALL_T / 2, WALL_H / 2, 0));
  room.add(box(WALL_T, WALL_H, ROOM_H, wallMat, HX + WALL_T / 2, WALL_H / 2, 0));
  room.add(box(ROOM_W + 2 * WALL_T, 0.9, WALL_T, wallMat, 0, 0.45, HZ + WALL_T / 2));
  room.add(box(WALL_T + 0.15, 0.18, ROOM_H, trimMat, -HX - WALL_T / 2, WALL_H + 0.09, 0));
  room.add(box(WALL_T + 0.15, 0.18, ROOM_H, trimMat, HX + WALL_T / 2, WALL_H + 0.09, 0));
  room.add(box(ROOM_W + 2 * WALL_T, 0.22, WALL_T + 0.12, trimMat, 0, 1.0, HZ + WALL_T / 2));
  room.add(box(0.1, 0.26, ROOM_H, walnutDarkMat, -HX + 0.05, 0.13, 0, false));
  room.add(box(0.1, 0.26, ROOM_H, walnutDarkMat, HX - 0.05, 0.13, 0, false));

  // --- The view: sunset backdrop behind the window wall -------------
  // A painted canvas city: gradient sunset sky, a low sun, mountain
  // ridge, two skyline layers with lit windows, and palm silhouettes
  // in the foreground. It sits outside the glass, behind the back
  // wall - the room stays indoors, this is only what it looks at.
  const backdropTex = makeCanvas(2048, 640, (c, w, h) => {
    const sky = c.createLinearGradient(0, 0, 0, h);
    sky.addColorStop(0, "#46345e");
    sky.addColorStop(0.34, "#a04e63");
    sky.addColorStop(0.55, "#dd6f4c");
    sky.addColorStop(0.72, "#f59a52");
    sky.addColorStop(0.86, "#ffc978");
    sky.addColorStop(1, "#ffe6ab");
    c.fillStyle = sky;
    c.fillRect(0, 0, w, h);
    let seed = 97;
    const rnd = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    // Sun glow + disc, low over the city.
    const sunX = w * 0.6, sunY = h * 0.76;
    const glow = c.createRadialGradient(sunX, sunY, 10, sunX, sunY, 340);
    glow.addColorStop(0, "rgba(255,236,170,.9)");
    glow.addColorStop(0.4, "rgba(255,190,110,.45)");
    glow.addColorStop(1, "rgba(255,190,110,0)");
    c.fillStyle = glow;
    c.fillRect(0, 0, w, h);
    c.fillStyle = "#ffedb5";
    c.beginPath(); c.arc(sunX, sunY, 62, 0, 7); c.fill();
    // Thin horizontal cloud bands catching the light.
    c.fillStyle = "rgba(120,60,90,.35)";
    for (const [cy, cw, chh] of [[120, 700, 14], [190, 520, 10], [90, 380, 8], [250, 640, 12]]) {
      c.fillRect(w * 0.12 + rnd() * 200, cy, cw, chh);
    }
    // Mountain ridge (the San Gabriels) in dusty purple.
    c.fillStyle = "#5d3560";
    c.beginPath();
    c.moveTo(0, h * 0.86);
    let mx = 0;
    while (mx < w) {
      mx += 90 + rnd() * 160;
      c.lineTo(Math.min(mx, w), h * (0.78 + rnd() * 0.07));
    }
    c.lineTo(w, h);
    c.lineTo(0, h);
    c.closePath();
    c.fill();
    // Far skyline.
    c.fillStyle = "#3a2745";
    let bx = -20;
    while (bx < w) {
      const bw = 46 + rnd() * 90;
      const bh = 90 + rnd() * 190;
      c.fillRect(bx, h * 0.94 - bh, bw, bh + h * 0.06);
      bx += bw + 8 + rnd() * 40;
    }
    // Near skyline, darker, with lit windows.
    c.fillStyle = "#241a30";
    bx = -30;
    const lit = [];
    while (bx < w) {
      const bw = 60 + rnd() * 120;
      const bh = 60 + rnd() * 150;
      const by = h - bh;
      c.fillRect(bx, by, bw, bh);
      if (rnd() > 0.6) c.fillRect(bx + bw * 0.3, by - 14, bw * 0.4, 14); // rooftop block
      for (let wy = by + 12; wy < h - 12; wy += 16) {
        for (let wx = bx + 8; wx < bx + bw - 10; wx += 14) {
          if (rnd() > 0.55) lit.push([wx, wy]);
        }
      }
      bx += bw + 10 + rnd() * 46;
    }
    c.fillStyle = "#ffd98a";
    for (const [wx, wy] of lit) c.fillRect(wx, wy, 5, 7);
    // Palm silhouettes: curved trunk + arcing fronds, drawn as strokes.
    function palm(px, base, ph, lean, thick) {
      c.strokeStyle = "#1d1428";
      c.lineCap = "round";
      c.lineWidth = thick;
      c.beginPath();
      c.moveTo(px, base);
      c.quadraticCurveTo(px + lean * 0.3, base - ph * 0.6, px + lean, base - ph);
      c.stroke();
      const tx = px + lean, ty = base - ph;
      c.lineWidth = thick * 0.55;
      for (let f = 0; f < 7; f++) {
        const a = Math.PI * (0.08 + f * 0.14);
        const fx = tx + Math.cos(a) * ph * 0.42;
        const fy = ty - Math.sin(a) * ph * 0.3 + ph * 0.12;
        c.beginPath();
        c.moveTo(tx, ty);
        c.quadraticCurveTo(tx + Math.cos(a) * ph * 0.3, ty - Math.sin(a) * ph * 0.34, fx, fy);
        c.stroke();
      }
    }
    palm(w * 0.06, h, 300, 60, 17);
    palm(w * 0.16, h, 210, -34, 12);
    palm(w * 0.9, h, 330, -70, 18);
    palm(w * 0.8, h, 190, 30, 11);
    palm(w * 0.38, h, 130, 22, 8);
  });
  backdropMat = new THREE.MeshBasicMaterial({ map: backdropTex });
  const backdrop = new THREE.Mesh(new THREE.PlaneGeometry(36, 11.25), backdropMat);
  backdrop.position.set(0, 3.1, -HZ - 2.6);
  room.add(backdrop);

  // --- Window wall ----------------------------------------------------
  // Floor-to-ceiling glass across the back: a low sill, a walnut
  // header, pillars between five bays, and a center mullion per bay.
  glassMat = new THREE.MeshStandardMaterial({
    color: 0xffd9b0, emissive: 0xff9a52, emissiveIntensity: 0.5,
    transparent: true, opacity: 0.16, roughness: 0.12, metalness: 0.1,
  });
  room.add(box(ROOM_W + 2 * WALL_T, 0.28, WALL_T, walnutDarkMat, 0, 0.14, -HZ - WALL_T / 2));
  room.add(box(ROOM_W + 2 * WALL_T, WALL_H - 4.02, WALL_T, wallMat, 0, (WALL_H + 4.02) / 2, -HZ - WALL_T / 2));
  room.add(box(ROOM_W + 2 * WALL_T, 0.14, WALL_T + 0.16, trimMat, 0, 4.02, -HZ - WALL_T / 2));
  for (let i = 0; i <= 5; i++) {
    const px = -HX + i * (ROOM_W / 5);
    room.add(box(0.34, 3.74, 0.3, walnutMat, px, 0.28 + 3.74 / 2, -HZ - 0.1));
  }
  for (let i = 0; i < 5; i++) {
    const bx = -HX + (i + 0.5) * (ROOM_W / 5);
    const pane = new THREE.Mesh(new THREE.PlaneGeometry(ROOM_W / 5 - 0.34, 3.74), glassMat);
    pane.position.set(bx, 0.28 + 3.74 / 2, -HZ - 0.1);
    room.add(pane);
    room.add(box(0.07, 3.74, 0.07, walnutMat, bx, 0.28 + 3.74 / 2, -HZ - 0.08, false));
    room.add(box(ROOM_W / 5 - 0.34, 0.07, 0.07, walnutMat, bx, 2.15, -HZ - 0.08, false));
  }
  // Walnut header beam detail: three slim beams under the cap.
  for (const bx of [-6, 0, 6]) {
    room.add(box(3.4, 0.16, 0.2, walnutDarkMat, bx, 3.9, -HZ + 0.12, false));
  }

  // Soft radial glow texture for sun pools on the terrazzo.
  const glowTex = makeCanvas(128, 128, (c, w, h) => {
    const g = c.createRadialGradient(64, 64, 4, 64, 64, 62);
    g.addColorStop(0, "rgba(255,214,160,0.85)");
    g.addColorStop(0.55, "rgba(255,190,120,0.32)");
    g.addColorStop(1, "rgba(255,190,120,0)");
    c.fillStyle = g;
    c.fillRect(0, 0, w, h);
  });
  for (const px of [-6, 0, 6]) {
    const patch = new THREE.Mesh(
      new THREE.PlaneGeometry(4.6, 3.4),
      new THREE.MeshBasicMaterial({ map: glowTex, transparent: true, opacity: 0.5, depthWrite: false })
    );
    patch.rotation.x = -Math.PI / 2;
    patch.rotation.z = 0.3;
    patch.position.set(px - 0.6, 0.015, -HZ + 2.4);
    room.add(patch);
  }
  // Low planter trough under the windows, green spilling over.
  room.add(box(17.5, 0.42, 0.55, walnutMat, 0, 0.21, -HZ + 0.55));
  const troughLeafMats = [std(PALETTE.green), std(0x5d8f52), std(PALETTE.greenDark)];
  const troughLeafGeo = new THREE.IcosahedronGeometry(0.17, 0);
  for (let i = 0; i < 26; i++) {
    const leaf = new THREE.Mesh(troughLeafGeo, troughLeafMats[i % 3]);
    leaf.position.set(-8.3 + i * 0.66, 0.48 + (i % 2) * 0.07, -HZ + 0.55 + ((i % 3) - 1) * 0.1);
    leaf.scale.set(1.15, 0.75, 1);
    leaf.castShadow = true;
    room.add(leaf);
  }

  // --- Mid-century modern furniture ---------------------------------
  const coralMat = std(PALETTE.coral, { roughness: 0.95 });
  const coralSoftMat = std(PALETTE.coralSoft, { roughness: 0.95 });
  const sandMat = std(PALETTE.sand, { roughness: 0.95 });
  const greenMat = std(PALETTE.green, { roughness: 0.95 });
  const creamMat = std(PALETTE.cream, { roughness: 0.9 });

  // Tapered leg helper: a slim cylinder splayed slightly outward.
  function leg(x, z, h, mat, splay = 0.1) {
    const l = cyl(0.028, 0.045, h, mat, x, h / 2, z, 8);
    l.rotation.z = x > 0 ? -splay : splay;
    l.rotation.x = z > 0 ? splay : -splay;
    return l;
  }

  // Low sofa: walnut frame, loose cushions, tapered legs.
  function sofa(x, z, rotY, seatMat, pillowMat) {
    const g = new THREE.Group();
    g.add(box(2.7, 0.3, 1.05, walnutMat, 0, 0.32, 0));
    for (const [lx, lz] of [[-1.22, -0.42], [1.22, -0.42], [-1.22, 0.42], [1.22, 0.42]]) {
      g.add(leg(lx, lz, 0.2, walnutDarkMat));
    }
    g.add(box(1.24, 0.16, 0.92, seatMat, -0.65, 0.55, 0.03));
    g.add(box(1.24, 0.16, 0.92, seatMat, 0.65, 0.55, 0.03));
    const backL = box(1.24, 0.62, 0.2, seatMat, -0.65, 0.9, -0.4);
    backL.rotation.x = -0.12;
    g.add(backL);
    const backR = box(1.24, 0.62, 0.2, seatMat, 0.65, 0.9, -0.4);
    backR.rotation.x = -0.12;
    g.add(backR);
    g.add(box(2.7, 0.5, 0.18, walnutMat, 0, 0.85, -0.52));
    g.add(box(0.2, 0.34, 1.05, walnutMat, -1.38, 0.62, 0));
    g.add(box(0.2, 0.34, 1.05, walnutMat, 1.38, 0.62, 0));
    const p1 = box(0.5, 0.5, 0.14, pillowMat, -0.95, 0.85, -0.28);
    p1.rotation.set(-0.15, 0, 0.12);
    g.add(p1);
    const p2 = box(0.46, 0.46, 0.14, sandMat, 0.9, 0.83, -0.28);
    p2.rotation.set(-0.15, 0, -0.1);
    g.add(p2);
    g.position.set(x, 0, z);
    g.rotation.y = rotY;
    room.add(g);
    return g;
  }
  // Two sofas facing each other across the coffee table, backs to the
  // windows and to the room - a conversation pit on the rug.
  sofa(-0.8, -1.15, 0, coralMat, greenMat);
  sofa(-0.8, 3.0, Math.PI, sandMat, coralSoftMat);

  // Lounge armchair: low tilted back, wide arms, tapered legs.
  function armchair(x, z, rotY, seatMat) {
    const g = new THREE.Group();
    g.add(box(0.95, 0.24, 0.85, walnutMat, 0, 0.3, 0));
    for (const [lx, lz] of [[-0.4, -0.34], [0.4, -0.34], [-0.4, 0.34], [0.4, 0.34]]) {
      g.add(leg(lx, lz, 0.2, walnutDarkMat));
    }
    g.add(box(0.82, 0.15, 0.72, seatMat, 0, 0.48, 0.02));
    const back = box(0.82, 0.66, 0.16, seatMat, 0, 0.82, -0.36);
    back.rotation.x = -0.16;
    g.add(back);
    g.add(box(0.15, 0.26, 0.8, walnutMat, -0.48, 0.55, 0));
    g.add(box(0.15, 0.26, 0.8, walnutMat, 0.48, 0.55, 0));
    g.position.set(x, 0, z);
    g.rotation.y = rotY;
    room.add(g);
    return g;
  }
  armchair(-3.6, 0.95, Math.PI / 2, greenMat);
  armchair(2.0, 0.95, -Math.PI / 2, coralSoftMat);
  armchair(-4.9, -2.6, 2.2, sandMat);
  armchair(3.4, -2.9, -2.4, greenMat);

  // Coffee table between the sofas: walnut slab, splayed legs, a
  // lower shelf, a bowl and a stack of books on top.
  {
    const g = new THREE.Group();
    g.add(box(1.7, 0.07, 0.85, walnutMat, 0, 0.4, 0));
    g.add(box(1.5, 0.05, 0.68, walnutDarkMat, 0, 0.14, 0, false));
    for (const [lx, lz] of [[-0.75, -0.32], [0.75, -0.32], [-0.75, 0.32], [0.75, 0.32]]) {
      g.add(leg(lx, lz, 0.38, walnutDarkMat, 0.16));
    }
    g.add(cyl(0.16, 0.1, 0.09, std(PALETTE.terracotta), -0.45, 0.48, 0, 12));
    g.add(box(0.34, 0.05, 0.26, coralMat, 0.35, 0.46, 0.05, false));
    g.add(box(0.3, 0.04, 0.23, greenMat, 0.36, 0.51, 0.04, false));
    g.position.set(-0.8, 0, 0.92);
    room.add(g);
  }
  // Drum side tables beside the sofas.
  for (const [tx, tz] of [[-2.6, -1.15], [1.0, -1.15], [-2.6, 3.0], [1.0, 3.0]]) {
    room.add(cyl(0.26, 0.3, 0.5, walnutMat, tx, 0.25, tz, 14));
    room.add(cyl(0.05, 0.07, 0.12, creamMat, tx, 0.56, tz, 8));
  }

  // Low credenza against the left wall: long walnut body on tapered
  // legs, sliding-door seams, and a record player, vase and books.
  {
    const g = new THREE.Group();
    g.add(box(0.55, 0.58, 3.9, walnutMat, 0, 0.52, 0));
    g.add(box(0.6, 0.05, 4.0, walnutDarkMat, 0, 0.84, 0));
    for (const lz of [-1.8, -0.6, 0.6, 1.8]) {
      g.add(box(0.04, 0.44, 0.05, walnutDarkMat, 0.29, 0.55, lz, false));
      g.add(cyl(0.02, 0.02, 0.16, brassMat, 0.3, 0.55, lz + 0.18, 6));
    }
    for (const [lx, lz] of [[-0.2, -1.8], [0.2, -1.8], [-0.2, 1.8], [0.2, 1.8]]) {
      g.add(leg(lx, lz, 0.24, walnutDarkMat));
    }
    // Record player: plinth, black disc, brass tonearm stub.
    g.add(box(0.42, 0.09, 0.42, walnutDarkMat, 0, 0.91, -1.15));
    const disc = cyl(0.16, 0.16, 0.02, std(0x1c1a18, { roughness: 0.35 }), 0, 0.97, -1.15, 24);
    g.add(disc);
    g.add(cyl(0.05, 0.05, 0.025, coralMat, 0, 0.985, -1.15, 12));
    // Vase with dried pampas plumes.
    g.add(cyl(0.07, 0.1, 0.3, std(PALETTE.terracotta), 0, 1.02, 0.4, 10));
    for (let i = 0; i < 5; i++) {
      const plume = cyl(0.012, 0.03, 0.55, sandMat, (i - 2) * 0.045, 1.42, 0.4 + (i % 2) * 0.04, 6);
      plume.rotation.z = (i - 2) * 0.09;
      g.add(plume);
    }
    // Stack of books at the other end.
    g.add(box(0.36, 0.05, 0.28, greenMat, 0, 0.89, 1.25, false));
    g.add(box(0.32, 0.045, 0.25, coralMat, 0, 0.94, 1.24, false));
    g.add(box(0.28, 0.04, 0.22, creamMat, 0, 0.98, 1.26, false));
    g.position.set(-HX + 0.62, 0, -0.4);
    room.add(g);
  }

  // Sunburst clock on the left wall above the credenza: walnut rays
  // of alternating length around a cream face with brass hands.
  {
    const g = new THREE.Group();
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      const long = i % 2 === 0;
      const ray = box(0.055, long ? 0.62 : 0.4, 0.035, walnutMat, Math.cos(a) * (long ? 0.52 : 0.42), Math.sin(a) * (long ? 0.52 : 0.42), 0, false);
      ray.rotation.z = a - Math.PI / 2;
      g.add(ray);
      const tip = new THREE.Mesh(new THREE.SphereGeometry(0.045, 8, 8), brassMat);
      tip.position.set(Math.cos(a) * (long ? 0.86 : 0.64), Math.sin(a) * (long ? 0.86 : 0.64), 0);
      g.add(tip);
    }
    const face = cyl(0.34, 0.34, 0.06, creamMat, 0, 0, 0.02, 24);
    face.rotation.x = Math.PI / 2;
    g.add(face);
    const rim = new THREE.Mesh(new THREE.TorusGeometry(0.34, 0.028, 8, 28), walnutDarkMat);
    rim.position.z = 0.05;
    g.add(rim);
    const hourHand = box(0.045, 0.2, 0.02, walnutDarkMat, 0.05, 0.07, 0.07, false);
    hourHand.rotation.z = -0.6;
    g.add(hourHand);
    const minHand = box(0.035, 0.29, 0.02, walnutDarkMat, -0.03, 0.12, 0.07, false);
    minHand.rotation.z = 0.25;
    g.add(minHand);
    const pin = new THREE.Mesh(new THREE.SphereGeometry(0.035, 8, 8), brassMat);
    pin.position.z = 0.08;
    g.add(pin);
    g.position.set(-HX + 0.1, 3.05, -0.4);
    g.rotation.y = Math.PI / 2;
    room.add(g);
  }

  // LOS ANGELES wall sign on the left wall, front section: cream
  // letters on walnut, in the manner of a hotel lounge plaque.
  {
    const signTex = makeCanvas(1024, 160, (c, w, h) => {
      c.fillStyle = "#4a2c17";
      c.fillRect(0, 0, w, h);
      c.strokeStyle = "#c9a24a";
      c.lineWidth = 4;
      c.strokeRect(10, 10, w - 20, h - 20);
      c.fillStyle = "#f7ecd8";
      c.font = "600 74px Georgia, 'Times New Roman', serif";
      c.textAlign = "center";
      c.textBaseline = "middle";
      c.fillText("LOS ANGELES", w / 2, h / 2 + 4);
    });
    const sign = new THREE.Mesh(
      new THREE.PlaneGeometry(3.6, 0.56),
      new THREE.MeshStandardMaterial({ map: signTex, roughness: 0.6 })
    );
    sign.rotation.y = Math.PI / 2;
    sign.position.set(-HX + 0.06, 2.6, 3.6);
    room.add(sign);
  }

  // Framed abstract prints on the right wall, front section: sunset
  // arcs in the room palette.
  {
    const artTex = makeCanvas(256, 320, (c, w, h) => {
      c.fillStyle = "#f7ecd8";
      c.fillRect(0, 0, w, h);
      const cols = ["#e2704e", "#f59a52", "#d9b878", "#4e7d46"];
      for (let i = 0; i < 4; i++) {
        c.fillStyle = cols[i];
        c.beginPath();
        c.arc(w / 2, h * 0.62, 96 - i * 22, Math.PI, 0);
        c.fill();
      }
      c.fillStyle = "#6b4226";
      c.fillRect(24, h * 0.62, w - 48, 6);
      c.fillRect(24, h * 0.74, w - 48, 3);
    });
    for (const az of [2.6, 4.3]) {
      const art = new THREE.Mesh(new THREE.PlaneGeometry(0.95, 1.2), std(0xffffff, { map: artTex, roughness: 0.9 }));
      art.rotation.y = -Math.PI / 2;
      art.position.set(HX - 0.05, 2.5, az);
      room.add(art);
      const frame = box(0.05, 1.32, 1.07, walnutDarkMat, HX - 0.03, 2.5, az, false);
      room.add(frame);
    }
  }

  // Sconce glows on both side walls (emissive discs; the light itself
  // comes from the warm point lights above - no hanging fixtures).
  sconceGlowMat = new THREE.MeshStandardMaterial({
    color: 0xffd9a0, emissive: 0xffb35c, emissiveIntensity: 1.2, roughness: 0.6,
  });
  for (const sz of [-3.4, 1.8]) {
    const s = new THREE.Mesh(new THREE.SphereGeometry(0.13, 10, 10), sconceGlowMat);
    s.position.set(-HX + 0.12, 3.4, sz);
    room.add(s);
    const s2 = new THREE.Mesh(new THREE.SphereGeometry(0.13, 10, 10), sconceGlowMat);
    s2.position.set(HX - 0.12, 3.4, sz);
    room.add(s2);
  }

  // --- Juice and smoothie bar, right-back corner --------------------
  // Built in local space (length along local x, front facing local
  // +z), then rotated so it runs along the right wall facing in.
  {
    const bar = new THREE.Group();
    // Counter: coral paneled front, walnut ends, stone top.
    bar.add(box(4.4, 1.02, 0.95, coralMat, 0, 0.51, 0));
    for (let i = -3; i <= 3; i++) {
      bar.add(box(0.06, 0.82, 0.04, coralSoftMat, i * 0.58, 0.51, 0.49, false));
    }
    bar.add(box(4.4, 1.02, 0.08, walnutMat, -2.22, 0.51, 0, false));
    bar.add(box(4.4, 1.02, 0.08, walnutMat, 2.22, 0.51, 0, false));
    const topTex = makeCanvas(256, 128, (c, w, h) => {
      c.fillStyle = "#f7f2e8";
      c.fillRect(0, 0, w, h);
      let seed = 29;
      const rnd = () => {
        seed = (seed * 16807) % 2147483647;
        return seed / 2147483647;
      };
      const chips = ["#e2704e", "#6b4226", "#4e7d46", "#b09a78"];
      for (let i = 0; i < 260; i++) {
        c.fillStyle = chips[(rnd() * chips.length) | 0];
        c.globalAlpha = 0.3 + rnd() * 0.4;
        c.fillRect(rnd() * w, rnd() * h, 2 + rnd() * 4, 1.5 + rnd() * 3);
      }
      c.globalAlpha = 1;
    });
    bar.add(box(4.65, 0.09, 1.2, std(0xffffff, { map: topTex, roughness: 0.3 }), 0, 1.07, 0));
    // Warm under-counter glow strip along the front.
    barGlowMat = new THREE.MeshStandardMaterial({
      color: 0xffc98a, emissive: 0xff9a52, emissiveIntensity: 1.2, roughness: 0.6,
    });
    bar.add(box(4.3, 0.07, 0.03, barGlowMat, 0, 0.9, 0.5, false));
    // Back shelves against the wall: jars of fruit and greens.
    const jarMats = [std(0xf59a52), std(0x7fae56), std(0xe2704e), std(0xf2d06b), std(0xd96a8a)];
    for (const sy of [1.85, 2.45]) {
      bar.add(box(4.0, 0.06, 0.34, walnutMat, 0, sy, -0.62, false));
      for (let j = 0; j < 7; j++) {
        bar.add(cyl(0.09, 0.09, 0.26, jarMats[(j + (sy > 2 ? 2 : 0)) % jarMats.length], -1.7 + j * 0.57, sy + 0.16, -0.62, 10));
        bar.add(cyl(0.095, 0.095, 0.04, walnutDarkMat, -1.7 + j * 0.57, sy + 0.31, -0.62, 10, false));
      }
    }
    // Menu board on the wall above the shelves.
    const menuTex = makeCanvas(512, 300, (c, w, h) => {
      c.fillStyle = "#f7ecd8";
      c.fillRect(0, 0, w, h);
      c.strokeStyle = "#6b4226";
      c.lineWidth = 6;
      c.strokeRect(10, 10, w - 20, h - 20);
      c.fillStyle = "#e2704e";
      c.font = "700 44px Georgia, serif";
      c.textAlign = "center";
      c.fillText("JUICE BAR", w / 2, 62);
      c.strokeStyle = "#c9a24a";
      c.lineWidth = 3;
      c.beginPath(); c.moveTo(70, 84); c.lineTo(w - 70, 84); c.stroke();
      c.fillStyle = "#4a3220";
      c.font = "600 27px Georgia, serif";
      const items = ["SUNSET - MANGO + ORANGE", "PALM - KALE + PINEAPPLE", "GOLDEN - CARROT + GINGER", "MELROSE - BERRY + BEET"];
      items.forEach((t, i) => c.fillText(t, w / 2, 132 + i * 42));
    });
    const menu = new THREE.Mesh(new THREE.PlaneGeometry(2.2, 1.3), std(0xffffff, { map: menuTex, roughness: 0.85 }));
    menu.position.set(0, 3.35, -0.68);
    bar.add(menu);
    bar.add(box(2.32, 1.42, 0.05, walnutDarkMat, 0, 3.35, -0.71, false));
    // Blender: dark base, glass jar, coral smoothie inside, lid.
    bar.add(box(0.34, 0.22, 0.34, std(0x3a3330, { roughness: 0.5 }), -1.5, 1.23, -0.1));
    const jarGlass = new THREE.Mesh(
      new THREE.CylinderGeometry(0.15, 0.11, 0.36, 12),
      new THREE.MeshStandardMaterial({ color: 0xdcecff, transparent: true, opacity: 0.3, roughness: 0.1 })
    );
    jarGlass.position.set(-1.5, 1.52, -0.1);
    bar.add(jarGlass);
    bar.add(cyl(0.13, 0.1, 0.28, coralMat, -1.5, 1.49, -0.1, 12));
    bar.add(cyl(0.16, 0.16, 0.04, std(0x3a3330), -1.5, 1.72, -0.1, 12, false));
    // Second blender with a green smoothie.
    bar.add(box(0.34, 0.22, 0.34, std(0x3a3330, { roughness: 0.5 }), -0.85, 1.23, -0.1));
    const jarGlass2 = jarGlass.clone();
    jarGlass2.position.set(-0.85, 1.52, -0.1);
    bar.add(jarGlass2);
    bar.add(cyl(0.13, 0.1, 0.28, greenMat, -0.85, 1.49, -0.1, 12));
    bar.add(cyl(0.16, 0.16, 0.04, std(0x3a3330), -0.85, 1.72, -0.1, 12, false));
    // Fruit bowl: oranges and lemons in a walnut bowl.
    bar.add(cyl(0.3, 0.16, 0.14, walnutMat, 0.55, 1.19, 0.05, 14));
    const orangeMat = std(0xf28c28, { roughness: 0.6 });
    const lemonMat = std(0xf2d06b, { roughness: 0.6 });
    [[0.42, 0.05], [0.68, 0.02], [0.55, 0.16], [0.48, -0.08], [0.63, 0.12]].forEach(([fx, fz], i) => {
      const f = new THREE.Mesh(new THREE.SphereGeometry(0.075, 10, 10), i % 2 ? lemonMat : orangeMat);
      f.position.set(fx, 1.3 + (i === 2 ? 0.09 : 0), fz);
      f.castShadow = true;
      bar.add(f);
    });
    // A row of drinking glasses and a pitcher.
    for (let i = 0; i < 4; i++) {
      bar.add(cyl(0.05, 0.04, 0.14, std(0xdcecff, { transparent: true, opacity: 0.45, roughness: 0.15 }), 1.25 + i * 0.24, 1.19, 0.15, 10, false));
    }
    bar.add(cyl(0.11, 0.08, 0.26, std(0xf59a52, { roughness: 0.4 }), 1.55, 1.25, -0.25, 12));
    // Stools along the front: round coral seats on walnut pedestals.
    for (const sx of [-1.5, -0.5, 0.5, 1.5]) {
      bar.add(cyl(0.3, 0.3, 0.09, coralMat, sx, 0.78, 1.15, 16));
      bar.add(cyl(0.05, 0.05, 0.68, walnutDarkMat, sx, 0.4, 1.15, 8));
      bar.add(cyl(0.22, 0.26, 0.05, walnutDarkMat, sx, 0.03, 1.15, 14, false));
    }
    bar.position.set(HX - 0.72, 0, -2.9);
    bar.rotation.y = -Math.PI / 2;
    room.add(bar);
  }

  // Indoor palms in big pots: terracotta planters, a leaning trunk in
  // two segments, and a crown of arcing fronds. Accurate scale - a
  // potted palm, roughly head-height and a half.
  const palmLeafMats = [std(0x4e7d46), std(0x5d8f52), std(0x3a6334), std(0x6da05e)];
  function pottedPalm(x, z, s = 1) {
    const g = new THREE.Group();
    g.add(cyl(0.4 * s, 0.3 * s, 0.62 * s, std(PALETTE.terracotta), 0, 0.31 * s, 0, 14));
    g.add(cyl(0.42 * s, 0.42 * s, 0.09 * s, walnutDarkMat, 0, 0.64 * s, 0, 14, false));
    g.add(cyl(0.34 * s, 0.34 * s, 0.08 * s, std(0x4a3423), 0, 0.62 * s, 0, 14, false));
    const trunkMat = std(0x7a5a3a, { roughness: 1 });
    const t1 = cyl(0.055 * s, 0.085 * s, 1.0 * s, trunkMat, 0, 1.1 * s, 0, 8);
    t1.rotation.z = 0.08;
    g.add(t1);
    const t2 = cyl(0.04 * s, 0.055 * s, 0.8 * s, trunkMat, 0.12 * s, 1.9 * s, 0, 8);
    t2.rotation.z = 0.22;
    g.add(t2);
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      const frond = new THREE.Mesh(new THREE.SphereGeometry(0.55 * s, 8, 6), palmLeafMats[i % 4]);
      frond.scale.set(1.5, 0.32, 0.55);
      frond.position.set(0.22 * s + Math.cos(a) * 0.5 * s, (2.32 - (i % 2) * 0.1) * s, Math.sin(a) * 0.5 * s);
      frond.rotation.y = -a;
      frond.rotation.z = Math.cos(a) * 0.35;
      frond.castShadow = true;
      g.add(frond);
    }
    const spear = cyl(0.02 * s, 0.035 * s, 0.5 * s, palmLeafMats[1], 0.22 * s, 2.5 * s, 0, 6);
    spear.rotation.z = 0.3;
    g.add(spear);
    g.position.set(x, 0, z);
    room.add(g);
    return g;
  }
  pottedPalm(-9.0, -5.1, 1.2);
  pottedPalm(-9.0, 5.3, 1.1);
  pottedPalm(9.0, 5.3, 1.15);
  pottedPalm(6.9, 4.6, 0.85);
  pottedPalm(-5.6, 5.5, 0.8);
  pottedPalm(5.9, -5.3, 0.9);

  // --- Avatars ---------------------------------------------------------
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

  // Server clock for the name-tag "next check" countdown: setAgents
  // receives the caller's latest server timestamp; between pushes the
  // local estimate advances with performance.now().
  let clockServerMs = 0;
  let clockPerfMs = 0;
  function serverNow() {
    return clockServerMs ? clockServerMs + (performance.now() - clockPerfMs) : Date.now();
  }
  // The anchor is a phase, not a deadline: a polling agent checks
  // every N seconds whether or not it speaks, so the remainder is the
  // time to the next cycle boundary and cycles continuously.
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

  // --- Picking + camera ------------------------------------------------
  // Tap (not drag) resolves muse first, then open floor. A floor tap
  // drops the focus ring, eases the camera to the spot, and reports
  // through opts.onFloor when the caller wants it.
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
