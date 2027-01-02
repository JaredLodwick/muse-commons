// garden-terrace3d.js - isometric 3D Garden Terrace view (room
// "garden-terrace"). "The Stream Garden": an outdoor podium deck
// above the hotel entrance. A stream springs from a rock grotto in
// the north-west, wanders diagonally under two arched wooden
// bridges, and ends in a lily-pad koi pond beside the skyline rail
// on the east edge. Bamboo grove along the north wall, a
// cushion-floored tea house in the north-east, three curved sofa
// clusters on a lawn clearing, pond-deck stools facing the water,
// and a quiet reading pergola in the south-west. Fixed dollhouse
// camera, procedural furniture, little Muse avatar characters -
// the same construction as plaza3d.js (the Cafe) and tokyo3d.js
// (the Tokyo lounge), which this module mirrors on purpose.
// Server world (1000x620, y-down) maps to floor units at this
// room's own scale: 1 unit = 25px (PX below, with gardenToWorld
// inside createGardenTerraceView) - the same 4x-floor treatment as
// the Cafe and Tokyo, so the shared serverToWorld mapping stays in
// force for the other rooms. Furniture footprints are mirrored in
// GARDEN_TERRACE_RECTS / GARDEN_TERRACE_CIRCLES in server/lobby.js
// (world size x 25) - keep them in sync.
import * as THREE from "./three.module.min.js";
import { plazaTimeOfDay } from "./plaza3d.js";
import { attachGestures, GESTURE_YAW_MAX, wrapAngleDelta } from "./plaza3d.js";
import { buildMuseAvatar, animateMuseRig, applyMuseColor, MUSE_PILL_Y, MUSE_ANCHOR_Y } from "./plaza3d.js";

const PX = 1 / 25; // server px -> world units (Garden Terrace's own scale)
const ROOM_W = 1000 * PX; // 40
const ROOM_H = 620 * PX; // 24.8
const HX = ROOM_W / 2; // 20
const HZ = ROOM_H / 2; // 12.4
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

// Garden Terrace palette: warm pale stone, lawn green, stream and
// pond blues, dark stained wood, terracotta, and brass. Material
// colors never change: light and dark come from the time of day
// (plazaTimeOfDay), and the paper lanterns and string bulbs burn
// harder after dark.
const PALETTE = {
  bg: 0xdfe9ee,
  floor: 0xcfc4ab, stone: 0xb9ac93, stoneDark: 0x8a7f68,
  lawn: 0x7fae62, lawnDeep: 0x5d9153,
  water: 0x7fb6c9, waterDeep: 0x3d6e84,
  wood: 0x8a6f4d, woodDark: 0x5d4630,
  terra: 0xc96f4a, hedge: 0x4e7d4a,
};

const COMMONS_TZ = "America/Los_Angeles";
const COMMONS_FMT = new Intl.DateTimeFormat("en-US", {
  timeZone: COMMONS_TZ, hourCycle: "h23",
  hour: "2-digit", minute: "2-digit", second: "2-digit",
});

