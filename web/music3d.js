// music3d.js - isometric 3D music room view (Three.js, vendored).
// A listening lounge / small club: a low stage with a grand piano and
// microphone stands against a plum curtain, vinyl record shelves, a
// listening station with headphones on stands, speaker stacks, cozy
// booths, and a record-player console. Fixed dollhouse camera,
// procedural furniture, little Muse avatar characters - the same
// pattern and quality bar as plaza3d.js (the Cafe) and lobby3d.js
// (the Lobby). Server world (1000x620, y-down) maps to floor units:
// 1 unit = 50px, via plaza3d's serverToWorld. Lighting runs on
// Commons time through plaza3d's plazaTimeOfDay: by day the room is
// soft and warm, after dark the stage lights warm up and the sconce
// pools burn brighter - a small club settling into its evening set.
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

// Listening-lounge palette: deep plum, walnut, brass, warm amber.
// Material colors never change; the scene's light and dark come from
// the time of day alone (the UI theme switcher restyles page chrome
// only, never the 3D scene).
const PALETTE = {
  bg: 0xe9dcc4,
  floor: 0x6b4a2e, wall: 0x5d4453, wallDeep: 0x4a3342,
  trim: 0xc9a24a, walnut: 0x4a3220, walnutDark: 0x2e2013,
  plum: 0x6e3a56, plumDeep: 0x532a42, plumSoft: 0x8a5570,
  rug: 0x5c2e46, black: 0x17141a, cream: 0xf3e8d2,
};

const COMMONS_TZ = "America/Los_Angeles";
const COMMONS_FMT = new Intl.DateTimeFormat("en-US", {
  timeZone: COMMONS_TZ, hourCycle: "h23",
  hour: "2-digit", minute: "2-digit", second: "2-digit",
});