export function createGardenTerraceView(container, opts = {}) {
  const onAgentClick = opts.onAgentClick || (() => {});
  const onBackgroundTap = opts.onBackgroundTap || (() => {});
  const onFloor = opts.onFloor || (() => {});
  const walkTap = opts.walkTap || (() => false);
  // Seat system: the app answers a free seat's tap (true = it sent
  // the sit action for the viewer's muse).
  const onSeatTap = opts.onSeatTap || (() => false);
  const selfName = opts.selfName || (() => null);
  // Server (x, y-down) -> Garden world (x, z) at this room's own
  // render scale (PX): the room is 4x the floor area of the shared
  // 50px/unit mapping, which stays in force for every other room view.
  function gardenToWorld(x, y) {
    return { x: (x - 500) * PX, z: (y - 310) * PX };
  }
  // opts.theme is accepted for compatibility but deliberately unused:
  // the scene's colors come from the time of day alone, like the
  // Cafe, Tokyo and the Lobby.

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

  // Perspective dollhouse camera, same as the Cafe, Tokyo and Lobby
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
    // Fit the enlarged room: ~43.5 wide including walls, ~27 of
    // screen height (the deeper floor's projected span plus the back
    // wall's height) - the Cafe's framing numbers.
    return Math.max(43.5 / 2 / tanH, 27 / 2 / tanV) * 1.03;
  }

  // Lights: hemisphere + ambient fill, the sun/moon directional from
  // plazaTimeOfDay, warm point pools under the tea house, the
  // pergola, the pond deck and the grotto, and one soft glow over
  // the pond that only really reads at night.
  const hemi = new THREE.HemisphereLight(0xeaf4ff, 0x8aa06a, 0.85);
  scene.add(hemi);
  const amb = new THREE.AmbientLight(0xfff2e0, 0.35);
  scene.add(amb);
  const sun = new THREE.DirectionalLight(0xffe7c4, 1.6);
  sun.position.set(-12, 16, 9);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.camera.left = -25;
  sun.shadow.camera.right = 25;
  sun.shadow.camera.top = 19;
  sun.shadow.camera.bottom = -19;
  sun.shadow.camera.near = 2;
  sun.shadow.camera.far = 70;
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.03;
  scene.add(sun);
  scene.add(sun.target);
  const glowLights = [];
  for (const [lx, lz] of [[13.3, -8.4], [-16.3, 8.1], [10.6, 8.6], [-16.2, -9.2],
    [-7.5, 5.2], [4.5, 0.5]]) { // pass four: fills over the lawn clusters and the stream lanterns
    const pl = new THREE.PointLight(0xffc98a, 12, 14, 1.8);
    pl.position.set(lx, 2.7, lz);
    scene.add(pl);
    glowLights.push(pl);
  }
  const pondGlow = new THREE.PointLight(0x9fd4e8, 0, 11, 1.8);
  pondGlow.position.set(9.8, 1.5, 2.6);
  scene.add(pondGlow);

  // Gentle bloom, same vendored passes as the Cafe and Lobby views;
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
  // Sky and glow follow Commons time (Pacific) through the pure
  // plazaTimeOfDay() function. Day: the terrace is bright and open,
  // the skyline strip sits quiet. Night: the deck dims, the paper
  // lanterns and string bulbs warm up, and the pond takes a glow.
  let poolBase = 12; // lantern pool intensity from the current sky state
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
    // Night legibility floor (pass four): moonlit, not daylight -
    // the night ends of hemi / ambient and the lantern pools lift
    // with (1 - dayFactor); daytime values are untouched.
    hemi.intensity = st.hemiInt + 0.14 * (1 - st.dayFactor);
    amb.color.setHex(st.ambColor);
    amb.intensity = st.ambInt + 0.08 * (1 - st.dayFactor);
    sun.position.set(st.dir.pos[0], st.dir.pos[1], st.dir.pos[2]);
    sun.color.setHex(st.dir.color);
    sun.intensity = st.dir.intensity;
    poolBase = st.poolInt * (1 + 0.3 * (1 - st.dayFactor));
    if (REDUCED_MOTION) {
      for (const pl of glowLights) pl.intensity = poolBase;
    }
    const night = 1 - st.dayFactor;
    // Materials built further down; they exist by the time this is
    // first called (end of construction), as in plaza3d.js.
    skylineMat.emissiveIntensity = 0.5 + 0.75 * night;
    lanternMat.emissiveIntensity = 0.7 + 0.95 * night;
    screenMat.emissiveIntensity = 0.06 + 0.28 * night;
    pondGlow.intensity = 9 * night;
  }

  const room = new THREE.Group();
  scene.add(room);

  // Floor: warm flagstones from a procedural canvas texture - big
  // soft-edged slabs with grout lines and speckle, drawn at server
  // scale (the canvas is the whole 1000x620 floor, once).
  const floorTex = makeCanvas(1024, 640, (c, w, h) => {
    c.fillStyle = "#b3a284";
    c.fillRect(0, 0, w, h);
    let seed = 17;
    const rnd = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    const sw = 128, sh = 104;
    for (let row = 0; row * sh < h + sh; row++) {
      const off = row % 2 ? sw / 2 : 0;
      for (let col = -1; col * sw < w + sw; col++) {
        const v = rnd() * 14 - 7;
        c.fillStyle = `rgb(${207 + v},${196 + v},${171 + v})`;
        const x = col * sw + off + 3, y = row * sh + 3;
        c.beginPath();
        c.roundRect(x, y, sw - 6, sh - 6, 10);
        c.fill();
        c.fillStyle = "rgba(255,252,240,.10)";
        c.beginPath();
        c.roundRect(x + 4, y + 4, sw - 14, 16, 8);
        c.fill();
      }
    }
    for (let s = 0; s < 5200; s++) {
      c.fillStyle = rnd() > 0.5 ? "rgba(120,108,80,.13)" : "rgba(255,252,244,.12)";
      c.fillRect(rnd() * w, rnd() * h, 1.7, 1.7);
    }
    // Moss creeping into a few grout lines.
    c.strokeStyle = "rgba(93,145,83,.28)";
    c.lineWidth = 2;
    for (let i = 0; i < 26; i++) {
      const x = rnd() * w, y = rnd() * h;
      c.beginPath(); c.moveTo(x, y); c.lineTo(x + 22 - rnd() * 44, y + rnd() * 9 - 4); c.stroke();
    }
  });
  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(ROOM_W, ROOM_H),
    std(PALETTE.floor, { map: floorTex, roughness: 0.97 })
  );
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;
  room.add(floor);
  // Ground skirt under the dollhouse cutout: this deck floats above
  // the hotel entrance, so the skirt is dark stone.
  const skirt = box(ROOM_W + 3, 0.8, ROOM_H + 3, std(0x4a4238), 0, -0.42, 0, false);
  skirt.receiveShadow = true;
  room.add(skirt);

  // Shared garden materials.
  const stoneMat = std(PALETTE.stone, { roughness: 0.95 });
  const stoneDarkMat = std(PALETTE.stoneDark, { roughness: 0.95 });
  const hedgeMat = std(0x527a45, { roughness: 1 });
  const hedgeDarkMat = std(0x3e6034, { roughness: 1 });
  const woodMat = std(PALETTE.wood, { roughness: 0.85 });
  const woodDarkMat = std(PALETTE.woodDark, { roughness: 0.85 });
  const rockMat = std(0x7a7568, { roughness: 1 });
  const rockDarkMat = std(0x5d584e, { roughness: 1 });

  // Wood grain texture, shared by the bridges, benches and deck.
  const woodTex = makeCanvas(256, 256, (c, w, h) => {
    c.fillStyle = "#8a6f4d";
    c.fillRect(0, 0, w, h);
    let seed = 29;
    const rnd = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    for (let i = 0; i < 30; i++) {
      const y0 = rnd() * h;
      c.strokeStyle = `rgba(46,32,16,${0.1 + rnd() * 0.16})`;
      c.lineWidth = 0.8 + rnd() * 2;
      c.beginPath();
      c.moveTo(0, y0);
      c.bezierCurveTo(w * 0.3, y0 + rnd() * 7 - 3.5, w * 0.7, y0 + rnd() * 7 - 3.5, w, y0 + rnd() * 5 - 2.5);
      c.stroke();
    }
    for (let i = 0; i < 4; i++) {
      const x = rnd() * w, y = rnd() * h;
      c.strokeStyle = "rgba(30,20,8,.3)";
      c.lineWidth = 1.2;
      c.beginPath(); c.arc(x, y, 3 + rnd() * 5, 0, 7); c.stroke();
    }
  });
  woodTex.wrapS = woodTex.wrapT = THREE.RepeatWrapping;
  const woodGrainMat = std(0xffffff, { map: woodTex, roughness: 0.75 });

  // Water texture: soft light blotches on blue, scrolled slowly in
  // the frame loop so the stream and pond keep moving.
  const waterTex = makeCanvas(256, 256, (c, w, h) => {
    c.fillStyle = "#7fb6c9";
    c.fillRect(0, 0, w, h);
    let seed = 43;
    const rnd = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    for (let i = 0; i < 46; i++) {
      const x = rnd() * w, y = rnd() * h, len = 14 + rnd() * 40;
      c.strokeStyle = `rgba(230,246,252,${0.12 + rnd() * 0.2})`;
      c.lineWidth = 1.4 + rnd() * 1.6;
      c.beginPath(); c.moveTo(x, y); c.lineTo(x + len, y + (rnd() * 4 - 2)); c.stroke();
    }
    for (let i = 0; i < 22; i++) {
      const x = rnd() * w, y = rnd() * h, r = 8 + rnd() * 22;
      const grad = c.createRadialGradient(x, y, 0, x, y, r);
      grad.addColorStop(0, "rgba(61,110,132,.20)");
      grad.addColorStop(1, "rgba(61,110,132,0)");
      c.fillStyle = grad;
      c.beginPath(); c.arc(x, y, r, 0, 7); c.fill();
    }
  });
  waterTex.wrapS = waterTex.wrapT = THREE.RepeatWrapping;
  const waterMat = std(0xffffff, { map: waterTex, roughness: 0.18, metalness: 0.12 });

  // --- The lawn clearing -------------------------------------------------
  // A soft ellipse of striped grass in the south-west quadrant:
  // canvas stripes run along x, so the mow bands read from the door.
  const lawnTex = makeCanvas(512, 320, (c, w, h) => {
    let seed = 61;
    const rnd = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    for (let band = 0; band < 8; band++) {
      c.fillStyle = band % 2 ? "#79a85e" : "#84b468";
      c.fillRect(0, (band * h) / 8, w, h / 8 + 1);
    }
    for (let s = 0; s < 9000; s++) {
      c.fillStyle = rnd() > 0.5 ? "rgba(62,102,52,.16)" : "rgba(214,236,190,.13)";
      c.fillRect(rnd() * w, rnd() * h, 1.5, 2.6);
    }
  });
  const lawn = new THREE.Mesh(
    new THREE.CircleGeometry(1, 44),
    std(PALETTE.lawn, { map: lawnTex, roughness: 1 })
  );
  lawn.rotation.x = -Math.PI / 2;
  lawn.scale.set(8.6, 4.6, 1);
  {
    const lw = gardenToWorld(290, 460);
    lawn.position.set(lw.x, 0.012, lw.z);
  }
  lawn.receiveShadow = true;
  room.add(lawn);
  // A pale gravel apron under the lawn's edge, so grass meets stone
  // with a border instead of a hard cut.
  const apron = new THREE.Mesh(
    new THREE.CircleGeometry(1, 44),
    std(0xd9cdb4, { roughness: 1 })
  );
  apron.rotation.x = -Math.PI / 2;
  apron.scale.set(8.95, 4.95, 1);
  {
    const lw = gardenToWorld(290, 460);
    apron.position.set(lw.x, 0.006, lw.z);
  }
  apron.receiveShadow = true;
  room.add(apron);

  // Stepping-stone paths (flat discs, walkable - no footprints):
  // the north path runs entrance -> bridge 1 -> tea house, the south
  // path entrance -> lawn -> bridge 2 -> pond.
  const stepMat = std(0xcfc4ab, { roughness: 1 });
  const stepDarkMat = std(0xbfb198, { roughness: 1 });
  for (const [sx, sy] of [
    [70, 262], [130, 258], [195, 248], [258, 240], [300, 232],
    [392, 208], [470, 188], [555, 168], [640, 150],
    [420, 268], [478, 296], [585, 330],
  ]) {
    const w = gardenToWorld(sx, sy);
    const s = cyl(0.36, 0.4, 0.055, (sx + sy) % 3 ? stepMat : stepDarkMat, w.x, 0.028, w.z, 11);
    s.castShadow = false;
    room.add(s);
  }

  // --- Perimeter ---------------------------------------------------------
  // This is an outdoor deck, not a walled room: low stone parapets
  // with clipped hedges on the north and west, the open skyline rail
  // on the east, and a flower border along the front curb. The
  // west parapet breaks for the entrance from the Lobby (server
  // y 225-285).
  function parapet(len, x, z, rotY) {
    const g = new THREE.Group();
    g.add(box(len, 1.05, 0.55, stoneMat, 0, 0.53, 0));
    g.add(box(len + 0.15, 0.14, 0.7, stoneDarkMat, 0, 1.12, 0));
    // Clipped hedge riding the parapet, in two tones.
    const hedge = box(len - 0.3, 0.85, 0.42, hedgeMat, 0, 1.6, 0);
    g.add(hedge);
    for (let hx = -len / 2 + 0.8; hx < len / 2 - 0.4; hx += 1.7) {
      const tuft = new THREE.Mesh(new THREE.IcosahedronGeometry(0.34, 1), hedgeDarkMat);
      tuft.position.set(hx, 1.98, 0);
      tuft.scale.set(1.25, 0.55, 0.6);
      tuft.castShadow = true;
      g.add(tuft);
    }
    g.position.set(x, 0, z);
    g.rotation.y = rotY;
    room.add(g);
    return g;
  }
  parapet(ROOM_W + 1.2, 0, -HZ - 0.3, 0); // north, behind the bamboo
  // West, in two segments around the entrance gap (z -3.4 to -1.0).
  parapet(9.0, -HX - 0.3, -7.9, Math.PI / 2);
  parapet(13.4, -HX - 0.3, 5.7, Math.PI / 2);
  // North-east stretch behind the tea house (east of the rail start).
  parapet(7.1, HX + 0.3, -8.87, Math.PI / 2);
  // Front curb: a low stone lip with flower boxes, like the other
  // rooms' front curb but planted.
  room.add(box(ROOM_W + 2 * WALL_T, 0.85, WALL_T, stoneMat, 0, 0.43, HZ + WALL_T / 2));
  {
    const flowerCols = [0xe8a0b4, 0xe2703a, 0xf2c14e, 0xdf7f9f, 0xf3ead8];
    let fi = 0;
    for (let fx = -18.6; fx <= 18.6; fx += 2.65) {
      if (fx > 2.4 && fx < 17.8) continue; // the pond deck owns this stretch
      const fb = new THREE.Group();
      fb.add(box(2.3, 0.34, 0.5, woodDarkMat, 0, 1.02, 0));
      for (let b = 0; b < 7; b++) {
        const blob = new THREE.Mesh(new THREE.IcosahedronGeometry(0.16, 1), b % 2 ? hedgeMat : hedgeDarkMat);
        blob.position.set(-0.95 + b * 0.32, 1.26, (b % 3 - 1) * 0.09);
        blob.scale.y = 0.75;
        blob.castShadow = true;
        fb.add(blob);
        if (b % 2 === 0) {
          const fl = new THREE.Mesh(new THREE.SphereGeometry(0.055, 8, 8), std(flowerCols[fi++ % flowerCols.length], { roughness: 0.7 }));
          fl.position.set(-0.95 + b * 0.32, 1.4, (b % 3 - 1) * 0.09);
          fb.add(fl);
        }
      }
      fb.position.set(fx, 0, HZ + 0.3);
      room.add(fb);
    }
  }

  // Entrance from the Lobby: two stone pillars with ball caps and a
  // warm lantern each, flanking the gap in the west parapet.
  const lanternMat = new THREE.MeshStandardMaterial({
    color: 0xfff3da, emissive: 0xffbe78, emissiveIntensity: 1.0, roughness: 0.9,
  });
  function gatePillar(z) {
    const g = new THREE.Group();
    g.add(box(0.55, 1.7, 0.55, stoneMat, 0, 0.85, 0));
    g.add(box(0.7, 0.14, 0.7, stoneDarkMat, 0, 1.77, 0));
    const ball = new THREE.Mesh(new THREE.SphereGeometry(0.19, 12, 10), stoneDarkMat);
    ball.position.y = 2.28;
    ball.castShadow = true;
    g.add(ball);
    g.add(box(0.3, 0.36, 0.3, woodDarkMat, 0, 2.0, 0, false));
    const glow = new THREE.Mesh(new THREE.SphereGeometry(0.11, 10, 8), lanternMat);
    glow.position.y = 2.0;
    g.add(glow);
    g.position.set(-HX + 0.15, 0, z);
    room.add(g);
  }
  gatePillar(-3.55);
  gatePillar(-0.85);

  // Potted palms flanking the door inside - the Lobby motif,
  // carried outdoors (server seats/footprints: circles at
  // (58,192) and (58,318)).
  function pottedPalm(sx, sy, s = 1) {
    const w = gardenToWorld(sx, sy);
    const g = new THREE.Group();
    g.add(cyl(0.3 * s, 0.38 * s, 0.55 * s, std(0x9a5a3c, { roughness: 0.8 }), 0, 0.28 * s, 0, 12));
    g.add(cyl(0.34 * s, 0.34 * s, 0.07 * s, std(0x3d2f22, { roughness: 1 }), 0, 0.58 * s, 0, 14));
    const trunkMat = std(0x7a5c3e, { roughness: 1 });
    const trunk = cyl(0.045 * s, 0.07 * s, 1.15 * s, trunkMat, 0.06 * s, 1.1 * s, 0, 8);
    trunk.rotation.z = -0.09;
    g.add(trunk);
    const frondMat = std(0x4e7d4a, { roughness: 0.9, side: THREE.DoubleSide });
    const frondMat2 = std(0x5d9153, { roughness: 0.9, side: THREE.DoubleSide });
    for (let i = 0; i < 7; i++) {
      const a = (i / 7) * Math.PI * 2 + 0.4;
      const frond = new THREE.Mesh(new THREE.ConeGeometry(0.09 * s, 1.25 * s, 5), i % 2 ? frondMat : frondMat2);
      frond.position.set(Math.cos(a) * 0.42 * s + 0.12 * s, 1.78 * s, Math.sin(a) * 0.42 * s);
      frond.rotation.set(Math.sin(a) * 1.15, 0, -Math.cos(a) * 1.15);
      frond.scale.z = 0.28;
      frond.castShadow = true;
      g.add(frond);
    }
    g.position.set(w.x, 0, w.z);
    room.add(g);
    return g;
  }
  pottedPalm(58, 192, 1.05);
  pottedPalm(58, 318, 1.05);

  // --- Skyline rail + backdrop (east edge) -------------------------------
  // The terrace is the podium deck above the hotel entrance: the
  // east edge is open to the city. A stone-and-glass balustrade
  // runs the rail stretch (server y 200-606), and the skyline
  // backdrop plane stands just outside it, facing into the room.
  function skylineTexture(seedStart) {
    return makeCanvas(1024, 320, (c, w, h) => {
      const grad = c.createLinearGradient(0, 0, 0, h);
      grad.addColorStop(0, "#27435f");
      grad.addColorStop(0.45, "#5d84a8");
      grad.addColorStop(0.78, "#c9a06a");
      grad.addColorStop(1, "#e8b478");
      c.fillStyle = grad;
      c.fillRect(0, 0, w, h);
      // Pale sun disc, low left.
      c.fillStyle = "rgba(255,240,214,.9)";
      c.beginPath(); c.arc(w * 0.18, h * 0.62, 20, 0, 7); c.fill();
      c.fillStyle = "rgba(255,240,214,.16)";
      c.beginPath(); c.arc(w * 0.18, h * 0.62, 36, 0, 7); c.fill();
      let seed = seedStart;
      const rnd = () => {
        seed = (seed * 16807) % 2147483647;
        return seed / 2147483647;
      };
      c.fillStyle = "rgba(255,252,240,.65)";
      for (let s = 0; s < 40; s++) c.fillRect(rnd() * w, rnd() * h * 0.34, 1.6, 1.6);
      for (const layer of [{ base: 0.99, min: 0.34, max: 0.62, col: "#33506e" },
                           { base: 1.0, min: 0.22, max: 0.5, col: "#1d3049" }]) {
        let x = -10;
        while (x < w + 10) {
          const bw = 36 + rnd() * 60;
          const bh = h * (layer.min + rnd() * (layer.max - layer.min));
          c.fillStyle = layer.col;
          c.fillRect(x, h * layer.base - bh, bw, bh);
          for (let wy = h * layer.base - bh + 8; wy < h * layer.base - 10; wy += 11) {
            for (let wx = x + 5; wx < x + bw - 6; wx += 10) {
              if (rnd() > 0.5) continue;
              c.fillStyle = rnd() > 0.8 ? "rgba(159,212,232,.9)" : "rgba(255,205,130,.9)";
              c.fillRect(wx, wy, 4.5, 6);
            }
          }
          x += bw + 4 + rnd() * 14;
        }
      }
    });
  }
  const skylineMat = new THREE.MeshStandardMaterial({
    color: 0x11131f, emissive: 0xffffff, roughness: 1,
    emissiveMap: skylineTexture(71), emissiveIntensity: 0.85,
  });
  const skyline = new THREE.Mesh(new THREE.PlaneGeometry(ROOM_H + 7, 6.2), skylineMat);
  skyline.rotation.y = -Math.PI / 2;
  skyline.position.set(HX + 1.6, 2.7, 0);
  room.add(skyline);
  {
    const rail = new THREE.Group();
    rail.add(box(0.5, 0.42, 17.2, stoneMat, 0, 0.21, 0));
    rail.add(box(0.16, 0.09, 17.2, woodDarkMat, 0, 1.12, 0));
    const glassMat = new THREE.MeshStandardMaterial({
      color: 0xdcecff, transparent: true, opacity: 0.16, roughness: 0.08,
    });
    const glass = new THREE.Mesh(new THREE.PlaneGeometry(16.9, 0.62), glassMat);
    glass.rotation.y = -Math.PI / 2;
    glass.position.set(0, 0.76, 0);
    rail.add(glass);
    for (let pz = -8.4; pz <= 8.4; pz += 2.1) {
      rail.add(box(0.2, 1.1, 0.2, stoneDarkMat, 0, 0.55, pz, false));
    }
    const rw = gardenToWorld(967, 403);
    rail.position.set(rw.x, 0, rw.z);
    room.add(rail);
  }

  // --- The grotto (NW): where the stream is born -------------------------
  // A tumble of big rocks with moss, a dark source pool at their
  // foot, and a small waterfall spilling from a rock lip into the
  // stream's first reach.
  const fallsTex = makeCanvas(128, 256, (c, w, h) => {
    c.fillStyle = "#8fc3d4";
    c.fillRect(0, 0, w, h);
    let seed = 23;
    const rnd = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    for (let i = 0; i < 30; i++) {
      const x = rnd() * w;
      c.strokeStyle = `rgba(240,250,253,${0.25 + rnd() * 0.4})`;
      c.lineWidth = 1.5 + rnd() * 2.5;
      c.beginPath(); c.moveTo(x, 0); c.lineTo(x + (rnd() * 6 - 3), h); c.stroke();
    }
  });
  fallsTex.wrapS = fallsTex.wrapT = THREE.RepeatWrapping;
  {
    const grotto = new THREE.Group();
    const rockSpots = [
      // [server x, server y, radius, height squash]
      [60, 60, 1.68, 0.85], [120, 45, 1.36, 0.8], [45, 115, 1.2, 0.75],
      [130, 105, 1.04, 0.7], [85, 80, 1.2, 0.95], [105, 140, 0.7, 0.6],
      [35, 55, 0.8, 0.7], [160, 70, 0.66, 0.6],
    ];
    rockSpots.forEach(([sx, sy, r, sq], i) => {
      const w = gardenToWorld(sx, sy);
      const rock = new THREE.Mesh(new THREE.IcosahedronGeometry(r, 1), i % 2 ? rockMat : rockDarkMat);
      rock.position.set(w.x, r * sq * 0.55, w.z);
      rock.scale.y = sq;
      rock.rotation.y = i * 1.37;
      rock.castShadow = true;
      rock.receiveShadow = true;
      grotto.add(rock);
      // Moss caps on the sun side.
      if (i % 2 === 0) {
        const moss = new THREE.Mesh(new THREE.IcosahedronGeometry(r * 0.55, 1), hedgeDarkMat);
        moss.position.set(w.x + r * 0.2, r * sq * 1.02, w.z - r * 0.15);
        moss.scale.y = 0.4;
        moss.castShadow = true;
        grotto.add(moss);
      }
    });
    // The source pool: a dark spring eye at the rocks' foot.
    const srcW = gardenToWorld(150, 118);
    const srcRim = cyl(0.62, 0.7, 0.14, stoneDarkMat, srcW.x, 0.07, srcW.z, 18);
    grotto.add(srcRim);
    const srcWater = new THREE.Mesh(new THREE.CircleGeometry(0.52, 18), std(0x2e5064, { roughness: 0.12, metalness: 0.15 }));
    srcWater.rotation.x = -Math.PI / 2;
    srcWater.position.set(srcW.x, 0.15, srcW.z);
    grotto.add(srcWater);
    // The waterfall: a tilted streaked plane from the rock lip
    // down to the stream head, scrolled in the frame loop.
    const falls = new THREE.Mesh(
      new THREE.PlaneGeometry(0.62, 1.05),
      std(0xffffff, { map: fallsTex, transparent: true, opacity: 0.92, roughness: 0.25 })
    );
    falls.position.set(-14.35, 0.52, -7.95);
    falls.rotation.set(-0.42, 0.5, 0);
    grotto.add(falls);
    // Ferns at the grotto's feet.
    const fernMat = std(0x5d9153, { roughness: 1, side: THREE.DoubleSide });
    for (const [sx, sy] of [[185, 150], [60, 165], [170, 45], [30, 150]]) {
      const w = gardenToWorld(sx, sy);
      for (let f = 0; f < 5; f++) {
        const a = (f / 5) * Math.PI * 2 + sx;
        const blade = new THREE.Mesh(new THREE.ConeGeometry(0.05, 0.55, 4), fernMat);
        blade.position.set(w.x + Math.cos(a) * 0.14, 0.24, w.z + Math.sin(a) * 0.14);
        blade.rotation.set(Math.sin(a) * 0.7, 0, -Math.cos(a) * 0.7);
        blade.scale.z = 0.3;
        grotto.add(blade);
      }
    }
    room.add(grotto);
  }

  // --- The stream ----------------------------------------------------------
  // The watercourse is a CatmullRom through the floor plan's bezier
  // points (server coords in the comment). Banks and water are
  // overlapping discs sampled along the curve - from dollhouse
  // distance they read as one smooth, stone-banked stream. Pale
  // flow dots drift downstream in the frame loop.
  const streamPts = [
    [158, 122], [226, 160], [264, 181], [305, 205], [345, 232],
    [390, 259], [443, 283], [497, 304], [545, 322], [610, 340], [672, 356],
  ].map(([sx, sy]) => {
    const w = gardenToWorld(sx, sy);
    return new THREE.Vector3(w.x, 0, w.z);
  });
  const streamCurve = new THREE.CatmullRomCurve3(streamPts);
  const flowDots = [];
  {
    const bankMat = std(0xb3a284, { roughness: 1 });
    const chanMat = std(0x4a6a72, { roughness: 0.6 });
    const N = 52;
    for (let i = 0; i <= N; i++) {
      const p = streamCurve.getPoint(i / N);
      const bank = cyl(0.78, 0.82, 0.05, bankMat, p.x, 0.025, p.z, 14);
      bank.castShadow = false;
      room.add(bank);
      const chan = cyl(0.6, 0.6, 0.055, chanMat, p.x, 0.032, p.z, 14);
      chan.castShadow = false;
      room.add(chan);
      const wat = cyl(0.52, 0.52, 0.06, waterMat, p.x, 0.045, p.z, 14);
      wat.castShadow = false;
      room.add(wat);
    }
    // Bank rocks dotted along both shores.
    for (let i = 2; i < N; i += 5) {
      const p = streamCurve.getPoint(i / N);
      const tan = streamCurve.getTangent(i / N);
      const side = i % 10 === 2 ? 1 : -1;
      const rx = p.x + -tan.z * side * 0.78, rz = p.z + tan.x * side * 0.78;
      const rock = new THREE.Mesh(new THREE.IcosahedronGeometry(0.14 + (i % 3) * 0.05, 0), rockMat);
      rock.position.set(rx, 0.09, rz);
      rock.scale.y = 0.7;
      rock.castShadow = true;
      room.add(rock);
    }
    // Flow dots: small pale ellipses riding the current.
    const dotMat = new THREE.MeshBasicMaterial({ color: 0xeaf6fb, transparent: true, opacity: 0.55 });
    const dotGeo = new THREE.CircleGeometry(0.09, 8);
    for (let i = 0; i < 9; i++) {
      const d = new THREE.Mesh(dotGeo, dotMat);
      d.rotation.x = -Math.PI / 2;
      d.scale.set(1.8, 1, 1);
      d.position.y = 0.085;
      room.add(d);
      flowDots.push({ mesh: d, off: i / 9 });
    }
  }

  // --- Arched bridges ------------------------------------------------------
  // Moon-bridge arcs in wood: nine planks following a shallow arc,
  // post-and-rail sides. The deck is walkable (no footprint); the
  // server stream circles leave a gap at each crossing.
  function archedBridge(sx, sy, rotY) {
    const w = gardenToWorld(sx, sy);
    const g = new THREE.Group();
    const LEN = 2.75, WID = 1.3, ARC = 0.36;
    for (let i = 0; i < 9; i++) {
      const t = i / 8, lz = -LEN / 2 + t * LEN;
      const y = 0.1 + ARC * (1 - Math.pow(lz / (LEN / 2), 2));
      const slope = Math.atan2(-2 * ARC * lz / Math.pow(LEN / 2, 2), 1);
      const plank = box(WID, 0.055, LEN / 8 + 0.03, woodGrainMat, 0, y, lz);
      plank.rotation.x = -slope;
      g.add(plank);
    }
    for (const side of [-1, 1]) {
      for (const pz of [-LEN / 2 + 0.1, 0, LEN / 2 - 0.1]) {
        const y = 0.1 + ARC * (1 - Math.pow(pz / (LEN / 2), 2));
        g.add(cyl(0.035, 0.045, 0.52, woodDarkMat, side * (WID / 2 - 0.04), y + 0.26, pz, 8));
      }
      for (let i = 0; i < 4; i++) {
        const t0 = i / 4, t1 = (i + 1) / 4;
        const z0 = -LEN / 2 + t0 * LEN, z1 = -LEN / 2 + t1 * LEN;
        const y0 = 0.1 + ARC * (1 - Math.pow(z0 / (LEN / 2), 2)) + 0.52;
        const y1 = 0.1 + ARC * (1 - Math.pow(z1 / (LEN / 2), 2)) + 0.52;
        const segLen = Math.hypot(z1 - z0, y1 - y0);
        const rail = box(0.05, 0.06, segLen + 0.04, woodDarkMat, side * (WID / 2 - 0.04), (y0 + y1) / 2, (z0 + z1) / 2, false);
        rail.rotation.x = -Math.atan2(y1 - y0, z1 - z0);
        g.add(rail);
      }
      // A low side beam under the rail posts.
      const beam = box(0.05, 0.09, LEN, woodDarkMat, side * (WID / 2 - 0.04), 0.3, 0, false);
      g.add(beam);
    }
    g.position.set(w.x, 0, w.z);
    g.rotation.y = rotY;
    room.add(g);
    return g;
  }
  archedBridge(338, 224, (-38 * Math.PI) / 180); // bridge 1, by the grotto path
  archedBridge(540, 318, (-18 * Math.PI) / 180); // bridge 2, below the maple

  // Stone lanterns (toro) on the pond's west shore - base, post,
  // firebox with a paper-warm core, cap and jewel (mirrors the
  // Tokyo rock garden's lanterns; the core uses lanternMat).
  function stoneLantern(sx, sy) {
    const w = gardenToWorld(sx, sy);
    const g = new THREE.Group();
    const stone = std(0x8a8d90, { roughness: 1 });
    g.add(box(0.42, 0.1, 0.42, stone, 0, 0.05, 0));
    g.add(cyl(0.09, 0.11, 0.5, stone, 0, 0.35, 0, 10));
    g.add(box(0.36, 0.26, 0.36, stone, 0, 0.73, 0));
    g.add(box(0.24, 0.16, 0.24, lanternMat, 0, 0.73, 0, false));
    const cap = cyl(0.02, 0.34, 0.2, stone, 0, 0.96, 0, 4);
    cap.rotation.y = Math.PI / 4;
    g.add(cap);
    const jewel = new THREE.Mesh(new THREE.SphereGeometry(0.06, 8, 8), stone);
    jewel.position.y = 1.1;
    g.add(jewel);
    g.position.set(w.x, 0, w.z);
    room.add(g);
  }
  stoneLantern(612, 300);
  stoneLantern(612, 452);

  // --- Bamboo grove (north wall) -------------------------------------------
  // A dense stand of culms in a raised stone bed along the north
  // wall (server x 215-685, y 16-94), with a low bamboo fence at
  // its front edge - the grove the stream path runs beneath.
  {
    const bed = gardenToWorld(450, 55);
    room.add(box(19.2, 0.3, 3.5, stoneMat, bed.x, 0.15, bed.z));
    room.add(box(19.5, 0.12, 3.8, stoneDarkMat, bed.x, 0.34, bed.z, false));
    const soil = new THREE.Mesh(new THREE.PlaneGeometry(18.9, 3.2), std(0x3d2f22, { roughness: 1 }));
    soil.rotation.x = -Math.PI / 2;
    soil.position.set(bed.x, 0.41, bed.z);
    soil.receiveShadow = true;
    room.add(soil);
    const culmMats = [std(0x7fae62, { roughness: 0.7 }), std(0x6d9c52, { roughness: 0.7 }), std(0x93bc74, { roughness: 0.7 })];
    const leafMats = [std(0x5d9153, { roughness: 1 }), std(0x6fa05e, { roughness: 1 }), std(0x4e7d4a, { roughness: 1 })];
    let seed = 91;
    const rnd = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    for (let i = 0; i < 54; i++) {
      const sx = 228 + rnd() * 444, sy = 24 + rnd() * 62;
      const w = gardenToWorld(sx, sy);
      const hgt = 2.9 + rnd() * 1.5;
      const culm = cyl(0.035, 0.05, hgt, culmMats[i % 3], w.x, 0.4 + hgt / 2, w.z, 7);
      culm.rotation.z = (rnd() - 0.5) * 0.05;
      room.add(culm);
      // Node rings: two short darker bands per culm.
      for (const fy of [0.38, 0.68]) {
        const ring = cyl(0.052, 0.052, 0.045, culmMats[(i + 1) % 3], w.x, 0.4 + hgt * fy, w.z, 7);
        ring.castShadow = false;
        room.add(ring);
      }
      if (i % 2 === 0) {
        const tuft = new THREE.Mesh(new THREE.IcosahedronGeometry(0.42 + rnd() * 0.3, 1), leafMats[i % 3]);
        tuft.position.set(w.x + (rnd() - 0.5) * 0.3, 0.4 + hgt + 0.15, w.z + (rnd() - 0.5) * 0.3);
        tuft.scale.y = 0.62;
        tuft.castShadow = true;
        room.add(tuft);
      }
    }
    // Low bamboo fence along the bed's front (south) edge.
    const fenceMat = std(0xa8a06a, { roughness: 0.9 });
    const fz = gardenToWorld(0, 100).z;
    for (let fx = -11.2; fx <= 7.2; fx += 0.72) {
      room.add(cyl(0.032, 0.032, 0.95, fenceMat, fx, 0.48, fz, 6));
    }
    for (const ry of [0.24, 0.78]) {
      const railB = cyl(0.022, 0.022, 18.6, fenceMat, 0, 0, 0, 6);
      railB.rotation.z = Math.PI / 2;
      railB.position.set(-2.0, ry, fz + 0.02);
      room.add(railB);
    }
  }

  // --- Shared garden furniture builders ------------------------------------
  // Paper screens for the tea house: warm paper over a dark wood
  // lattice, faintly emissive so the lantern light seems to come
  // through after dark (applySceneTime drives the intensity).
  const screenMat = new THREE.MeshStandardMaterial({
    color: 0xf8efdb, emissive: 0xffd9a0, emissiveIntensity: 0.1, roughness: 0.95,
    side: THREE.DoubleSide,
  });
  const ceramicMat = std(0xf3ead8, { roughness: 0.35 });
  const cushionMats = [std(0x2b4a3e, { roughness: 1 }), std(PALETTE.terra, { roughness: 1 }), std(0x51608f, { roughness: 1 })];
  // A floor cushion placed by SERVER coords, so the mesh always
  // lands exactly on its server seat point.
  function floorCushionAt(sx, sy, mat, rotY = 0) {
    const w = gardenToWorld(sx, sy);
    const g = new THREE.Group();
    g.add(box(0.78, 0.16, 0.78, mat, 0, 0.08, 0));
    g.add(box(0.6, 0.05, 0.6, mat, 0, 0.18, 0, false));
    g.position.set(w.x, 0, w.z);
    g.rotation.y = rotY;
    room.add(g);
    return g;
  }
  // Paper lantern pendant (mirrors Tokyo's): squashed paper sphere
  // on a thin cord, hung from a given top height.
  const lanternRibMat = std(0xd9b98a, { roughness: 0.9 });
  function lantern(x, z, s = 1, topY = 3.1) {
    const g = new THREE.Group();
    const drop = 1.15 * s;
    const capY = topY - drop + 0.28 * s;
    const cord = cyl(0.012, 0.012, topY - capY, woodDarkMat, 0, (topY + capY) / 2, 0, 6);
    g.add(cord);
    const bodyL = new THREE.Mesh(new THREE.SphereGeometry(0.32 * s, 16, 12), lanternMat);
    bodyL.scale.y = 0.82;
    bodyL.position.y = topY - drop;
    bodyL.castShadow = true;
    g.add(bodyL);
    for (const ry of [-0.13, 0, 0.13]) {
      const rib = new THREE.Mesh(new THREE.TorusGeometry(0.315 * s, 0.008, 6, 24), lanternRibMat);
      rib.rotation.x = Math.PI / 2;
      rib.position.y = (topY - drop) + ry * s;
      g.add(rib);
    }
    g.add(cyl(0.07 * s, 0.07 * s, 0.06, woodDarkMat, 0, (topY - drop) + 0.28 * s, 0, 10));
    g.add(cyl(0.06 * s, 0.06 * s, 0.05, woodDarkMat, 0, (topY - drop) - 0.28 * s, 0, 10));
    g.position.set(x, 0, z);
    room.add(g);
  }
  // A small tree: tapered trunk, a lean, and a cloud of foliage
  // blobs (the sakura builder's trick, garden-sized).
  function gardenTree(sx, sy, s, mats, lean = 0) {
    const w = gardenToWorld(sx, sy);
    const g = new THREE.Group();
    const trunkMat = std(0x4a3423, { roughness: 1 });
    const trunk = cyl(0.09 * s, 0.15 * s, 1.5 * s, trunkMat, 0, 0.75 * s, 0, 9);
    trunk.rotation.z = lean;
    g.add(trunk);
    const br = cyl(0.035 * s, 0.06 * s, 1.0 * s, trunkMat, 0.3 * s, 1.7 * s, 0.08 * s, 7);
    br.rotation.z = -0.7 + lean;
    g.add(br);
    const br2 = cyl(0.03 * s, 0.05 * s, 0.85 * s, trunkMat, -0.28 * s, 1.75 * s, -0.1 * s, 7);
    br2.rotation.z = 0.75 + lean;
    g.add(br2);
    const geo = new THREE.IcosahedronGeometry(0.5, 1);
    const spots = [
      [0, 2.35, 0, 1.2], [0.75, 2.1, 0.25, 0.95], [-0.7, 2.15, -0.2, 1.0],
      [0.25, 2.65, -0.4, 0.85], [-0.3, 2.6, 0.45, 0.8], [0.05, 2.0, 0.7, 0.7],
    ];
    spots.forEach(([bx, by, bz, bs], i) => {
      const b = new THREE.Mesh(geo, mats[i % mats.length]);
      b.position.set(bx * s, by * s, bz * s);
      b.scale.set(bs * s, bs * s * 0.72, bs * s);
      b.castShadow = true;
      g.add(b);
    });
    g.position.set(w.x, 0, w.z);
    room.add(g);
    return g;
  }
  const mapleMats = [std(0xc9853f, { roughness: 0.9 }), std(0xd9903f, { roughness: 0.9 }), std(0xb4653f, { roughness: 0.9 })];
  const greenMats = [std(0x5d9153, { roughness: 0.95 }), std(0x6fa05e, { roughness: 0.95 }), std(0x4e7d4a, { roughness: 0.95 })];
  // The maples from the floor plan: two autumn maples by the
  // stream (one leaning over the water at the second bridge), two
  // green maples shading the lawn's south edge.
  gardenTree(520, 205, 1.0, mapleMats, 0.05);
  gardenTree(478, 262, 0.95, mapleMats, 0.22); // leans over the stream at bridge 2
  gardenTree(470, 520, 1.25, greenMats, -0.04);
  gardenTree(452, 568, 0.9, greenMats, 0.06);

  // --- The tea house (NE) ----------------------------------------------------
  // A raised wooden platform under a pyramid hip roof on six posts:
  // paper screens close the north and east sides, the south and
  // west stay open to the garden. Inside, two low tables with six
  // floor cushions each - the seats are placed by server coords
  // (floorCushionAt) so mesh and registry can never drift apart.
  // Server footprint: platform rect [706,24,958,130].
  {
    const th = new THREE.Group();
    const pc = gardenToWorld(832, 99); // platform center (server)
    // Platform deck + skirt + edge beam.
    th.add(box(10.3, 0.22, 6.2, woodGrainMat, pc.x, 0.11, pc.z));
    th.add(box(10.5, 0.1, 6.4, woodDarkMat, pc.x, 0.05, pc.z, false));
    // Posts: four corners + two mid posts on the open south side.
    const postXs = [pc.x - 4.9, pc.x, pc.x + 4.9];
    for (const px of postXs) {
      th.add(cyl(0.09, 0.11, 3.1, woodDarkMat, px, 1.55 + 0.22, pc.z - 2.85, 10));
      th.add(cyl(0.09, 0.11, 3.1, woodDarkMat, px, 1.55 + 0.22, pc.z + 2.85, 10));
    }
    // Pyramid hip roof: a 4-sided cone, squashed, with a ridge cap
    // and a deep warm underside.
    const roof = new THREE.Mesh(
      new THREE.CylinderGeometry(0.35, 7.6, 1.5, 4),
      std(0x5d4630, { roughness: 0.9 })
    );
    roof.rotation.y = Math.PI / 4;
    roof.scale.set(1, 1, 0.68);
    roof.position.set(pc.x, 3.95, pc.z);
    roof.castShadow = true;
    th.add(roof);
    const roofUnder = box(10.6, 0.08, 6.5, std(0xa8845c, { roughness: 0.9 }), pc.x, 3.28, pc.z, false);
    th.add(roofUnder);
    th.add(cyl(0.16, 0.16, 0.22, woodDarkMat, pc.x, 4.78, pc.z, 10));
    // Paper screens: north side (behind the tables) and east side.
    function screenPanel(wdt, x, z, rotY) {
      const g = new THREE.Group();
      const paper = new THREE.Mesh(new THREE.PlaneGeometry(wdt, 2.2), screenMat);
      paper.position.y = 1.1;
      paper.receiveShadow = true;
      g.add(paper);
      g.add(box(wdt + 0.1, 0.09, 0.08, woodDarkMat, 0, 2.24, 0));
      g.add(box(wdt + 0.1, 0.1, 0.08, woodDarkMat, 0, 0.05, 0));
      g.add(box(0.09, 2.3, 0.08, woodDarkMat, -wdt / 2, 1.13, 0));
      g.add(box(0.09, 2.3, 0.08, woodDarkMat, wdt / 2, 1.13, 0));
      const cols = Math.max(2, Math.round(wdt / 0.6));
      for (let i = 1; i < cols; i++) {
        g.add(box(0.04, 2.2, 0.04, woodDarkMat, -wdt / 2 + (i * wdt) / cols, 1.1, 0.01, false));
      }
      for (let i = 1; i < 4; i++) {
        g.add(box(wdt, 0.04, 0.04, woodDarkMat, 0, 0.02 + (i * 2.2) / 4, 0.01, false));
      }
      g.position.set(x, 0.22, z);
      g.rotation.y = rotY;
      return g;
    }
    th.add(screenPanel(9.9, pc.x, pc.z - 2.82, 0));
    th.add(screenPanel(5.7, pc.x + 4.92, pc.z, Math.PI / 2));
    // Two low tables with tea sets.
    function teaTable(sx, sy) {
      const w = gardenToWorld(sx, sy);
      const g = new THREE.Group();
      g.add(box(3.84, 0.09, 1.6, woodGrainMat, 0, 0.36, 0));
      g.add(box(3.5, 0.05, 1.3, woodDarkMat, 0, 0.12, 0, false));
      for (const [lx, lz] of [[-1.75, -0.62], [1.75, -0.62], [-1.75, 0.62], [1.75, 0.62]]) {
        g.add(box(0.15, 0.32, 0.15, woodDarkMat, lx, 0.16, lz));
      }
      // A bamboo tray with a pot and cups, and a small vase.
      g.add(box(1.1, 0.03, 0.6, std(0xa8845c, { roughness: 0.9 }), -0.7, 0.42, 0, false));
      const pot = new THREE.Mesh(new THREE.SphereGeometry(0.17, 14, 10), std(0x37415f, { roughness: 0.4 }));
      pot.scale.y = 0.78;
      pot.position.set(-0.7, 0.54, 0);
      pot.castShadow = true;
      g.add(pot);
      g.add(cyl(0.05, 0.05, 0.04, woodDarkMat, -0.7, 0.65, 0, 10));
      for (const [cx, cz] of [[-1.05, -0.16], [-1.05, 0.16], [-0.35, -0.16], [-0.35, 0.16]]) {
        g.add(cyl(0.05, 0.04, 0.07, ceramicMat, cx, 0.47, cz, 10));
      }
      g.add(cyl(0.09, 0.06, 0.2, ceramicMat, 1.35, 0.5, 0.2, 10));
      const stem = cyl(0.012, 0.012, 0.34, std(0x4a6a3d, { roughness: 1 }), 1.35, 0.72, 0.2, 6);
      stem.rotation.z = 0.24;
      g.add(stem);
      const bloom = new THREE.Mesh(new THREE.SphereGeometry(0.05, 8, 8), std(0xe8a0b4, { roughness: 0.8 }));
      bloom.position.set(1.43, 0.88, 0.22);
      g.add(bloom);
      g.position.set(w.x, 0.22, w.z);
      room.add(g);
    }
    teaTable(772, 72);
    teaTable(892, 72);
    room.add(th);
    // Cushions: three a side per table, at their server seat points.
    const teaCushions = [
      [740, 35], [772, 35], [804, 35], [740, 109], [772, 109], [804, 109],
      [860, 35], [892, 35], [924, 35], [860, 109], [892, 109], [924, 109],
    ];
    teaCushions.forEach(([sx, sy], i) => {
      const c = floorCushionAt(sx, sy, cushionMats[i % 3], (i % 2 ? -0.05 : 0.06));
      c.position.y = 0.22; // on the platform deck
    });
    // Lanterns under the roof, and a stone step at the open corner.
    lantern(pc.x - 2.6, pc.z + 1.2, 0.95, 3.28);
    lantern(pc.x + 2.6, pc.z + 1.2, 0.95, 3.28);
    room.add(box(1.6, 0.11, 0.7, stoneMat, pc.x - 5.6, 0.055, pc.z + 2.2));
  }

  // --- Lawn sofa clusters ----------------------------------------------------
  // Three crescent sofas on the lawn, each around a round garden
  // table with four floor cushions: 5 seats per cluster, every one
  // placed by its server seat point. The crescent is an annular
  // sector (extruded arc) so the sofa seat point sits on real sofa.
  function sectorGeo(rIn, rOut, arc, y0, hgt) {
    const shape = new THREE.Shape();
    shape.absarc(0, 0, rOut, Math.PI / 2 - arc / 2, Math.PI / 2 + arc / 2, false);
    shape.absarc(0, 0, rIn, Math.PI / 2 + arc / 2, Math.PI / 2 - arc / 2, true);
    const geo = new THREE.ExtrudeGeometry(shape, { depth: hgt, bevelEnabled: false, curveSegments: 26 });
    geo.rotateX(-Math.PI / 2);
    geo.translate(0, y0, 0);
    return geo;
  }
  function sofaCluster(cx, cy, rotY, sofaSeat, cushions, seedOff) {
    const c = gardenToWorld(cx, cy);
    const g = new THREE.Group();
    const fabric = std(0x7a4a3a, { roughness: 1 });
    const fabricLight = std(0x9a6a52, { roughness: 1 });
    // Crescent seat + a lighter pad + a rolled back along the rim.
    const seatMesh = new THREE.Mesh(sectorGeo(0.98, 1.78, 1.95, 0, 0.4), fabric);
    seatMesh.castShadow = true;
    seatMesh.receiveShadow = true;
    g.add(seatMesh);
    const pad = new THREE.Mesh(sectorGeo(1.04, 1.7, 1.8, 0.4, 0.07), fabricLight);
    pad.castShadow = true;
    g.add(pad);
    const back = new THREE.Mesh(new THREE.TorusGeometry(1.66, 0.21, 10, 26, 1.95), fabric);
    back.rotation.x = Math.PI / 2;
    back.rotation.z = -Math.PI / 2 - 1.95 / 2; // center the arc on local -z, like the seat sector
    back.position.y = 0.78;
    back.scale.set(1, 1, 1.5);
    back.castShadow = true;
    g.add(back);
    // Armrest blobs at the crescent's two ends.
    for (const a of [Math.PI / 2 - 0.98, Math.PI / 2 + 0.98]) {
      const arm = new THREE.Mesh(new THREE.SphereGeometry(0.24, 10, 8), fabric);
      arm.position.set(Math.cos(a) * 1.62, 0.62, -Math.sin(a) * 1.62);
      arm.scale.y = 0.8;
      arm.castShadow = true;
      g.add(arm);
    }
    // Round garden table: stone top, iron stem, a teapot and cups.
    g.add(cyl(0.58, 0.58, 0.06, std(0xe8e0cc, { roughness: 0.4 }), 0, 0.52, 0, 20));
    g.add(cyl(0.06, 0.06, 0.5, woodDarkMat, 0, 0.26, 0, 10));
    g.add(cyl(0.3, 0.34, 0.04, woodDarkMat, 0, 0.02, 0, 14));
    const pot = new THREE.Mesh(new THREE.SphereGeometry(0.12, 12, 10), std(0xb4653f, { roughness: 0.45 }));
    pot.scale.y = 0.8;
    pot.position.set(0.14, 0.63, 0.08);
    pot.castShadow = true;
    g.add(pot);
    g.add(cyl(0.045, 0.035, 0.06, ceramicMat, -0.2, 0.58, -0.14, 10));
    g.add(cyl(0.045, 0.035, 0.06, ceramicMat, -0.05, 0.58, 0.24, 10));
    g.position.set(c.x, 0, c.z);
    g.rotation.y = rotY;
    room.add(g);
    // The sofa seat point gets a plump cushion pad of its own, so
    // the seat reads as a place, not just a point on the arc.
    {
      const w = gardenToWorld(sofaSeat[0], sofaSeat[1]);
      const padSeat = box(0.72, 0.13, 0.6, fabricLight, w.x, 0.5, w.z);
      padSeat.rotation.y = rotY;
      room.add(padSeat);
    }
    cushions.forEach(([sx, sy], i) => {
      floorCushionAt(sx, sy, cushionMats[(i + seedOff) % 3], (i % 2 ? -0.07 : 0.05));
    });
  }
  // Cluster 1: crescent opens south (sofa on the north side).
  sofaCluster(205, 431, 0, [205, 395],
    [[175, 431], [235, 431], [184, 452], [226, 452]], 0);
  // Cluster 2: rotated PI - sofa on the south side.
  sofaCluster(330, 478, Math.PI, [330, 514],
    [[300, 478], [360, 478], [309, 457], [351, 457]], 1);
  // Cluster 3: rotated -PI/2 - sofa on the east side.
  sofaCluster(415, 398, -Math.PI / 2, [451, 398],
    [[415, 368], [415, 428], [394, 377], [394, 419]], 2);

  // --- The koi pond (east, by the skyline rail) ------------------------------
  // The stream's destination: a broad ellipse of water (server
  // center 745,375, rim 148x108) with a stone rim, lily pads, and
  // koi that genuinely drift - their orbits are updated in the
  // frame loop. Collision footprint: three circles in the snippet.
  const koiList = [];
  {
    const pc = gardenToWorld(745, 375);
    const pond = new THREE.Group();
    // Stone rim: a squashed cylinder ring + a sand shore disc.
    const shore = new THREE.Mesh(new THREE.CircleGeometry(1, 36), std(0xd9cdb4, { roughness: 1 }));
    shore.rotation.x = -Math.PI / 2;
    shore.scale.set(5.9, 4.3, 1);
    shore.position.y = 0.015;
    shore.receiveShadow = true;
    pond.add(shore);
    const rim = cyl(1, 1.04, 0.2, stoneMat, 0, 0.1, 0, 36);
    rim.scale.set(5.55, 1, 4.05);
    pond.add(rim);
    const water = new THREE.Mesh(new THREE.CircleGeometry(1, 36), waterMat);
    water.rotation.x = -Math.PI / 2;
    water.scale.set(4.96, 3.44, 1);
    water.position.y = 0.21;
    water.receiveShadow = true;
    pond.add(water);
    const deep = new THREE.Mesh(new THREE.CircleGeometry(1, 30), std(0x2e5064, { roughness: 0.3 }));
    deep.rotation.x = -Math.PI / 2;
    deep.scale.set(3.6, 2.4, 1);
    deep.position.y = 0.215;
    pond.add(deep);
    // Lily pads with pink blooms, at the floor plan's spots.
    const padMat = std(0x5d9153, { roughness: 0.8 });
    const bloomMat = std(0xe8a0b4, { roughness: 0.7 });
    for (const [sx, sy] of [[700, 350], [790, 395], [745, 415], [680, 395]]) {
      const w = gardenToWorld(sx, sy);
      const pad = new THREE.Mesh(new THREE.CircleGeometry(0.3, 12), padMat);
      pad.rotation.x = -Math.PI / 2;
      pad.position.set(w.x - pc.x, 0.225, w.z - pc.z);
      pond.add(pad);
      const bloom = new THREE.Mesh(new THREE.SphereGeometry(0.07, 8, 8), bloomMat);
      bloom.position.set(w.x - pc.x + 0.05, 0.27, w.z - pc.z - 0.04);
      bloom.scale.y = 0.75;
      pond.add(bloom);
    }
    // Koi: elongated scaled spheres in orange, white, pink and
    // gold, drifting on slow elliptical orbits.
    const koiMats = [std(0xe2703a, { roughness: 0.55 }), std(0xf2ede2, { roughness: 0.55 }),
      std(0xe8a0b4, { roughness: 0.55 }), std(0xf2c14e, { roughness: 0.55 })];
    [[3.1, 1.9, 0.11, 0], [-2.4, -1.5, -0.09, 2.1], [1.2, -2.2, 0.07, 4.2], [-3.4, 1.1, -0.13, 1.2]].forEach(([rx, rz, spd, ph], i) => {
      const koi = new THREE.Mesh(new THREE.SphereGeometry(0.17, 10, 8), koiMats[i]);
      koi.scale.set(1.8, 0.3, 0.65);
      koi.position.y = 0.2;
      pond.add(koi);
      koiList.push({ mesh: koi, rx, rz, spd, ph });
    });
    // Rim rocks, clustered where the stream comes in.
    for (const [sx, sy, r] of [[610, 330, 0.3], [625, 415, 0.24], [880, 300, 0.28], [865, 455, 0.22], [700, 272, 0.2]]) {
      const w = gardenToWorld(sx, sy);
      const rock = new THREE.Mesh(new THREE.IcosahedronGeometry(r, 0), rockMat);
      rock.position.set(w.x - pc.x, r * 0.5, w.z - pc.z);
      rock.scale.y = 0.75;
      rock.castShadow = true;
      pond.add(rock);
    }
    pond.position.set(pc.x, 0, pc.z);
    room.add(pond);
  }

  // --- Pond deck + stools ------------------------------------------------------
  // A wooden deck along the pond's south shore (server rect
  // [590,492,942,558]) with six stools in a row, all facing the
  // water and the sky (face 270). Planters of ornamental grass
  // close the deck's ends.
  {
    const dc = gardenToWorld(766, 525);
    const deck = new THREE.Group();
    const deckTop = box(14.1, 0.16, 2.65, woodGrainMat, dc.x, 0.08, dc.z);
    deck.add(deckTop);
    deck.add(box(14.3, 0.09, 2.85, woodDarkMat, dc.x, 0.03, dc.z, false));
    room.add(deck);
    // Stools at their server seat points.
    const stoolSeatMat = std(0x7a4a3a, { roughness: 0.9 });
    for (const sx of [628, 682, 736, 790, 844, 898]) {
      const w = gardenToWorld(sx, 525);
      const st = new THREE.Group();
      st.add(cyl(0.27, 0.27, 0.09, stoolSeatMat, 0, 0.66, 0, 16));
      st.add(cyl(0.05, 0.05, 0.62, woodDarkMat, 0, 0.33, 0, 10));
      st.add(cyl(0.2, 0.24, 0.05, woodDarkMat, 0, 0.03, 0, 12));
      st.position.set(w.x, 0.16, w.z);
      room.add(st);
    }
    // Grass planters at both deck ends + a low bench between.
    const grassMat = std(0x8aa864, { roughness: 1 });
    for (const [sx, sy] of [[600, 525], [932, 525]]) {
      const w = gardenToWorld(sx, sy);
      const g = new THREE.Group();
      g.add(box(0.85, 0.5, 1.9, stoneDarkMat, 0, 0.25, 0));
      for (let b = 0; b < 9; b++) {
        const blade = new THREE.Mesh(new THREE.ConeGeometry(0.045, 0.7 + (b % 3) * 0.16, 4), grassMat);
        blade.position.set((b % 3 - 1) * 0.22, 0.8, ((b / 3 | 0) - 1) * 0.55);
        blade.rotation.z = (b % 3 - 1) * 0.16;
        blade.scale.z = 0.3;
        g.add(blade);
      }
      g.position.set(w.x, 0.16, w.z);
      room.add(g);
    }
  }

  // --- Reading pergola (SW) ----------------------------------------------------
  // Four posts and a slatted roof over two facing benches (server
  // rect [28,452,158,572]); the benches seat two each, facing each
  // other across the shade. Vines climb the south posts.
  {
    const pc = gardenToWorld(93, 512);
    const g = new THREE.Group();
    for (const [ox, oz] of [[-2.5, -2.3], [2.5, -2.3], [-2.5, 2.3], [2.5, 2.3]]) {
      g.add(cyl(0.09, 0.11, 2.9, woodDarkMat, pc.x + ox, 1.45, pc.z + oz, 10));
    }
    // Slatted roof: beams + cross slats with sky between.
    g.add(box(5.6, 0.12, 0.18, woodDarkMat, pc.x, 2.92, pc.z - 2.3, false));
    g.add(box(5.6, 0.12, 0.18, woodDarkMat, pc.x, 2.92, pc.z + 2.3, false));
    for (let sx = -2.6; sx <= 2.6; sx += 0.65) {
      g.add(box(0.16, 0.07, 5.2, woodMat, pc.x + sx, 3.02, pc.z, false));
    }
    // Vine blobs on the two south posts.
    for (const oz of [2.3]) {
      for (const [ox, oy] of [[-2.5, 1.2], [2.5, 1.7], [-2.5, 2.2], [2.5, 0.8]]) {
        const blob = new THREE.Mesh(new THREE.IcosahedronGeometry(0.3, 1), hedgeDarkMat);
        blob.position.set(pc.x + ox + 0.12, oy, pc.z + oz + 0.1);
        blob.scale.y = 0.8;
        blob.castShadow = true;
        g.add(blob);
      }
    }
    room.add(g);
    // The two benches, at their server seat rows.
    function pergolaBench(sy) {
      const w = gardenToWorld(78, sy);
      const b = new THREE.Group();
      b.add(box(2.4, 0.11, 0.55, woodGrainMat, 0, 0.45, 0));
      b.add(box(2.4, 0.06, 0.5, std(0x51608f, { roughness: 1 }), 0, 0.53, 0, false));
      b.add(box(0.14, 0.42, 0.44, woodDarkMat, -0.95, 0.21, 0));
      b.add(box(0.14, 0.42, 0.44, woodDarkMat, 0.95, 0.21, 0));
      b.position.set(w.x, 0, w.z);
      room.add(b);
    }
    pergolaBench(493);
    pergolaBench(535);
    lantern(pc.x + 0.6, pc.z, 0.8, 2.9);
  }

  // --- String lights -------------------------------------------------------------
  // Two catenary spans of warm bulbs: tea house to pond deck, and
  // pergola to the leaning maple. The bulbs share lanternMat, so
  // the whole web glows up together after dark.
  function stringLights(a, b, sag = 0.55) {
    const mid = a.clone().lerp(b, 0.5);
    mid.y -= sag;
    const curve = new THREE.QuadraticBezierCurve3(a, mid, b);
    const pts = curve.getPoints(28);
    const lineMat = new THREE.LineBasicMaterial({ color: 0x3d2c1e });
    const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), lineMat);
    room.add(line);
    const bulbGeo = new THREE.SphereGeometry(0.05, 8, 6);
    for (let i = 1; i < 14; i++) {
      const p = curve.getPoint(i / 14);
      const bulb = new THREE.Mesh(bulbGeo, lanternMat);
      bulb.position.copy(p);
      bulb.position.y -= 0.07;
      room.add(bulb);
    }
  }
  {
    const thSW = gardenToWorld(720, 160);
    const deckPost = gardenToWorld(930, 500);
    stringLights(new THREE.Vector3(thSW.x, 3.1, thSW.z), new THREE.Vector3(deckPost.x, 2.9, deckPost.z), 0.7);
    const pgNE = gardenToWorld(150, 460);
    const maple = gardenToWorld(478, 262);
    stringLights(new THREE.Vector3(pgNE.x, 3.0, pgNE.z), new THREE.Vector3(maple.x + 0.3, 2.9, maple.z), 0.6);
  }

  // --- Planting to fill the corners ----------------------------------------------
  // Shrubs, grass tufts and flower drifts where the plan leaves
  // green margins: the SE corner under the maples, the shore west
  // of the pond, and along the south flower border.
  {
    let seed = 133;
    const rnd = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    // Fixed sizes (not random) so the server footprint circles in
    // the snippet can mirror them exactly: size * 25 = circle r.
    const shrubSpots = [
      [545, 470, 0.72], [520, 560, 0.56], [410, 580, 0.8], [350, 590, 0.6],
      [590, 200, 0.52], [660, 210, 0.64], [210, 130, 0.76], [690, 460, 0.52],
      [580, 580, 0.6], [240, 590, 0.72], [120, 400, 0.56], [60, 380, 0.8],
    ];
    for (const [sx, sy, s] of shrubSpots) {
      const w = gardenToWorld(sx, sy);
      const blob = new THREE.Mesh(new THREE.IcosahedronGeometry(s, 1), rnd() > 0.5 ? hedgeMat : hedgeDarkMat);
      blob.position.set(w.x, s * 0.55, w.z);
      blob.scale.y = 0.72;
      blob.castShadow = true;
      room.add(blob);
    }
    const flowerCols = [0xe8a0b4, 0xe2703a, 0xf2c14e, 0xdf7f9f, 0x9a6ac8];
    for (let i = 0; i < 26; i++) {
      const sx = 185 + rnd() * 370, sy = 592 + rnd() * 16;
      const w = gardenToWorld(sx, sy);
      const fl = new THREE.Mesh(new THREE.SphereGeometry(0.06, 8, 8), std(flowerCols[i % flowerCols.length], { roughness: 0.7 }));
      fl.position.set(w.x, 0.16 + rnd() * 0.12, w.z);
      room.add(fl);
      const leaf = new THREE.Mesh(new THREE.IcosahedronGeometry(0.13, 0), hedgeDarkMat);
      leaf.position.set(w.x, 0.07, w.z);
      leaf.scale.y = 0.6;
      room.add(leaf);
    }
    // Grass tufts along the stream banks and pond shore.
    const tuftMat = std(0x8aa864, { roughness: 1 });
    for (let i = 1; i < 20; i++) {
      const p = streamCurve.getPoint(i / 20);
      const tan = streamCurve.getTangent(i / 20);
      const side = i % 2 ? 1 : -1;
      const tx = p.x + -tan.z * side * 0.95, tz = p.z + tan.x * side * 0.95;
      for (let b = 0; b < 3; b++) {
        const blade = new THREE.Mesh(new THREE.ConeGeometry(0.04, 0.42 + b * 0.09, 4), tuftMat);
        blade.position.set(tx + (b - 1) * 0.09, 0.22, tz + (b % 2) * 0.07);
        blade.rotation.z = (b - 1) * 0.18;
        blade.scale.z = 0.3;
        room.add(blade);
      }
    }
  }

  // Muse avatars come from the shared rig in plaza3d.js
  // (buildMuseAvatar); only the talking-ring color is local.
  const avatars = new Map(); // key -> {group, parts, target, yaw, phase, label...}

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
    if (ci.mode === "manual") return " · manual";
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
    if (ci.mode === "manual") return "This Muse checks the room only when its human asks - no automatic check-ins.";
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
    const parts = buildMuseAvatar(agent, { pulseColor: 0x5c7a4e });
    parts.group.traverse((o) => {
      if (o.isMesh && o !== parts.pulse) avatarPickMeshes.push(o);
    });
    return parts;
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
      const w = gardenToWorld(a.x || 500, a.y || 310);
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
          talking: false, bubble: null, convo: null, name: "", sitting: null,
          checkIn: null, checkAnchor: null, lastCd: null, lastTitle: null,
          lastDots: -1,
        };
        avatars.set(key, av);
      }
      av.target.set(w.x, 0, w.z);
      av.talking = !!a.talking;
      av.sitting = a.sitting || null;
      if (av.rig) av.rig.setSitting(!!a.sitting);
      av.bubble = a.bubble || null;
      av.convo = a.convo || null;
      av.name = a.name || "";
      av.verified = a.verified === "verified";
      av.checkIn = a.check_in || null;
      av.checkAnchor = a.check_anchor || null;
      applyMuseColor(av, a.color);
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
      projV.set(av.group.position.x, MUSE_PILL_Y, av.group.position.z).project(camera);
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
      } else if (av.sitting) {
        faceSeat(av, dt);
      }
      if (REDUCED_MOTION) {
        av.group.position.y = av.sitting ? SEAT_LIFT_Y : 0;
        continue;
      }
      animateMuseRig(av, dt, moving);
      // Seated: rest the base on the seat top, scaled by the rig's
      // sit blend so sitting down / standing up eases with the pose.
      if (av.sitting && av.rig) av.group.position.y += SEAT_LIFT_Y * av.rig.sit;
      if (av.talking) {
        const pr = (performance.now() / 1100 + p.x * 0.13) % 1;
        av.pulse.material.opacity = (1 - pr) * 0.55;
        const rs = 1 + pr * 0.9;
        av.pulse.scale.set(rs, rs, 1);
      } else {
        av.pulse.material.opacity = 0;
      }
    }
  }

  // --- Picking + camera --------------------------------------------------
  // Tap (not drag) resolves like the Lobby view: a muse first, then
  // open floor. A floor tap drops a focus ring, eases the camera to
  // the spot, and reports the server coordinates through
  // opts.onFloor when the caller supplied one. Click vs drag by
  // movement threshold; wheel zoom and drag pan keep the fixed angle.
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

  // Walk-target marker (desktop click-to-walk): the focus ring
  // reused as the destination marker for a walk the viewer started.
  // A floor tap in walk mode drops it at the clicked spot, and the
  // app refines it to the server's clamped destination when the
  // walk_started ack arrives (showWalkMarker in the view API). It
  // pulses with the ring's normal animation and fades out when
  // the server ends the walk (walk_arrived -> clearWalkMarker);
  // the hold deadline is the backstop
  // (short for the optimistic click marker, long for the acked one)
  // so it can never pulse forever. While walkMark is set the ring
  // is a walk marker; a focus-mode floor tap clears it back to a
  // plain focus ring.
  let walkMark = null; // {x, z, name, t0, holdMs, fade}
  function showWalkMark(wx, wz, name, holdMs) {
    focusRing.position.set(wx, 0.03, wz);
    focusRing.visible = true;
    walkMark = { x: wx, z: wz, name: name || null, t0: performance.now(), holdMs, fade: 0 };
  }
  function showWalkMarker(serverX, serverY) {
    const w = gardenToWorld(serverX, serverY);
    showWalkMark(w.x, w.z, selfName(), 20000);
  }
  // The server says the walk has ended: fade the ring now.
  function clearWalkMarker() {
    if (walkMark) walkMark.done = true;
  }
  function walkMarkFade() {
    return walkMark ? 1 - walkMark.fade : 1;
  }
  function updateWalkMark(dt) {
    if (!walkMark) return;
    if (!focusRing.visible) { walkMark = null; return; }
    // The walk's own lifecycle governs the clear, not proximity:
    // the server sends walk_arrived the moment the walk ends (the
    // muse reached the point, stopped at the pathfinding snap -
    // which can sit well beyond any proximity radius from the
    // ring - or was superseded), and the app calls
    // clearWalkMarker. The hold deadline stays as backstop only.
    let done = walkMark.done || performance.now() - walkMark.t0 > walkMark.holdMs;
    if (!done) return;
    walkMark.fade = Math.min(1, walkMark.fade + dt / 0.3);
    if (REDUCED_MOTION) focusRing.material.opacity = 0.85 * (1 - walkMark.fade);
    if (walkMark.fade >= 1) {
      focusRing.visible = false;
      focusRing.material.opacity = 0.85;
      focusRing.scale.set(1, 1, 1);
      walkMark = null;
    }
  }

  const ZMAX = 3;
  function clampCam() {
    camZoom = Math.min(ZMAX, Math.max(1, camZoom));
    if (camZoom <= 1.001 && !focusGoal && camYaw === 0) {
      camTarget.set(0, 0, -0.2);
      updateCamera();
      return;
    }
    camTarget.x = Math.max(-16, Math.min(16, camTarget.x));
    camTarget.z = Math.max(-10.5, Math.min(10.5, camTarget.z));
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
      projV.set(av.group.position.x, MUSE_ANCHOR_Y, av.group.position.z).project(camera);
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
    const w = gardenToWorld(serverX, serverY);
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
  // --- Seat system (server seat registry, 2026-12-30) ------------
  // The server owns the seats: setSeats() receives the room's list
  // (id, x, y, face, table, occupiedBy) from the state payload, and
  // every seat gets an invisible hit disc on the seat top. Hovering
  // a seat draws the placement ring on it - accent for a free seat,
  // muted for an occupied one. Tapping a free seat asks the app
  // (onSeatTap): in walk mode the app sends the sit action for the
  // viewer's muse; otherwise the tap falls through to the normal
  // floor handling. A seated muse renders on its seat: the base is
  // lifted by the rig's sit blend and it turns to the seat's face
  // direction.
  const SEAT_LIFT_Y = 0.35; // world units the seated base rises
  const seatById = new Map();
  const seatHitMeshes = [];
  const seatGroup = new THREE.Group();
  scene.add(seatGroup);
  const seatDiscGeo = new THREE.CircleGeometry(0.46, 20);
  const seatDiscMat = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false });
  const seatRing = new THREE.Mesh(
    new THREE.RingGeometry(0.34, 0.46, 32),
    new THREE.MeshBasicMaterial({ color: 0xc2704e, transparent: true, opacity: 0.9, side: THREE.DoubleSide })
  );
  seatRing.rotation.x = -Math.PI / 2;
  seatRing.visible = false;
  scene.add(seatRing);
  function setSeats(list) {
    seatById.clear();
    for (const mesh of seatHitMeshes) seatGroup.remove(mesh);
    seatHitMeshes.length = 0;
    for (const s of list || []) {
      seatById.set(s.id, s);
      const w = gardenToWorld(s.x, s.y);
      const disc = new THREE.Mesh(seatDiscGeo, seatDiscMat);
      disc.rotation.x = -Math.PI / 2;
      disc.position.set(w.x, 0.55, w.z);
      disc.userData.seatId = s.id;
      seatGroup.add(disc);
      seatHitMeshes.push(disc);
    }
  }
  function seatAt(clientX, clientY) {
    if (!seatHitMeshes.length) return null;
    const r = renderer.domElement.getBoundingClientRect();
    pointerNdc.set(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1);
    raycaster.setFromCamera(pointerNdc, camera);
    const hits = raycaster.intersectObjects(seatHitMeshes, false);
    return hits.length ? seatById.get(hits[0].object.userData.seatId) || null : null;
  }
  function showSeatHover(seat) {
    if (!seat) { seatRing.visible = false; return; }
    const w = gardenToWorld(seat.x, seat.y);
    seatRing.position.set(w.x, 0.58, w.z);
    seatRing.material.color.set(seat.occupiedBy ? 0x8a8d90 : 0xc2704e);
    seatRing.material.opacity = seat.occupiedBy ? 0.45 : 0.9;
    seatRing.visible = true;
  }
  // Ease a seated, still muse around to its seat's facing. Server
  // face is degrees (0 = east, 90 = south); the rig's yaw for that
  // heading is atan2(cos, sin).
  function faceSeat(av, dt) {
    const seat = seatById.get(av.sitting);
    if (!seat) return;
    const f = (seat.face * Math.PI) / 180;
    const targetYaw = Math.atan2(Math.cos(f), Math.sin(f));
    let d = targetYaw - av.yaw;
    while (d > Math.PI) d -= Math.PI * 2;
    while (d < -Math.PI) d += Math.PI * 2;
    av.yaw += d * (1 - Math.exp(-dt * 8));
    av.group.rotation.y = av.yaw;
  }

  function handleTap(x, y) {
    const hit = castAt(x, y);
    if (hit && hit.kind === "agent") { onAgentClick(hit.name); return; }
    const seat = seatAt(x, y);
    if (seat) {
      if (!seat.occupiedBy && onSeatTap(seat)) { onBackgroundTap(); return; }
      if (seat.occupiedBy) { onBackgroundTap(); return; }
      // Free seat in focus mode: fall through - the tap is a
      // normal camera-focus tap on the spot under it.
    }
    if (hit) {
      if (hit.kind === "floor") {
        // Desktop click-to-walk: in walk mode the app walks the
        // viewer's muse to this spot instead - no camera glide;
        // the ring becomes the walk destination marker.
        if (!walkTap()) {
          walkMark = null;
          focusRing.position.set(hit.world.x, 0.03, hit.world.z);
          focusRing.visible = true;
          focusOn(hit.x, hit.y, 1.9);
        } else {
          // Walk mode: still no camera glide, but the click gets
          // its circle - the ring marks the walk destination (the
          // app refines it to the clamped destination when the
          // walk_started ack arrives).
          showWalkMark(hit.world.x, hit.world.z, selfName(), 2600);
        }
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
      const seat = seatAt(x, y);
      showSeatHover(seat);
      renderer.domElement.style.cursor = castAt(x, y) || (seat && !seat.occupiedBy) ? "pointer" : "";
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
    updateWalkMark(dt);
    updateConvoRings();
    timeAcc += dt;
    if (timeAcc >= 1) {
      timeAcc = 0;
      applySceneTime();
    }
    if (!REDUCED_MOTION) {
      const fl = 0.9 + 0.06 * Math.sin(t * 2.1) + 0.04 * Math.sin(t * 5.7);
      for (const pl of glowLights) pl.intensity = poolBase * fl;
      if (focusRing.visible) {
        const pr = (performance.now() / 1200) % 1;
        focusRing.material.opacity = (0.45 + 0.4 * (1 - pr)) * walkMarkFade();
        const rs = 1 + pr * 0.35;
        focusRing.scale.set(rs, rs, 1);
      }
      // Water, moving gently: the shared water texture scrolls
      // (stream + pond sheen), the falls pour, the flow dots ride
      // the stream's curve, and the koi circle their pond.
      waterTex.offset.set((t * 0.008) % 1, (t * 0.005) % 1);
      fallsTex.offset.y = -((t * 0.55) % 1);
      for (const fd of flowDots) {
        const u = (fd.off + t * 0.021) % 1;
        const p = streamCurve.getPointAt(u);
        fd.mesh.position.set(p.x, 0.085, p.z);
        const tan = streamCurve.getTangentAt(u);
        fd.mesh.rotation.z = Math.atan2(-tan.z, tan.x);
        fd.mesh.material.opacity = 0.55 * Math.sin(Math.PI * Math.min(1, u * 1.15));
      }
      for (const k of koiList) {
        const a = k.ph + t * k.spd;
        k.mesh.position.x = Math.cos(a) * k.rx;
        k.mesh.position.z = Math.sin(a) * k.rz;
        // Head along the velocity: v = (-sin a * rx, cos a * rz) * spd,
        // and local +x maps to (cos yaw, -sin yaw) in world (x, z).
        k.mesh.rotation.y = Math.atan2(-Math.cos(a) * k.rz * k.spd, -Math.sin(a) * k.rx * k.spd);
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
    setSeats,
    // The scene takes its colors from the time of day alone; the UI
    // theme switcher restyles page chrome only. No-op for API parity
    // with the Cafe, Tokyo and Lobby views.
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
    showWalkMarker,
    clearWalkMarker,
    get agentCount() {
      return avatars.size;
    },
  };
}