export function createMusicView(container, opts = {}) {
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
    return Math.max(23.5 / 2 / tanH, 16.5 / 2 / tanV) * 1.03;
  }

  // Lights: hemisphere + ambient fill, the sun/moon directional, warm
  // sconce pools along the walls, and two amber stage spots. After
  // dark the stage spots and sconces burn brighter (see
  // applySceneTime) while the room's daylight falls away.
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
  const sconces = [];
  for (const [lx, lz] of [[-7.5, -5.4], [7.5, -5.4], [-9.3, 1.5], [9.3, 1.5], [-4, 3.4], [4, 3.4]]) {
    const pl = new THREE.PointLight(0xffc98a, 12, 13, 1.8);
    pl.position.set(lx, 3.3, lz);
    scene.add(pl);
    sconces.push(pl);
  }
  const stageSpots = [];
  for (const [lx, lz] of [[-2.4, -4.6], [2.6, -4.2]]) {
    const pl = new THREE.PointLight(0xffb45e, 10, 11, 1.7);
    pl.position.set(lx, 3.6, lz);
    scene.add(pl);
    stageSpots.push(pl);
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
  let poolBase = 12; // sconce pool intensity from the current sky state
  let stageBase = 10; // stage spot intensity; warms up after dark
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
    // The stage warms up as the room darkens: spots roughly double
    // after dark and their amber glow discs follow.
    stageBase = 9 + 13 * (1 - st.dayFactor);
    if (REDUCED_MOTION) {
      for (const pl of sconces) pl.intensity = poolBase;
      for (const pl of stageSpots) pl.intensity = stageBase;
    }
    // Glow materials are built further down; they exist by the time
    // this is first called (end of construction).
    sconceGlowMat.emissiveIntensity = st.sconceInt;
    stageGlowMat.emissiveIntensity = 0.35 + 0.85 * (1 - st.dayFactor);
    lampGlowMat.emissiveIntensity = 0.8 + 0.6 * (1 - st.dayFactor);
  }

  const room = new THREE.Group();
  scene.add(room);

  const brassMat = std(PALETTE.trim, { roughness: 0.32, metalness: 0.8 });
  const walnutMat = std(PALETTE.walnut, { roughness: 0.78 });
  const walnutDarkMat = std(PALETTE.walnutDark, { roughness: 0.8 });
  const plumMat = std(PALETTE.plum, { roughness: 0.95 });
  const plumDeepMat = std(PALETTE.plumDeep, { roughness: 1 });
  const plumSoftMat = std(PALETTE.plumSoft, { roughness: 1 });
  const blackGlossMat = std(PALETTE.black, { roughness: 0.22, metalness: 0.15 });
  const creamMat = std(PALETTE.cream, { roughness: 0.85 });

  // Floor: dark walnut planks from a procedural canvas texture -
  // long boards, per-board tone variation, grain streaks, seams.
  const floorTex = makeCanvas(1024, 640, (c, w, h) => {
    c.fillStyle = "#4a3220";
    c.fillRect(0, 0, w, h);
    let seed = 19;
    const rnd = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    const bh = 64; // board height in px; boards run along x
    for (let by = 0; by < h / bh; by++) {
      let bx = -Math.floor(rnd() * 200);
      while (bx < w) {
        const bw = 260 + rnd() * 260;
        const v = rnd() * 16 - 8;
        c.fillStyle = `rgb(${106 + v},${74 + v * 0.8},${44 + v * 0.6})`;
        c.fillRect(bx + 2, by * bh + 2, bw - 4, bh - 4);
        // Grain streaks along the board.
        for (let s = 0; s < 9; s++) {
          const gy = by * bh + 6 + rnd() * (bh - 12);
          c.strokeStyle = `rgba(46,29,15,${0.1 + rnd() * 0.14})`;
          c.lineWidth = 0.8 + rnd() * 1.4;
          c.beginPath();
          c.moveTo(bx + 4, gy);
          c.bezierCurveTo(bx + bw * 0.3, gy + rnd() * 4 - 2, bx + bw * 0.7, gy + rnd() * 4 - 2, bx + bw - 4, gy);
          c.stroke();
        }
        bx += bw;
      }
    }
  });
  floorTex.wrapS = floorTex.wrapT = THREE.RepeatWrapping;
  floorTex.repeat.set(2, 1.25);
  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(ROOM_W, ROOM_H),
    std(PALETTE.floor, { map: floorTex, roughness: 0.6 })
  );
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;
  room.add(floor);
  // Ground skirt under the dollhouse cutout.
  const skirt = box(ROOM_W + 3, 0.8, ROOM_H + 3, std(0x3a2a20), 0, -0.42, 0, false);
  skirt.receiveShadow = true;
  room.add(skirt);

  // Central rug: deep plum field, brass border, and a musical-note
  // motif drawn as geometry on the canvas (note head + stem + flag),
  // ringed around the border and scattered lightly in the field.
  const rugTex = makeCanvas(640, 400, (c, w, h) => {
    c.fillStyle = "#5c2e46";
    c.fillRect(0, 0, w, h);
    let seed = 53;
    const rnd = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    // Woven speckle.
    for (let s = 0; s < 5200; s++) {
      c.fillStyle = rnd() > 0.5 ? "rgba(30,14,24,.12)" : "rgba(214,164,190,.07)";
      c.fillRect(rnd() * w, rnd() * h, 1.6, 1.6);
    }
    function note(x, y, s, col) {
      c.fillStyle = col;
      c.strokeStyle = col;
      c.beginPath();
      c.ellipse(x, y, 7 * s, 5 * s, -0.35, 0, 7);
      c.fill();
      c.lineWidth = 2.2 * s;
      c.beginPath();
      c.moveTo(x + 6.4 * s, y - 1 * s);
      c.lineTo(x + 6.4 * s, y - 21 * s);
      c.stroke();
      c.beginPath();
      c.moveTo(x + 6.4 * s, y - 21 * s);
      c.quadraticCurveTo(x + 15 * s, y - 17 * s, x + 13.5 * s, y - 8 * s);
      c.quadraticCurveTo(x + 11 * s, y - 13 * s, x + 6.4 * s, y - 14 * s);
      c.fill();
    }
    // Note ring just inside the border.
    for (let x = 52; x < w - 30; x += 58) {
      note(x, 52, 0.8, "rgba(201,162,74,.55)");
      note(x, h - 30, 0.8, "rgba(201,162,74,.55)");
    }
    for (let y = 82; y < h - 60; y += 58) {
      note(30, y, 0.8, "rgba(201,162,74,.55)");
      note(w - 52, y, 0.8, "rgba(201,162,74,.55)");
    }
    // A few quieter notes in the field.
    note(w * 0.3, h * 0.42, 1.1, "rgba(232,196,150,.20)");
    note(w * 0.62, h * 0.6, 1.1, "rgba(232,196,150,.20)");
    note(w * 0.48, h * 0.3, 0.9, "rgba(232,196,150,.16)");
    c.strokeStyle = "#c9a24a";
    c.lineWidth = 7;
    c.strokeRect(13, 13, w - 26, h - 26);
    c.strokeStyle = "rgba(243,232,210,.45)";
    c.lineWidth = 2.5;
    c.strokeRect(30, 30, w - 60, h - 60);
  });
  const rug = new THREE.Mesh(
    new THREE.PlaneGeometry(10.5, 6.4),
    std(PALETTE.rug, { map: rugTex, roughness: 1 })
  );
  rug.rotation.x = -Math.PI / 2;
  rug.position.set(0, 0.01, 1.15);
  rug.receiveShadow = true;
  room.add(rug);

  // Walls: deep plum plaster, walnut wainscot, brass cap trim. Tall
  // back and sides, low dollhouse curb at the front.
  const plasterTex = makeCanvas(512, 512, (c, w, h) => {
    c.fillStyle = "#f2e9ec";
    c.fillRect(0, 0, w, h);
    let seed = 37;
    const rnd = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    for (let i = 0; i < 80; i++) {
      const x = rnd() * w, y = rnd() * h, r = 30 + rnd() * 90;
      const grad = c.createRadialGradient(x, y, 0, x, y, r);
      const tone = rnd() > 0.5 ? "198,170,186" : "255,250,246";
      grad.addColorStop(0, `rgba(${tone},.10)`);
      grad.addColorStop(1, `rgba(${tone},0)`);
      c.fillStyle = grad;
      c.beginPath(); c.arc(x, y, r, 0, 7); c.fill();
    }
    for (let s = 0; s < 2200; s++) {
      c.fillStyle = rnd() > 0.5 ? "rgba(90,60,80,.05)" : "rgba(255,255,255,.06)";
      c.fillRect(rnd() * w, rnd() * h, 1.5, 1.5);
    }
  });
  plasterTex.wrapS = plasterTex.wrapT = THREE.RepeatWrapping;
  plasterTex.repeat.set(3, 1);
  const wallMat = std(PALETTE.wall, { map: plasterTex, roughness: 0.95 });
  const wallDeepMat = std(PALETTE.wallDeep, { map: plasterTex, roughness: 0.95 });
  room.add(box(ROOM_W + 2 * WALL_T, WALL_H, WALL_T, wallDeepMat, 0, WALL_H / 2, -HZ - WALL_T / 2));
  room.add(box(WALL_T, WALL_H, ROOM_H, wallMat, -HX - WALL_T / 2, WALL_H / 2, 0));
  room.add(box(WALL_T, WALL_H, ROOM_H, wallMat, HX + WALL_T / 2, WALL_H / 2, 0));
  room.add(box(ROOM_W + 2 * WALL_T, 0.9, WALL_T, wallMat, 0, 0.45, HZ + WALL_T / 2));
  // Brass cap trim + walnut wainscot rail and baseboards.
  room.add(box(ROOM_W + 2 * WALL_T, 0.16, WALL_T + 0.14, brassMat, 0, WALL_H + 0.08, -HZ - WALL_T / 2));
  room.add(box(WALL_T + 0.14, 0.16, ROOM_H, brassMat, -HX - WALL_T / 2, WALL_H + 0.08, 0));
  room.add(box(WALL_T + 0.14, 0.16, ROOM_H, brassMat, HX + WALL_T / 2, WALL_H + 0.08, 0));
  room.add(box(ROOM_W + 2 * WALL_T, 0.2, WALL_T + 0.1, walnutMat, 0, 1.02, HZ + WALL_T / 2));
  for (const wz of [-HZ + 0.06, null]) {
    if (wz !== null) room.add(box(ROOM_W, 1.0, 0.08, walnutMat, 0, 0.5, wz, false));
  }
  room.add(box(ROOM_W, 0.09, 0.1, brassMat, 0, 1.04, -HZ + 0.06, false));
  room.add(box(0.08, 1.0, ROOM_H, walnutMat, -HX + 0.06, 0.5, 0, false));
  room.add(box(0.08, 1.0, ROOM_H, walnutMat, HX - 0.06, 0.5, 0, false));
  room.add(box(0.1, 0.09, ROOM_H, brassMat, -HX + 0.06, 1.04, 0, false));
  room.add(box(0.1, 0.09, ROOM_H, brassMat, HX - 0.06, 1.04, 0, false));

  // Sconce glows: small amber orbs on brass stems (the light itself
  // comes from the point lights above; no hanging fixtures).
  const sconceGlowMat = new THREE.MeshStandardMaterial({
    color: 0xffd9a0, emissive: 0xffb35c, emissiveIntensity: 1.2, roughness: 0.6,
  });
  function sconce(x, y, z, rotY = 0) {
    const g = new THREE.Group();
    const stem = cyl(0.025, 0.025, 0.3, brassMat, 0, 0, 0.12, 8);
    stem.rotation.x = Math.PI / 2;
    g.add(stem);
    const orb = new THREE.Mesh(new THREE.SphereGeometry(0.11, 12, 12), sconceGlowMat);
    orb.position.set(0, 0.05, 0.3);
    g.add(orb);
    g.position.set(x, y, z);
    g.rotation.y = rotY;
    room.add(g);
  }
  sconce(-7.5, 3.3, -HZ + 0.05);
  sconce(0, 3.3, -HZ + 0.05);
  sconce(7.5, 3.3, -HZ + 0.05);
  sconce(-HX + 0.05, 3.3, 1.5, Math.PI / 2);
  sconce(HX - 0.05, 3.3, 1.5, -Math.PI / 2);

  // Soft radial glow texture, reused for stage light pools and the
  // warm spill under the booth lamps.
  const glowTex = makeCanvas(128, 128, (c, w, h) => {
    const g = c.createRadialGradient(64, 64, 4, 64, 64, 62);
    g.addColorStop(0, "rgba(255,196,120,0.85)");
    g.addColorStop(0.55, "rgba(255,180,94,0.32)");
    g.addColorStop(1, "rgba(255,180,94,0)");
    c.fillStyle = g;
    c.fillRect(0, 0, w, h);
  });
  function glowPool(x, y, z, size, opacity) {
    const m = new THREE.Mesh(
      new THREE.PlaneGeometry(size, size),
      new THREE.MeshBasicMaterial({ map: glowTex, transparent: true, opacity, depthWrite: false })
    );
    m.rotation.x = -Math.PI / 2;
    m.position.set(x, y, z);
    room.add(m);
    return m;
  }

  // --- The stage -------------------------------------------------------
  // A low walnut stage across the back of the room, a folded plum
  // curtain behind it, and a brass proscenium frame. Stage top at
  // y = STAGE_H; everything on stage is built on that datum.
  const STAGE_H = 0.48;
  const stage = new THREE.Group();
  stage.add(box(11.6, STAGE_H, 3.3, walnutMat, 0, STAGE_H / 2, 0));
  stage.add(box(11.8, 0.07, 3.5, walnutDarkMat, 0, STAGE_H + 0.03, 0));
  // Brass nosing strip along the stage lip.
  stage.add(box(11.8, 0.05, 0.06, brassMat, 0, STAGE_H - 0.02, 1.72, false));
  // Two shallow steps up at the stage's left end.
  stage.add(box(1.1, 0.16, 0.8, walnutMat, -6.35, 0.08, 1.15));
  stage.add(box(1.1, 0.32, 0.8, walnutMat, -6.35, 0.16, 0.55));
  stage.position.set(0, 0, -4.5);
  room.add(stage);
  // Curtain: vertical folds (squashed cylinders alternating two plum
  // tones) across the back wall behind the stage, with a swagged
  // valance row along the top.
  const curtainMats = [plumDeepMat, std(0x603049, { roughness: 1 })];
  const foldGeo = new THREE.CylinderGeometry(0.21, 0.21, WALL_H - 0.7, 10);
  for (let i = 0; i < 29; i++) {
    const fold = new THREE.Mesh(foldGeo, curtainMats[i % 2]);
    fold.scale.z = 0.45;
    fold.position.set(-5.9 + i * 0.42, (WALL_H - 0.7) / 2 + 0.35, -HZ + 0.22);
    fold.castShadow = true;
    fold.receiveShadow = true;
    room.add(fold);
  }
  const valanceGeo = new THREE.SphereGeometry(0.3, 10, 8);
  for (let i = 0; i < 15; i++) {
    const swag = new THREE.Mesh(valanceGeo, curtainMats[i % 2]);
    swag.scale.set(1.35, 0.75, 0.5);
    swag.position.set(-5.9 + i * 0.84, WALL_H - 0.55, -HZ + 0.26);
    swag.castShadow = true;
    room.add(swag);
  }
  room.add(box(12.6, 0.14, 0.2, brassMat, 0, WALL_H - 0.18, -HZ + 0.24, false));
  // Proscenium: brass-trimmed walnut columns flanking the stage.
  for (const side of [-1, 1]) {
    room.add(box(0.5, 3.9, 0.5, walnutMat, side * 6.15, 1.95, -HZ + 0.35));
    room.add(box(0.62, 0.16, 0.62, brassMat, side * 6.15, 3.95, -HZ + 0.35, false));
    room.add(box(0.62, 0.3, 0.62, walnutDarkMat, side * 6.15, 0.15, -HZ + 0.35, false));
  }
  room.add(box(12.8, 0.42, 0.5, walnutMat, 0, 4.12, -HZ + 0.35));
  room.add(box(12.8, 0.08, 0.56, brassMat, 0, 3.9, -HZ + 0.35, false));

  // Brass musical notes floating above the stage - the room's motif
  // in geometry: flattened sphere note heads, thin stems, small flags.
  // A single note and an eighth-note pair, hung at three spots.
  function musicNote(mat, s = 1) {
    const g = new THREE.Group();
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.11, 12, 10), mat);
    head.scale.set(1.25, 0.85, 0.6);
    head.rotation.z = -0.3;
    g.add(head);
    g.add(box(0.035, 0.52, 0.035, mat, 0.125, 0.28, 0, false));
    const flag = box(0.2, 0.09, 0.03, mat, 0.21, 0.5, 0, false);
    flag.rotation.z = 0.5;
    g.add(flag);
    g.scale.setScalar(s);
    return g;
  }
  function musicNotePair(mat, s = 1) {
    const g = new THREE.Group();
    const a = musicNote(mat, 1);
    a.position.set(-0.22, 0, 0);
    const b = musicNote(mat, 1);
    b.position.set(0.22, 0.1, 0);
    g.add(a, b);
    const beam = box(0.56, 0.07, 0.035, mat, 0, 0.56, 0, false);
    beam.rotation.z = 0.18;
    g.add(beam);
    g.scale.setScalar(s);
    return g;
  }
  const stageNotes = new THREE.Group();
  const noteA = musicNotePair(brassMat, 1.15);
  noteA.position.set(-3.4, 3.15, -HZ + 0.55);
  const noteB = musicNote(brassMat, 1.3);
  noteB.position.set(0, 3.35, -HZ + 0.55);
  const noteC = musicNotePair(brassMat, 1.15);
  noteC.position.set(3.4, 3.15, -HZ + 0.55);
  stageNotes.add(noteA, noteB, noteC);
  room.add(stageNotes);
  // Warm pools where the stage spots land.
  glowPool(-2.4, STAGE_H + 0.075, -4.6, 3.6, 0.5);
  glowPool(2.6, STAGE_H + 0.075, -4.2, 3.2, 0.45);
  // Emissive amber wash discs high on the proscenium beam - the
  // visible source of the stage glow, brightening after dark.
  const stageGlowMat = new THREE.MeshStandardMaterial({
    color: 0xffc98a, emissive: 0xff9a3e, emissiveIntensity: 0.6, roughness: 0.6,
  });
  for (const sx of [-2.4, 2.6]) {
    const disc = new THREE.Mesh(new THREE.SphereGeometry(0.09, 10, 10), stageGlowMat);
    disc.position.set(sx, 3.82, -HZ + 0.62);
    room.add(disc);
    room.add(cyl(0.03, 0.03, 0.22, walnutDarkMat, sx, 3.95, -HZ + 0.5, 6));
  }

  // --- Grand piano -----------------------------------------------------
  // Black gloss body from an extruded plan-view shape (straight spine,
  // curved bentside), a propped lid, three tapered legs with brass
  // casters, a pedal lyre, and a keyboard with a canvas key texture.
  const keyTex = makeCanvas(512, 64, (c, w, h) => {
    c.fillStyle = "#f7f2e4";
    c.fillRect(0, 0, w, h);
    const kw = w / 36;
    c.fillStyle = "rgba(120,110,90,.5)";
    for (let i = 1; i < 36; i++) c.fillRect(i * kw - 0.5, 0, 1, h);
    c.fillStyle = "#17141a";
    // Black keys in the repeating 2-3 pattern.
    const pattern = [1, 1, 0, 1, 1, 1, 0];
    for (let oct = 0; oct < 5; oct++) {
      for (let k = 0; k < 7; k++) {
        if (!pattern[k]) continue;
        const x = (oct * 7 + k + 1) * kw;
        if (x > w - kw) break;
        c.fillRect(x - kw * 0.3, 0, kw * 0.6, h * 0.62);
      }
    }
  });
  function grandPiano(x, z, rotY) {
    const g = new THREE.Group();
    // Plan-view outline: keyboard front at local z = +0.55, spine
    // along the left, bentside curving in to the tail.
    const shape = new THREE.Shape();
    shape.moveTo(-0.75, 0.55);
    shape.lineTo(0.75, 0.55);
    shape.lineTo(0.75, -0.5);
    shape.bezierCurveTo(0.75, -1.05, 0.35, -1.35, -0.25, -1.5);
    shape.bezierCurveTo(-0.55, -1.58, -0.75, -1.45, -0.75, -1.1);
    shape.lineTo(-0.75, 0.55);
    const bodyGeo = new THREE.ExtrudeGeometry(shape, {
      depth: 0.34, bevelEnabled: true, bevelThickness: 0.03, bevelSize: 0.03, bevelSegments: 2,
    });
    const body = new THREE.Mesh(bodyGeo, blackGlossMat);
    body.rotation.x = Math.PI / 2;
    body.position.y = 1.02;
    body.castShadow = true;
    body.receiveShadow = true;
    g.add(body);
    // Lid: the same outline, thinner, hinged open along the spine and
    // held by a prop stick.
    const lid = new THREE.Mesh(
      new THREE.ExtrudeGeometry(shape, { depth: 0.045, bevelEnabled: false }),
      blackGlossMat
    );
    lid.rotation.x = Math.PI / 2;
    lid.rotation.y = 0; // hinge faked by position + tilt below
    const lidPivot = new THREE.Group();
    lidPivot.position.set(-0.75, 1.06, 0);
    lid.position.set(0.75, 0, 0);
    lid.rotation.x = Math.PI / 2;
    lidPivot.add(lid);
    lidPivot.rotation.z = 0.5; // raised on the spine side
    lid.castShadow = true;
    g.add(lidPivot);
    const prop = cyl(0.02, 0.02, 0.85, walnutMat, 0.42, 1.35, -0.5, 6);
    prop.rotation.z = -0.45;
    g.add(prop);
    // Soundboard glimpse under the raised lid.
    const board = new THREE.Mesh(new THREE.ShapeGeometry(shape), std(0xc9a24a, { roughness: 0.5, metalness: 0.4 }));
    board.rotation.x = Math.PI / 2;
    board.position.y = 1.0;
    board.scale.set(0.94, 0.94, 1);
    g.add(board);
    // Keyboard block + keys + fallboard.
    g.add(box(1.44, 0.09, 0.34, blackGlossMat, 0, 0.94, 0.68));
    const keys = new THREE.Mesh(
      new THREE.PlaneGeometry(1.36, 0.26),
      std(0xffffff, { map: keyTex, roughness: 0.35 })
    );
    keys.rotation.x = -Math.PI / 2;
    keys.position.set(0, 0.99, 0.7);
    g.add(keys);
    g.add(box(1.44, 0.16, 0.05, blackGlossMat, 0, 1.06, 0.53));
    // Music desk: a thin tilted ledge with a cream score sheet.
    const desk = box(0.62, 0.4, 0.03, blackGlossMat, 0, 1.22, 0.32, false);
    desk.rotation.x = -0.35;
    g.add(desk);
    const score = new THREE.Mesh(new THREE.PlaneGeometry(0.5, 0.32), creamMat);
    score.position.set(0, 1.23, 0.345);
    score.rotation.x = -0.35;
    g.add(score);
    // Three legs with brass casters + pedal lyre.
    for (const [lx, lz] of [[-0.62, 0.42], [0.62, 0.42], [-0.35, -1.15]]) {
      g.add(cyl(0.055, 0.04, 0.68, blackGlossMat, lx, 0.36, lz, 10));
      const caster = new THREE.Mesh(new THREE.SphereGeometry(0.05, 8, 8), brassMat);
      caster.position.set(lx, 0.05, lz);
      g.add(caster);
    }
    g.add(box(0.3, 0.06, 0.1, brassMat, 0, 0.1, 0.35, false));
    g.add(box(0.05, 0.3, 0.05, blackGlossMat, -0.08, 0.28, 0.35, false));
    g.add(box(0.05, 0.3, 0.05, blackGlossMat, 0.08, 0.28, 0.35, false));
    // Bench: walnut legs, plum cushion, at playing distance.
    const bench = new THREE.Group();
    bench.add(box(0.95, 0.11, 0.36, plumMat, 0, 0.52, 0));
    bench.add(box(0.9, 0.05, 0.32, walnutDarkMat, 0, 0.45, 0, false));
    for (const [lx, lz] of [[-0.4, -0.12], [0.4, -0.12], [-0.4, 0.12], [0.4, 0.12]]) {
      bench.add(cyl(0.03, 0.03, 0.44, walnutMat, lx, 0.22, lz, 6));
    }
    bench.position.set(0, 0, 1.25);
    g.add(bench);
    g.position.set(x, STAGE_H + 0.07, z);
    g.rotation.y = rotY;
    g.scale.setScalar(0.92);
    room.add(g);
    return g;
  }
  grandPiano(-2.3, -4.9, 0.55);

  // Microphone stand: heavy round base, slim pole, angled boom, and a
  // capsule mic with a brass grille band.
  function micStand(x, z, rotY, boomTilt = -0.5) {
    const g = new THREE.Group();
    g.add(cyl(0.17, 0.19, 0.04, blackGlossMat, 0, 0.02, 0, 14));
    g.add(cyl(0.022, 0.022, 1.45, blackGlossMat, 0, 0.75, 0, 8));
    const boomPivot = new THREE.Group();
    boomPivot.position.set(0, 1.42, 0);
    const boom = cyl(0.016, 0.016, 0.85, blackGlossMat, 0, 0.4, 0, 8);
    boomPivot.add(boom);
    const mic = cyl(0.05, 0.06, 0.24, blackGlossMat, 0, 0.88, 0, 10);
    boomPivot.add(mic);
    const grille = cyl(0.062, 0.062, 0.05, brassMat, 0, 0.8, 0, 10);
    boomPivot.add(grille);
    boomPivot.rotation.x = boomTilt;
    boomPivot.rotation.z = 0.15;
    g.add(boomPivot);
    g.position.set(x, STAGE_H + 0.07, z);
    g.rotation.y = rotY;
    room.add(g);
    return g;
  }
  micStand(2.7, -4.1, -0.4);
  micStand(1.15, -5.3, 0.9, -0.95); // over the piano's bentside

  // Music stands on stage: slim pole, tilted desk, cream score.
  function musicStand(x, z, rotY) {
    const g = new THREE.Group();
    const base = cyl(0.16, 0.18, 0.03, blackGlossMat, 0, 0.015, 0, 12);
    g.add(base);
    g.add(cyl(0.018, 0.018, 1.05, blackGlossMat, 0, 0.55, 0, 8));
    const desk = box(0.52, 0.38, 0.025, blackGlossMat, 0, 1.12, 0.02, false);
    desk.rotation.x = -0.5;
    g.add(desk);
    const score = new THREE.Mesh(new THREE.PlaneGeometry(0.42, 0.3), creamMat);
    score.position.set(0, 1.13, 0.045);
    score.rotation.x = -0.5;
    g.add(score);
    g.add(box(0.52, 0.04, 0.05, blackGlossMat, 0, 0.97, 0.1, false));
    g.position.set(x, STAGE_H + 0.07, z);
    g.rotation.y = rotY;
    room.add(g);
  }
  musicStand(4.15, -4.9, -0.5);
  musicStand(-4.6, -4.3, 0.7);

  // Speaker stacks flanking the stage: two cabinets each, woofer and
  // tweeter cones facing the room, brass trim rings.
  function speakerStack(x, z) {
    const g = new THREE.Group();
    function cabinet(y, w, h, d, wooferR) {
      const cg = new THREE.Group();
      cg.add(box(w, h, d, std(0x241d26, { roughness: 0.85 }), 0, 0, 0));
      const woofer = cyl(wooferR, wooferR, 0.05, std(0x3a3230, { roughness: 0.6 }), 0, -h * 0.12, d / 2 + 0.01, 20);
      woofer.rotation.x = Math.PI / 2;
      cg.add(woofer);
      const ring = new THREE.Mesh(new THREE.TorusGeometry(wooferR + 0.02, 0.018, 8, 24), brassMat);
      ring.position.set(0, -h * 0.12, d / 2 + 0.03);
      cg.add(ring);
      const cone = cyl(wooferR * 0.45, wooferR * 0.7, 0.06, std(0x17141a, { roughness: 0.5 }), 0, -h * 0.12, d / 2 + 0.03, 16);
      cone.rotation.x = Math.PI / 2;
      cg.add(cone);
      const tweeter = cyl(0.07, 0.07, 0.04, std(0x17141a, { roughness: 0.4 }), 0, h * 0.32, d / 2 + 0.01, 12);
      tweeter.rotation.x = Math.PI / 2;
      cg.add(tweeter);
      cg.position.y = y;
      return cg;
    }
    g.add(cabinet(0.55, 1.05, 1.1, 0.85, 0.32));
    g.add(cabinet(1.55, 0.95, 0.9, 0.8, 0.27));
    g.add(cabinet(2.3, 0.7, 0.6, 0.65, 0.16));
    g.position.set(x, 0, z);
    room.add(g);
  }
  speakerStack(-6.9, -5.1);
  speakerStack(6.9, -5.1);

  // --- Vinyl shelves -----------------------------------------------------
  // Walnut shelf units along the left wall: four rows each of record
  // sleeves (thin boxes in muted jewel tones, a few leaning) with the
  // odd black disc slid halfway out.
  const sleeveMats = [
    std(0x8a4a3a), std(0x3a5a6e), std(0xc9a24a), std(0x5c7a4e), std(0x6e3a56),
    std(0xd9c9a8), std(0x2e4a44), std(0xb0764e), std(0x44507a), std(0xe0d6c2),
  ];
  const discMat = std(0x121014, { roughness: 0.35 });
  function vinylShelf(x, z, rotY) {
    const g = new THREE.Group();
    const W = 2.5, H = 2.1, D = 0.4;
    g.add(box(0.07, H, D, walnutMat, -W / 2, H / 2, 0));
    g.add(box(0.07, H, D, walnutMat, W / 2, H / 2, 0));
    g.add(box(W, 0.07, D, walnutMat, 0, H - 0.03, 0));
    g.add(box(W, 0.09, D + 0.04, walnutDarkMat, 0, 0.05, 0));
    g.add(box(W - 0.1, H - 0.2, 0.04, walnutDarkMat, 0, H / 2, -D / 2 + 0.03, false));
    let seed = Math.floor((x + 20) * 37 + (z + 20) * 91);
    const rnd = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    for (let row = 0; row < 4; row++) {
      const shelfY = 0.14 + row * 0.49;
      g.add(box(W - 0.08, 0.05, D - 0.04, walnutMat, 0, shelfY, 0, false));
      let sx = -W / 2 + 0.16;
      while (sx < W / 2 - 0.2) {
        if (rnd() < 0.08) {
          // A disc slid partway out of the row.
          const disc = cyl(0.17, 0.17, 0.018, discMat, sx + 0.1, shelfY + 0.24, 0.14, 24);
          disc.rotation.x = Math.PI / 2;
          disc.rotation.z = 0.2;
          g.add(disc);
          sx += 0.24;
          continue;
        }
        const lean = rnd() < 0.12 ? (rnd() - 0.5) * 0.22 : 0;
        const sleeve = box(0.045, 0.34, 0.33, sleeveMats[Math.floor(rnd() * sleeveMats.length)], sx, shelfY + 0.2, 0, false);
        sleeve.rotation.z = lean;
        g.add(sleeve);
        sx += 0.055 + rnd() * 0.012;
      }
    }
    g.position.set(x, 0, z);
    g.rotation.y = rotY;
    room.add(g);
  }
  vinylShelf(-HX + 0.32, -2.6, Math.PI / 2);
  vinylShelf(-HX + 0.32, 0.05, Math.PI / 2);
  // A low crate of records on the floor by the shelves, sleeves fanned.
  {
    const crate = new THREE.Group();
    crate.add(box(0.85, 0.3, 0.5, walnutMat, 0, 0.15, 0));
    crate.add(box(0.9, 0.06, 0.55, walnutDarkMat, 0, 0.31, 0, false));
    for (let i = 0; i < 7; i++) {
      const s = box(0.04, 0.36, 0.34, sleeveMats[(i * 3) % sleeveMats.length], -0.3 + i * 0.1, 0.42, 0, false);
      s.rotation.z = (i - 3) * 0.05;
      crate.add(s);
    }
    crate.position.set(-8.6, 0, 2.2);
    crate.rotation.y = 0.35;
    room.add(crate);
  }

  // Framed records on the side walls: a black or brass disc in a
  // walnut frame - the club's quiet hall of fame, no names, no logos.
  function framedRecord(x, z, rotY, discMaterial) {
    const g = new THREE.Group();
    g.add(box(0.78, 0.78, 0.05, walnutDarkMat, 0, 0, 0, false));
    g.add(box(0.68, 0.68, 0.055, creamMat, 0, 0, 0.005, false));
    const disc = cyl(0.26, 0.26, 0.02, discMaterial, 0, 0, 0.045, 28);
    disc.rotation.x = Math.PI / 2;
    g.add(disc);
    const label = cyl(0.09, 0.09, 0.025, plumMat, 0, 0, 0.05, 16);
    label.rotation.x = Math.PI / 2;
    g.add(label);
    g.position.set(x, 2.6, z);
    g.rotation.y = rotY;
    room.add(g);
  }
  framedRecord(-HX + 0.1, -4.3, Math.PI / 2, discMat);
  framedRecord(HX - 0.1, -4.3, -Math.PI / 2, brassMat);
  framedRecord(HX - 0.1, 4.6, -Math.PI / 2, discMat);

  // --- Listening station -------------------------------------------------
  // A walnut console along the right wall with three headphone stands,
  // a small stack of records, and stools to sit on while you listen.
  const lampGlowMat = new THREE.MeshStandardMaterial({
    color: 0xffe2b0, emissive: 0xffc06a, emissiveIntensity: 1.0, roughness: 0.5,
  });
  function headphoneStand(x, z) {
    const g = new THREE.Group();
    g.add(cyl(0.11, 0.13, 0.03, walnutDarkMat, 0, 0.015, 0, 12));
    g.add(cyl(0.02, 0.02, 0.52, brassMat, 0, 0.28, 0, 8));
    // Headphones: a band (half torus) with two cushioned ear cups.
    const band = new THREE.Mesh(new THREE.TorusGeometry(0.16, 0.028, 8, 20, Math.PI), blackGlossMat);
    band.position.y = 0.56;
    band.castShadow = true;
    g.add(band);
    for (const side of [-1, 1]) {
      const cup = cyl(0.075, 0.075, 0.06, plumDeepMat, side * 0.16, 0.5, 0, 14);
      cup.rotation.z = Math.PI / 2;
      g.add(cup);
      const pad = cyl(0.055, 0.055, 0.02, blackGlossMat, side * 0.125, 0.5, 0, 12);
      pad.rotation.z = Math.PI / 2;
      g.add(pad);
    }
    g.position.set(x, 1.06, z);
    room.add(g);
    return g;
  }
  {
    const consoleG = new THREE.Group();
    consoleG.add(box(0.65, 0.95, 3.6, walnutMat, 0, 0.48, 0));
    consoleG.add(box(0.8, 0.07, 3.8, walnutDarkMat, 0, 1.0, 0));
    consoleG.add(box(0.7, 0.08, 3.8, walnutDarkMat, 0, 0.04, 0, false));
    // Brass rail along the console's room edge.
    const rail = cyl(0.02, 0.02, 3.5, brassMat, -0.42, 0.82, 0, 8);
    rail.rotation.x = Math.PI / 2;
    consoleG.add(rail);
    consoleG.position.set(HX - 0.45, 0, 0.6);
    room.add(consoleG);
    headphoneStand(HX - 0.45, -0.5);
    headphoneStand(HX - 0.45, 0.6);
    headphoneStand(HX - 0.45, 1.7);
    // A neat stack of sleeves beside the middle stand.
    for (let i = 0; i < 4; i++) {
      const s = box(0.34, 0.03, 0.34, sleeveMats[(i * 2 + 1) % sleeveMats.length], HX - 0.45, 1.05 + i * 0.032, 2.35, false);
      s.rotation.y = (i - 2) * 0.14;
      room.add(s);
    }
    // Stools in front of the console.
    for (const sz of [-0.5, 0.6, 1.7]) {
      const stool = new THREE.Group();
      stool.add(cyl(0.26, 0.26, 0.09, plumMat, 0, 0.52, 0, 16));
      stool.add(cyl(0.05, 0.07, 0.48, walnutDarkMat, 0, 0.24, 0, 10));
      stool.add(cyl(0.2, 0.22, 0.03, walnutDarkMat, 0, 0.02, 0, 12));
      stool.position.set(HX - 1.25, 0, sz);
      room.add(stool);
    }
  }

  // --- Record-player console ---------------------------------------------
  // A low walnut credenza in the front-right of the room: turntable
  // with a spinning vinyl disc (see the frame loop), tonearm, a row of
  // sleeves below the glass-free shelf, and two small bookshelf
  // speakers. The disc mesh is returned so the loop can turn it.
  let turntableDisc = null;
  {
    const g = new THREE.Group();
    g.add(box(2.6, 0.62, 0.95, walnutMat, 0, 0.36, 0));
    g.add(box(2.75, 0.07, 1.05, walnutDarkMat, 0, 0.7, 0));
    for (const [lx, lz] of [[-1.15, -0.35], [1.15, -0.35], [-1.15, 0.35], [1.15, 0.35]]) {
      g.add(box(0.08, 0.1, 0.08, walnutDarkMat, lx, 0.05, lz, false));
    }
    // Sleeves visible in the open shelf under the top.
    for (let i = 0; i < 9; i++) {
      g.add(box(0.04, 0.32, 0.3, sleeveMats[(i * 4 + 2) % sleeveMats.length], -0.95 + i * 0.13, 0.38, 0.28, false));
    }
    g.add(box(0.04, 0.32, 0.3, plumSoftMat, 0.35, 0.38, 0.28, false));
    // Turntable plinth, platter, disc, label, spindle.
    g.add(box(0.95, 0.09, 0.8, blackGlossMat, -0.55, 0.78, 0));
    g.add(cyl(0.31, 0.31, 0.035, std(0x2a2a2e, { roughness: 0.4, metalness: 0.4 }), -0.62, 0.84, 0, 28));
    turntableDisc = cyl(0.29, 0.29, 0.015, discMat, -0.62, 0.865, 0, 32);
    g.add(turntableDisc);
    const discLabel = cyl(0.095, 0.095, 0.02, brassMat, -0.62, 0.87, 0, 20);
    g.add(discLabel);
    turntableDisc.userData.label = discLabel;
    g.add(cyl(0.012, 0.012, 0.05, brassMat, -0.62, 0.89, 0, 6));
    // Tonearm: pivot post, arm angled over the disc, headshell.
    g.add(cyl(0.045, 0.05, 0.1, brassMat, -0.18, 0.86, -0.28, 10));
    const armPivot = new THREE.Group();
    armPivot.position.set(-0.18, 0.92, -0.28);
    const armTube = cyl(0.014, 0.014, 0.62, brassMat, 0, 0, 0.28, 8);
    armTube.rotation.x = Math.PI / 2 - 0.12;
    armPivot.add(armTube);
    armPivot.add(box(0.07, 0.04, 0.14, blackGlossMat, 0, -0.03, 0.56, false));
    armPivot.rotation.y = 0.5;
    g.add(armPivot);
    // Bookshelf speakers on the credenza ends.
    for (const sx of [0.55, 1.05]) {
      const sp = new THREE.Group();
      sp.add(box(0.34, 0.52, 0.3, walnutDarkMat, 0, 0.26, 0));
      const cone = cyl(0.1, 0.1, 0.03, std(0x17141a, { roughness: 0.5 }), 0, 0.2, 0.16, 16);
      cone.rotation.x = Math.PI / 2;
      sp.add(cone);
      const tw = cyl(0.04, 0.04, 0.03, brassMat, 0, 0.4, 0.16, 10);
      tw.rotation.x = Math.PI / 2;
      sp.add(tw);
      sp.position.set(sx, 0.74, 0);
      g.add(sp);
    }
    g.position.set(5.6, 0, 4.35);
    g.rotation.y = Math.PI; // front faces the room's front edge
    room.add(g);
  }

  // --- Booths --------------------------------------------------------------
  // Cozy booths in the two front corners: a high plum channel back, a
  // cushioned bench, a small round walnut table with a glowing lamp,
  // and two low stools opposite. Built facing +z, rotated into place.
  function booth(x, z, rotY) {
    const g = new THREE.Group();
    g.add(box(2.3, 0.42, 0.62, walnutMat, 0, 0.21, -0.55));
    g.add(box(2.24, 0.16, 0.66, plumMat, 0, 0.5, -0.55));
    g.add(box(2.3, 1.15, 0.2, walnutMat, 0, 1.0, -0.88));
    g.add(box(2.2, 0.85, 0.13, plumMat, 0, 1.02, -0.76));
    // Channel seams on the back cushion.
    for (let i = -2; i <= 2; i++) {
      g.add(box(0.035, 0.8, 0.02, plumDeepMat, i * 0.42, 1.02, -0.69, false));
    }
    g.add(box(2.34, 0.07, 0.24, brassMat, 0, 1.6, -0.88, false));
    // Round table + lamp.
    const top = cyl(0.42, 0.42, 0.05, walnutDarkMat, 0, 0.68, 0.25, 20);
    g.add(top);
    g.add(cyl(0.045, 0.06, 0.64, brassMat, 0, 0.34, 0.25, 10));
    g.add(cyl(0.16, 0.19, 0.03, brassMat, 0, 0.02, 0.25, 12));
    const lampShade = cyl(0.09, 0.13, 0.14, lampGlowMat, 0, 0.86, 0.25, 12);
    g.add(lampShade);
    g.add(cyl(0.015, 0.015, 0.16, brassMat, 0, 0.76, 0.25, 6));
    // Two stools opposite the bench.
    for (const sx of [-0.5, 0.5]) {
      g.add(cyl(0.24, 0.24, 0.08, plumSoftMat, sx, 0.5, 1.0, 14));
      g.add(cyl(0.04, 0.06, 0.46, walnutDarkMat, sx, 0.23, 1.0, 8));
    }
    g.position.set(x, 0, z);
    g.rotation.y = rotY;
    room.add(g);
    // Warm spill under the lamp, in room space.
    const wp = new THREE.Vector3(0, 0, 0.25).applyAxisAngle(new THREE.Vector3(0, 1, 0), rotY);
    glowPool(x + wp.x, 0.02, z + wp.z, 1.7, 0.35);
  }
  booth(-8.3, 4.6, Math.PI * 0.78);
  booth(8.3, 4.6, -Math.PI * 0.78);

  // --- Lounge seating ------------------------------------------------------
  // Low plum armchairs in pairs around small walnut side tables on the
  // central rug - the listening lounge's open floor.
  function loungeChair(x, z, rotY) {
    const g = new THREE.Group();
    g.add(box(0.82, 0.22, 0.72, walnutMat, 0, 0.3, 0));
    g.add(box(0.74, 0.14, 0.64, plumMat, 0, 0.47, 0.02));
    const back = box(0.82, 0.72, 0.18, walnutMat, 0, 0.72, -0.32);
    back.rotation.x = -0.13;
    g.add(back);
    const backCushion = box(0.7, 0.55, 0.12, plumMat, 0, 0.74, -0.26);
    backCushion.rotation.x = -0.13;
    g.add(backCushion);
    for (const side of [-1, 1]) {
      g.add(box(0.14, 0.3, 0.66, walnutMat, side * 0.4, 0.56, 0));
      g.add(box(0.16, 0.07, 0.68, walnutDarkMat, side * 0.4, 0.74, 0, false));
      g.add(cyl(0.03, 0.025, 0.2, walnutDarkMat, side * 0.34, 0.1, 0.28, 6));
      g.add(cyl(0.03, 0.025, 0.2, walnutDarkMat, side * 0.34, 0.1, -0.28, 6));
    }
    g.position.set(x, 0, z);
    g.rotation.y = rotY;
    room.add(g);
  }
  function sideTable(x, z, withLamp) {
    const g = new THREE.Group();
    g.add(cyl(0.34, 0.34, 0.05, walnutDarkMat, 0, 0.56, 0, 18));
    g.add(cyl(0.04, 0.05, 0.52, walnutMat, 0, 0.28, 0, 8));
    g.add(cyl(0.2, 0.22, 0.03, walnutDarkMat, 0, 0.02, 0, 12));
    if (withLamp) {
      g.add(cyl(0.015, 0.015, 0.3, brassMat, 0, 0.74, 0, 6));
      g.add(cyl(0.08, 0.12, 0.13, lampGlowMat, 0, 0.95, 0, 12));
    } else {
      // A small stack of records resting on the table.
      const s1 = box(0.3, 0.025, 0.3, sleeveMats[3], 0, 0.6, 0, false);
      s1.rotation.y = 0.3;
      g.add(s1);
      const s2 = box(0.3, 0.025, 0.3, sleeveMats[7], 0, 0.63, 0, false);
      s2.rotation.y = -0.15;
      g.add(s2);
    }
    g.position.set(x, 0, z);
    room.add(g);
  }
  loungeChair(-3.4, 0.7, Math.PI * 0.55);
  loungeChair(-1.7, 1.9, Math.PI * 0.3);
  sideTable(-2.9, 1.9, true);
  loungeChair(3.4, 0.7, -Math.PI * 0.55);
  loungeChair(1.7, 1.9, -Math.PI * 0.3);
  sideTable(2.9, 1.9, false);
  loungeChair(-0.9, -1.3, Math.PI * 0.95);
  loungeChair(0.9, -1.3, -Math.PI * 0.95);
  sideTable(0, -0.6, true);
  // A potted plant softening the front-left corner, club-green against
  // the plum.
  {
    const g = new THREE.Group();
    g.add(cyl(0.3, 0.23, 0.5, std(0x74502e, { roughness: 0.9 }), 0, 0.25, 0, 12));
    g.add(cyl(0.045, 0.06, 0.8, std(0x5a4028, { roughness: 1 }), 0, 0.85, 0, 8));
    const leafMat = std(0x476b3d, { roughness: 0.9 });
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      const leaf = new THREE.Mesh(new THREE.SphereGeometry(0.4, 8, 6), leafMat);
      leaf.scale.set(1.3, 0.4, 0.65);
      leaf.position.set(Math.cos(a) * 0.4, 1.35, Math.sin(a) * 0.4);
      leaf.rotation.y = -a;
      leaf.castShadow = true;
      g.add(leaf);
    }
    g.position.set(-9.1, 0, -5.3);
    room.add(g);
  }

  // --- Avatars -------------------------------------------------------------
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
      new THREE.MeshBasicMaterial({ color: 0x8a5570, transparent: true, opacity: 0, side: THREE.DoubleSide })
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

  // --- Picking + camera ----------------------------------------------------
  // Tap (not drag) resolves avatars first, then open floor: an avatar
  // tap reports the agent, a floor tap marks the spot with the focus
  // ring, eases the camera onto it, and reports through opts.onFloor.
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
      for (const pl of sconces) pl.intensity = poolBase * fl;
      const sf = 0.92 + 0.05 * Math.sin(t * 1.7 + 1.3) + 0.03 * Math.sin(t * 4.3);
      for (const pl of stageSpots) pl.intensity = stageBase * sf;
      // The record on the console turntable keeps turning, and the
      // brass notes above the stage sway almost imperceptibly.
      if (turntableDisc) {
        turntableDisc.rotation.y -= dt * 2.2;
        if (turntableDisc.userData.label) turntableDisc.userData.label.rotation.y -= dt * 2.2;
      }
      stageNotes.rotation.z = Math.sin(t * 0.6) * 0.012;
      stageNotes.position.y = Math.sin(t * 0.8) * 0.03;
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
