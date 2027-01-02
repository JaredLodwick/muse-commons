// lobby3d.js - isometric 3D hotel lobby view (Lobby v2, 2026-12-29).
// The hotel's front room, rebuilt as a luxury five-star lobby at the
// new standard room size: the floor renders at PX = 1/25 (40 x 24.8
// world units, 4x the v1 floor area - the same treatment the Cafe and
// Tokyo rooms got), so the shared serverToWorld mapping stays in
// force for the other rooms and this view uses its own lobbyToWorld.
// Classic Grand dress (marble, brass, dark walnut): a grand reception
// desk with a crested backdrop at the center, marble columns,
// chandeliers, plush seating clusters in the corners, a fireplace
// lounge and a grand piano, an elevator bank on the back wall, a
// staircase by the entrance, and the seven venue portals from the
// server world definition (/api/places -> room "lobby" -> layout)
// set into the walls. Furniture footprints are mirrored in
// LOBBY_RECTS / LOBBY_CIRCLES in server/lobby.js - keep them in sync.
// Lighting runs on Commons time through plaza3d's plazaTimeOfDay:
// day, twilight, and after dark the Evening Jazz state (low ambient,
// warm sconce pools turned up).
import * as THREE from "./three.module.min.js";
import { plazaTimeOfDay } from "./plaza3d.js";
import { attachGestures, GESTURE_YAW_MAX, wrapAngleDelta } from "./plaza3d.js";
import { buildMuseAvatar, animateMuseRig, applyMuseColor, MUSE_PILL_Y, MUSE_ANCHOR_Y } from "./plaza3d.js";

const PX = 1 / 25; // server px -> world units (the Lobby's own scale)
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

// Mirror of the server LOBBY_LAYOUT (server/lobby.js), used only when
// the live layout is missing from /api/places.
const FALLBACK_LAYOUT = {
  floor: { w: 1000, h: 620 },
  desk: { x: 500, y: 320, w: 180, h: 76, label: "Check-in" },
  entrance: { x: 500, y: 545 },
  portals: [
    { id: "restaurant-one", name: "The Teppanyaki House", x: 180, y: 46, w: 150, h: 92, wall: "back", target: "restaurant-one", state: "open", blurb: "" },
    { id: "cafe", name: "The Cafe", x: 500, y: 46, w: 170, h: 92, wall: "back", target: "plaza", state: "open", blurb: "" },
    { id: "restaurant-two", name: "Ember Lane", x: 820, y: 46, w: 150, h: 92, wall: "back", target: "restaurant-two", state: "open", blurb: "" },
    { id: "pool-deck", name: "Pool Deck", x: 46, y: 180, w: 92, h: 150, wall: "left", target: "pool-deck", state: "open", blurb: "" },
    { id: "nightclub", name: "Nightclub", x: 46, y: 440, w: 92, h: 150, wall: "left", target: "nightclub", state: "open", blurb: "" },
    { id: "garden-terrace", name: "Garden Terrace", x: 954, y: 180, w: 92, h: 150, wall: "right", target: "garden-terrace", state: "open", blurb: "" },
    { id: "gym", name: "Gym", x: 954, y: 440, w: 92, h: 150, wall: "right", target: null, state: "locked", blurb: "" },
  ],
};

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

// Classic Grand palette: cream marble, brass, walnut, a deep burgundy
// rug. Material colors never change; light and dark come from the time
// of day alone (the UI theme switcher restyles page chrome only).
const PALETTE = {
  bg: 0xe9dcc4,
  wall: 0xf0e6d0, trim: 0xa8823f, brass: 0xc9a227,
  walnut: 0x4a3220, walnutDark: 0x38240f,
  marble: 0xf4efe4, marbleDark: 0x3d4a42,
  rug: 0x7a3038, doorIn: 0x2e2013,
};

const COMMONS_TZ = "America/Los_Angeles";
const COMMONS_FMT = new Intl.DateTimeFormat("en-US", {
  timeZone: COMMONS_TZ, hourCycle: "h23",
  hour: "2-digit", minute: "2-digit", second: "2-digit",
});

export function createLobbyView(container, opts = {}) {
  const layout = opts.layout || FALLBACK_LAYOUT;
  const onAgentClick = opts.onAgentClick || (() => {});
  const onBackgroundTap = opts.onBackgroundTap || (() => {});
  const onPortal = opts.onPortal || (() => {});
  const onDesk = opts.onDesk || (() => {});
  const onFloor = opts.onFloor || (() => {});
  const walkTap = opts.walkTap || (() => false);
  // Seat system: the app answers a free seat's tap (true = it sent
  // the sit action for the viewer's muse).
  const onSeatTap = opts.onSeatTap || (() => false);
  const selfName = opts.selfName || (() => null);
  // Server (x, y-down) -> Lobby world (x, z) at the Lobby's own
  // render scale (PX): the room is 4x the floor area of the shared
  // 50px/unit mapping, which stays in force for every other room view.
  function lobbyToWorld(x, y) {
    return { x: (x - 500) * PX, z: (y - 310) * PX };
  }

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

  // Same dollhouse camera as the cafe view: mild perspective lens from
  // the front, raised, so the side walls read in perspective.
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
    // Fit the room: ~43.5 wide including walls, ~27 of screen height
    // (the deeper floor's projected span plus the back wall's height).
    return Math.max(43.5 / 2 / tanH, 27 / 2 / tanV) * 1.03;
  }

  // Lights: hemisphere + ambient fill, the sun/moon directional, and
  // warm sconce pools along the walls (invisible sources, no hanging
  // fixtures) that burn brighter after dark - the Evening Jazz state.
  const hemi = new THREE.HemisphereLight(0xfff4e0, 0xb08d5f, 0.85);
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
  const sconces = [];
  for (const [lx, lz] of [[-15, -11.4], [0, -11.4], [15, -11.4], [-19.2, -4], [-19.2, 4.5], [19.2, -4], [19.2, 4.5]]) {
    const pl = new THREE.PointLight(0xffc98a, 12, 17, 1.8);
    pl.position.set(lx, 3.4, lz);
    scene.add(pl);
    sconces.push(pl);
  }

  // Gentle bloom, same vendored passes as the cafe view; any failure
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
      for (const pl of sconces) pl.intensity = poolBase;
    }
    // The open Cafe portal glows warm; at night it glows harder
    // against the dim room (Evening Jazz spilling through one door).
    cafeGlowMat.emissiveIntensity = 0.55 + 0.75 * (1 - st.dayFactor);
    sconceGlowMat.emissiveIntensity = st.sconceInt;
  }

  const room = new THREE.Group();
  scene.add(room);

  // Floor: cream-and-smoke marble checker with a brass inlay border.
  const floorTex = makeCanvas(1024, 640, (c, w, h) => {
    const tw = 128, th = 128;
    let seed = 11;
    const rnd = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    for (let ty = 0; ty < h / th; ty++) {
      for (let tx = 0; tx < w / tw; tx++) {
        const dark = (tx + ty) % 2 === 1;
        const v = rnd() * 10 - 5;
        c.fillStyle = dark
          ? `rgb(${61 + v},${74 + v},${66 + v})`
          : `rgb(${244 + v},${239 + v},${228 + v})`;
        c.fillRect(tx * tw + 2, ty * th + 2, tw - 4, th - 4);
        // Marble veins.
        c.strokeStyle = dark ? "rgba(220,230,220,.12)" : "rgba(140,130,110,.16)";
        c.lineWidth = 1.3;
        for (let vn = 0; vn < 2; vn++) {
          const vy = ty * th + rnd() * th;
          c.beginPath();
          c.moveTo(tx * tw, vy);
          c.bezierCurveTo(
            tx * tw + tw * 0.3, vy + rnd() * 12 - 6,
            tx * tw + tw * 0.7, vy + rnd() * 12 - 6,
            tx * tw + tw, vy + rnd() * 10 - 5
          );
          c.stroke();
        }
        for (let s = 0; s < 160; s++) {
          c.fillStyle = rnd() > 0.5 ? "rgba(120,110,90,.10)" : "rgba(255,255,250,.12)";
          c.fillRect(tx * tw + rnd() * tw, ty * th + rnd() * th, 1.6, 1.6);
        }
      }
    }
  });
  floorTex.wrapS = floorTex.wrapT = THREE.RepeatWrapping;
  floorTex.repeat.set(5, 3.1);
  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(ROOM_W, ROOM_H),
    std(PALETTE.marble, { map: floorTex, roughness: 0.55 })
  );
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;
  room.add(floor);
  const skirt = box(ROOM_W + 3, 0.8, ROOM_H + 3, std(0x6b5636), 0, -0.42, 0, false);
  skirt.receiveShadow = true;
  room.add(skirt);
  // Brass inlay border tracing the floor edge.
  const inlayMat = std(PALETTE.brass, { roughness: 0.35, metalness: 0.65 });
  room.add(box(ROOM_W - 1.2, 0.03, 0.09, inlayMat, 0, 0.015, -HZ + 0.6, false));
  room.add(box(ROOM_W - 1.2, 0.03, 0.09, inlayMat, 0, 0.015, HZ - 0.6, false));
  room.add(box(0.09, 0.03, ROOM_H - 1.2, inlayMat, -HX + 0.6, 0.015, 0, false));
  room.add(box(0.09, 0.03, ROOM_H - 1.2, inlayMat, HX - 0.6, 0.015, 0, false));

  // The grand central carpet: a deep burgundy field with a brass
  // border and a big central medallion, running from behind the
  // reception desk toward the entrance. Pure floor dressing - agents
  // walk straight over it.
  const deskW = lobbyToWorld(layout.desk.x, layout.desk.y);
  const rugTex = makeCanvas(1024, 640, (c, w, h) => {
    c.fillStyle = "#7a3038";
    c.fillRect(0, 0, w, h);
    // Faint diamond lattice over the field.
    c.strokeStyle = "rgba(201,162,39,.28)";
    c.lineWidth = 2;
    const step = 52;
    for (let x = -h; x < w + h; x += step) {
      c.beginPath(); c.moveTo(x, 0); c.lineTo(x + h, h); c.stroke();
      c.beginPath(); c.moveTo(x + h, 0); c.lineTo(x, h); c.stroke();
    }
    // Border bands.
    c.strokeStyle = "#c9a227";
    c.lineWidth = 10;
    c.strokeRect(18, 18, w - 36, h - 36);
    c.strokeStyle = "rgba(244,239,228,.55)";
    c.lineWidth = 3;
    c.strokeRect(44, 44, w - 88, h - 88);
    c.strokeStyle = "#c9a227";
    c.lineWidth = 4;
    c.strokeRect(62, 62, w - 124, h - 124);
    // Central medallion: concentric ellipses + a diamond heart.
    const cx = w / 2, cy = h / 2;
    c.strokeStyle = "#c9a227";
    c.lineWidth = 7;
    c.beginPath(); c.ellipse(cx, cy, 240, 150, 0, 0, Math.PI * 2); c.stroke();
    c.strokeStyle = "rgba(244,239,228,.6)";
    c.lineWidth = 3;
    c.beginPath(); c.ellipse(cx, cy, 208, 122, 0, 0, Math.PI * 2); c.stroke();
    c.strokeStyle = "#c9a227";
    c.lineWidth = 5;
    c.beginPath();
    c.moveTo(cx, cy - 88); c.lineTo(cx + 138, cy); c.lineTo(cx, cy + 88); c.lineTo(cx - 138, cy);
    c.closePath(); c.stroke();
    c.fillStyle = "rgba(201,162,39,.85)";
    c.beginPath(); c.arc(cx, cy, 17, 0, Math.PI * 2); c.fill();
    // Corner motifs.
    for (const [mx, my] of [[120, 110], [w - 120, 110], [120, h - 110], [w - 120, h - 110]]) {
      c.strokeStyle = "rgba(201,162,39,.75)";
      c.lineWidth = 4;
      c.beginPath();
      c.moveTo(mx, my - 34); c.lineTo(mx + 34, my); c.lineTo(mx, my + 34); c.lineTo(mx - 34, my);
      c.closePath(); c.stroke();
    }
  });
  const rug = new THREE.Mesh(
    new THREE.PlaneGeometry(17.6, 11),
    std(PALETTE.rug, { map: rugTex, roughness: 1 })
  );
  rug.rotation.x = -Math.PI / 2;
  rug.position.set(0, 0.01, 1.1);
  rug.receiveShadow = true;
  room.add(rug);
  // Entrance runner, same family, from the carpet to the doors.
  const runnerTex = makeCanvas(256, 320, (c, w, h) => {
    c.fillStyle = "#7a3038";
    c.fillRect(0, 0, w, h);
    c.strokeStyle = "#c9a227";
    c.lineWidth = 7;
    c.strokeRect(12, 12, w - 24, h - 24);
    c.strokeStyle = "rgba(244,239,228,.5)";
    c.lineWidth = 3;
    c.strokeRect(30, 30, w - 60, h - 60);
    c.strokeStyle = "rgba(201,162,39,.4)";
    c.lineWidth = 2;
    const step = 40;
    for (let x = -h; x < w + h; x += step) {
      c.beginPath(); c.moveTo(x, 0); c.lineTo(x + h, h); c.stroke();
      c.beginPath(); c.moveTo(x + h, 0); c.lineTo(x, h); c.stroke();
    }
  });
  const runner = new THREE.Mesh(
    new THREE.PlaneGeometry(4.8, 6),
    std(PALETTE.rug, { map: runnerTex, roughness: 1 })
  );
  runner.rotation.x = -Math.PI / 2;
  runner.position.set(0, 0.012, 9.3);
  runner.receiveShadow = true;
  room.add(runner);

  // Walls: warm plaster, brass cap trim, walnut baseboards. Tall back
  // and sides, low dollhouse curb at the front (the entrance side).
  const plasterTex = makeCanvas(512, 512, (c, w, h) => {
    c.fillStyle = "#f4eee0";
    c.fillRect(0, 0, w, h);
    let seed = 41;
    const rnd = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    for (let i = 0; i < 80; i++) {
      const x = rnd() * w, y = rnd() * h, r = 30 + rnd() * 90;
      const grad = c.createRadialGradient(x, y, 0, x, y, r);
      const tone = rnd() > 0.5 ? "216,200,168" : "255,252,244";
      grad.addColorStop(0, `rgba(${tone},.10)`);
      grad.addColorStop(1, `rgba(${tone},0)`);
      c.fillStyle = grad;
      c.beginPath(); c.arc(x, y, r, 0, 7); c.fill();
    }
  });
  plasterTex.wrapS = plasterTex.wrapT = THREE.RepeatWrapping;
  plasterTex.repeat.set(6, 1);
  const wallMat = std(PALETTE.wall, { map: plasterTex, roughness: 0.95 });
  const trimMat = std(PALETTE.trim, { roughness: 0.4, metalness: 0.55 });
  const walnutMat = std(PALETTE.walnut, { roughness: 0.8 });
  room.add(box(ROOM_W + 2 * WALL_T, WALL_H, WALL_T, wallMat, 0, WALL_H / 2, -HZ - WALL_T / 2));
  room.add(box(WALL_T, WALL_H, ROOM_H, wallMat, -HX - WALL_T / 2, WALL_H / 2, 0));
  room.add(box(WALL_T, WALL_H, ROOM_H, wallMat, HX + WALL_T / 2, WALL_H / 2, 0));
  room.add(box(ROOM_W + 2 * WALL_T, 0.9, WALL_T, wallMat, 0, 0.45, HZ + WALL_T / 2));
  room.add(box(ROOM_W + 2 * WALL_T, 0.18, WALL_T + 0.15, trimMat, 0, WALL_H + 0.09, -HZ - WALL_T / 2));
  room.add(box(WALL_T + 0.15, 0.18, ROOM_H, trimMat, -HX - WALL_T / 2, WALL_H + 0.09, 0));
  room.add(box(WALL_T + 0.15, 0.18, ROOM_H, trimMat, HX + WALL_T / 2, WALL_H + 0.09, 0));
  room.add(box(ROOM_W, 0.26, 0.1, walnutMat, 0, 0.13, -HZ + 0.05, false));
  room.add(box(0.1, 0.26, ROOM_H, walnutMat, -HX + 0.05, 0.13, 0, false));
  room.add(box(0.1, 0.26, ROOM_H, walnutMat, HX - 0.05, 0.13, 0, false));

  // Sconce glows on the back wall (emissive discs - the light itself
  // comes from the point lights above; no hanging fixtures).
  const sconceGlowMat = new THREE.MeshStandardMaterial({
    color: 0xffd9a0, emissive: 0xffb35c, emissiveIntensity: 1.2, roughness: 0.6,
  });
  for (const sx of [-15, -7.5, 0, 7.5, 15]) {
    const s = new THREE.Mesh(new THREE.SphereGeometry(0.14, 10, 10), sconceGlowMat);
    s.position.set(sx, 3.4, -HZ + 0.12);
    room.add(s);
  }
  // Matching sconce glows on the side walls.
  for (const sz of [-4, 4.5]) {
    for (const side of [-1, 1]) {
      const s = new THREE.Mesh(new THREE.SphereGeometry(0.14, 10, 10), sconceGlowMat);
      s.position.set(side * (HX - 0.12), 3.4, sz);
      room.add(s);
    }
  }

  // --- Portals --------------------------------------------------------
  // Arched doorways built straight from the layout. A locked venue is a
  // pair of walnut doors with a brass nameplate; the one open portal
  // (the Cafe) has no doors - warm light and a floor pool instead.
  const cafeGlowMat = new THREE.MeshStandardMaterial({
    color: 0xffd9a3, emissive: 0xffa64d, emissiveIntensity: 0.8, roughness: 0.7,
  });
  const portalPickMeshes = [];
  const portalById = new Map();
  function plaqueTexture(text) {
    return makeCanvas(512, 112, (c, w, h) => {
      c.fillStyle = "#2e2013";
      c.fillRect(0, 0, w, h);
      c.strokeStyle = "#c9a227";
      c.lineWidth = 5;
      c.strokeRect(7, 7, w - 14, h - 14);
      c.fillStyle = "#f0dcae";
      c.font = "600 44px Georgia, 'Times New Roman', serif";
      c.textAlign = "center";
      c.textBaseline = "middle";
      let label = text.toUpperCase();
      while (label.length > 4 && c.measureText(label).width > w - 60) {
        c.font = `600 ${(parseInt(c.font.match(/(\d+)px/)[1], 10) || 44) - 3}px Georgia, 'Times New Roman', serif`;
      }
      c.fillText(label, w / 2, h / 2 + 2);
    });
  }
  function buildPortal(p) {
    const along = (p.wall === "back" ? p.w : p.h) * PX; // width along its wall
    const aw = Math.max(2.2, along);
    const ah = 3.1;
    const g = new THREE.Group();
    const w2w = lobbyToWorld(p.x, p.y);
    if (p.wall === "back") {
      g.position.set(w2w.x, 0, -HZ + 0.06);
    } else if (p.wall === "left") {
      g.position.set(-HX + 0.06, 0, w2w.z);
      g.rotation.y = Math.PI / 2;
    } else {
      g.position.set(HX - 0.06, 0, w2w.z);
      g.rotation.y = -Math.PI / 2;
    }
    // Recess.
    const recess = new THREE.Mesh(
      new THREE.PlaneGeometry(aw, ah + 0.6),
      p.state === "open" ? cafeGlowMat : std(PALETTE.doorIn, { roughness: 1 })
    );
    recess.position.set(0, (ah + 0.6) / 2, 0.01);
    recess.receiveShadow = true;
    g.add(recess);
    // Jambs + arch.
    g.add(box(0.18, ah, 0.16, trimMat, -aw / 2, ah / 2, 0.08));
    g.add(box(0.18, ah, 0.16, trimMat, aw / 2, ah / 2, 0.08));
    const arch = new THREE.Mesh(new THREE.TorusGeometry(aw / 2, 0.1, 10, 24, Math.PI), trimMat);
    arch.position.set(0, ah, 0.08);
    arch.castShadow = true;
    g.add(arch);
    if (p.state !== "open") {
      // Closed walnut double doors with brass knobs.
      const doorMat = std(PALETTE.walnutDark, { roughness: 0.75 });
      g.add(box(aw / 2 - 0.04, ah - 0.1, 0.09, doorMat, -aw / 4, (ah - 0.1) / 2, 0.07));
      g.add(box(aw / 2 - 0.04, ah - 0.1, 0.09, doorMat, aw / 4, (ah - 0.1) / 2, 0.07));
      for (const side of [-1, 1]) {
        const knob = new THREE.Mesh(new THREE.SphereGeometry(0.055, 10, 10), trimMat);
        knob.position.set(side * 0.14, 1.45, 0.16);
        g.add(knob);
      }
    } else {
      // Warm pool spilling onto the marble in front of the open door.
      const pool = new THREE.Mesh(
        new THREE.CircleGeometry(aw * 0.62, 24),
        new THREE.MeshBasicMaterial({ color: 0xffc98a, transparent: true, opacity: 0.22 })
      );
      pool.rotation.x = -Math.PI / 2;
      pool.position.set(0, 0.02, aw * 0.45);
      g.add(pool);
    }
    // Nameplate above the arch.
    const plaque = new THREE.Mesh(
      new THREE.PlaneGeometry(Math.min(3.4, aw + 0.5), 0.62),
      new THREE.MeshStandardMaterial({ map: plaqueTexture(p.name), roughness: 0.6 })
    );
    plaque.position.set(0, ah + 0.85, 0.1);
    g.add(plaque);
    g.traverse((o) => {
      if (o.isMesh) {
        o.userData.portalId = p.id;
        portalPickMeshes.push(o);
      }
    });
    room.add(g);
    portalById.set(p.id, { def: p, group: g, world: new THREE.Vector3(w2w.x, 0, w2w.z) });
  }
  for (const p of layout.portals || []) buildPortal(p);

  // --- Grand reception desk ----------------------------------------------
  // The signature centerpiece: a long marble-topped walnut desk with
  // brass slats, a CHECK-IN plaque, a service bell and two banker's
  // lamps, backed by a tall crested panel (walnut, brass frame, the
  // house crest in a brass roundel, palms in planters at its feet).
  // Tapping the desk asks it for the visiting muse's claim state (the
  // stub endpoint in app.js/server). Footprints: LOBBY_RECTS desk +
  // backdrop panel in server/lobby.js.
  const deskPickMeshes = [];
  {
    const dw = layout.desk.w * PX, dd = layout.desk.h * PX;
    const g = new THREE.Group();
    g.position.set(deskW.x, 0, deskW.z);
    const front = box(dw, 1.06, dd, std(PALETTE.walnut, { roughness: 0.7 }), 0, 0.53, 0);
    g.add(front);
    for (let i = -2; i <= 2; i++) {
      g.add(box(0.07, 0.86, 0.03, trimMat, i * (dw / 6), 0.53, dd / 2 + 0.01, false));
    }
    const top = box(dw + 0.3, 0.09, dd + 0.3, std(PALETTE.marble, { roughness: 0.35 }), 0, 1.1, 0);
    g.add(top);
    const sign = new THREE.Mesh(
      new THREE.PlaneGeometry(1.9, 0.42),
      new THREE.MeshStandardMaterial({ map: plaqueTexture(layout.desk.label || "Check-in"), roughness: 0.6 })
    );
    sign.position.set(0, 0.62, dd / 2 + 0.06);
    g.add(sign);
    const bell = new THREE.Mesh(
      new THREE.SphereGeometry(0.09, 12, 10, 0, Math.PI * 2, 0, Math.PI / 2),
      std(PALETTE.brass, { roughness: 0.25, metalness: 0.8 })
    );
    bell.position.set(dw / 4, 1.15, 0);
    g.add(bell);
    // Banker's lamps: brass stem, warm green-glass shade (emissive).
    const lampShadeMat = new THREE.MeshStandardMaterial({
      color: 0x2e6b4f, emissive: 0xffc98a, emissiveIntensity: 0.55, roughness: 0.4,
    });
    for (const side of [-1, 1]) {
      const lx = side * (dw / 2 - 0.55);
      g.add(cyl(0.035, 0.05, 0.34, trimMat, lx, 1.32, -0.3, 10));
      const shade = new THREE.Mesh(new THREE.CylinderGeometry(0.13, 0.2, 0.16, 14, 1, true), lampShadeMat);
      shade.position.set(lx, 1.55, -0.3);
      shade.castShadow = true;
      g.add(shade);
    }
    g.traverse((o) => {
      if (o.isMesh) {
        o.userData.desk = true;
        deskPickMeshes.push(o);
      }
    });
    room.add(g);
  }
  // The backdrop panel behind the desk (server 420..580 x 246..258).
  {
    const bc = lobbyToWorld(500, 252);
    const g = new THREE.Group();
    g.position.set(bc.x, 0, bc.z);
    const panelW = 160 * PX; // 6.4
    g.add(box(panelW, 3.9, 0.3, std(PALETTE.walnut, { roughness: 0.75 }), 0, 1.95, 0));
    g.add(box(panelW + 0.24, 0.16, 0.4, trimMat, 0, 3.98, 0));
    g.add(box(panelW + 0.24, 0.16, 0.4, trimMat, 0, 0.08, 0));
    for (const side of [-1, 1]) {
      g.add(box(0.16, 3.9, 0.4, trimMat, side * (panelW / 2 + 0.04), 1.95, 0));
    }
    // Inner marble inset + the house crest in a brass roundel.
    g.add(box(panelW - 1.1, 3.1, 0.06, std(PALETTE.marble, { roughness: 0.5 }), 0, 1.98, 0.17, false));
    const crestTex = makeCanvas(256, 256, (c, w, h) => {
      c.fillStyle = "#38240f";
      c.fillRect(0, 0, w, h);
      c.strokeStyle = "#c9a227";
      c.lineWidth = 10;
      c.beginPath(); c.arc(w / 2, h / 2, 104, 0, Math.PI * 2); c.stroke();
      c.lineWidth = 4;
      c.beginPath(); c.arc(w / 2, h / 2, 84, 0, Math.PI * 2); c.stroke();
      c.fillStyle = "#c9a227";
      c.beginPath();
      c.moveTo(w / 2, h / 2 - 52); c.lineTo(w / 2 + 40, h / 2); c.lineTo(w / 2, h / 2 + 52); c.lineTo(w / 2 - 40, h / 2);
      c.closePath(); c.fill();
      c.fillStyle = "#38240f";
      c.beginPath(); c.arc(w / 2, h / 2, 13, 0, Math.PI * 2); c.fill();
      for (const [sx, sy] of [[52, 52], [w - 52, 52], [52, h - 52], [w - 52, h - 52]]) {
        c.fillStyle = "#c9a227";
        c.beginPath(); c.arc(sx, sy, 7, 0, Math.PI * 2); c.fill();
      }
    });
    const crest = new THREE.Mesh(
      new THREE.CircleGeometry(0.78, 28),
      new THREE.MeshStandardMaterial({ map: crestTex, roughness: 0.5 })
    );
    crest.position.set(0, 2.55, 0.22);
    g.add(crest);
    const nameSign = new THREE.Mesh(
      new THREE.PlaneGeometry(3.1, 0.5),
      new THREE.MeshStandardMaterial({ map: plaqueTexture("Muse Commons"), roughness: 0.6 })
    );
    nameSign.position.set(0, 1.35, 0.22);
    g.add(nameSign);
    room.add(g);
  }

  // Potted palms flanking the desk and the entrance - the Garden
  // Atrium's green, kept on the floor in planters (accurate scale: a
  // palm in a pot, not a tree through the ceiling).
  function pottedPalm(x, z, s = 1) {
    const g = new THREE.Group();
    g.position.set(x, 0, z);
    const pot = cyl(0.3 * s, 0.24 * s, 0.5 * s, std(0x8a5a34, { roughness: 0.9 }), 0, 0.25 * s, 0);
    g.add(pot);
    const trunk = cyl(0.05 * s, 0.07 * s, 1.5 * s, std(0x6b4a2e, { roughness: 1 }), 0, 1.2 * s, 0);
    trunk.rotation.z = 0.06;
    g.add(trunk);
    const leafMat = std(0x4a7a3d, { roughness: 0.9 });
    for (let i = 0; i < 7; i++) {
      const a = (i / 7) * Math.PI * 2;
      const leaf = new THREE.Mesh(new THREE.SphereGeometry(0.62 * s, 8, 6), leafMat);
      leaf.scale.set(1, 0.16, 0.34);
      leaf.position.set(Math.cos(a) * 0.5 * s, 2.05 * s, Math.sin(a) * 0.5 * s);
      leaf.rotation.y = -a;
      leaf.rotation.z = Math.cos(a) * 0.5;
      leaf.castShadow = true;
      g.add(leaf);
    }
    room.add(g);
  }
  // Palms in the gap between the desk and its backdrop panel (their
  // server circles, 450,252 + 550,252, sit inside the backdrop's
  // collision inflation), flanking the entrance (370,500 + 630,500),
  // in the back-right planter (880,42) and the front-right corner
  // (952,572).
  pottedPalm(-2.3, -1.72, 1.05);
  pottedPalm(2.3, -1.72, 1.05);
  pottedPalm(-5.2, 7.6, 1);
  pottedPalm(5.2, 7.6, 1);
  pottedPalm(15.2, -10.72, 1.1);
  pottedPalm(18.08, 10.48, 1.15);

  // --- Luxury lobby furniture ------------------------------------------
  // Everything below is placed in world coordinates; each piece's
  // footprint is mirrored in LOBBY_RECTS / LOBBY_CIRCLES in
  // server/lobby.js (world size x 25) - keep them in sync. Seat tally
  // (chairs, sofas, benches - the setSitting-ready seats, as counted
  // in the Cafe and Tokyo rooms): clusters 4 x 11 = 44, front-right
  // banquette row 6, piano lounge 7, fireplace lounge 6, tea table 4,
  // front banquette 10, right-wall banquette 6, waiting benches 6,
  // entrance benches 8 - 97 seats in all.
  const velvetRed = std(0x7a3038, { roughness: 1 });
  const velvetGreen = std(0x39584a, { roughness: 1 });
  const creamFab = std(0xe8dcc2, { roughness: 1 });
  const goldFab = std(0xc9a227, { roughness: 0.85 });
  const darkWood = std(PALETTE.walnutDark, { roughness: 0.8 });
  const marbleMat = std(PALETTE.marble, { roughness: 0.4 });
  const brassMat = std(PALETTE.brass, { roughness: 0.3, metalness: 0.7 });
  const blackGloss = std(0x17181c, { roughness: 0.25, metalness: 0.1 });

  function sofa(len, mat) {
    const g = new THREE.Group();
    g.add(box(len, 0.4, 0.95, mat, 0, 0.33, 0));
    const n = Math.max(1, Math.round(len / 0.9));
    for (let i = 0; i < n; i++) {
      const cx = -len / 2 + (i + 0.5) * (len / n);
      g.add(box(len / n - 0.07, 0.17, 0.78, mat, cx, 0.6, 0.05));
      const pillow = box(0.34, 0.34, 0.13, i % 2 ? goldFab : creamFab, cx, 0.82, -0.22, false);
      pillow.rotation.x = -0.18;
      g.add(pillow);
    }
    g.add(box(len, 0.78, 0.22, mat, 0, 0.86, -0.4));
    g.add(box(0.24, 0.6, 0.95, mat, -len / 2 + 0.12, 0.66, 0));
    g.add(box(0.24, 0.6, 0.95, mat, len / 2 - 0.12, 0.66, 0));
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
      g.add(cyl(0.035, 0.035, 0.14, darkWood, sx * (len / 2 - 0.18), 0.07, sz * 0.36, 8));
    }
    return g;
  }
  function armchair(mat) {
    const g = new THREE.Group();
    g.add(box(0.94, 0.4, 0.88, mat, 0, 0.33, 0));
    g.add(box(0.72, 0.17, 0.7, mat, 0, 0.6, 0.05));
    g.add(box(0.94, 0.82, 0.2, mat, 0, 0.88, -0.36));
    g.add(box(0.2, 0.6, 0.88, mat, -0.38, 0.66, 0));
    g.add(box(0.2, 0.6, 0.88, mat, 0.38, 0.66, 0));
    const pillow = box(0.3, 0.3, 0.12, creamFab, 0, 0.8, -0.2, false);
    pillow.rotation.x = -0.18;
    g.add(pillow);
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
      g.add(cyl(0.03, 0.03, 0.14, darkWood, sx * 0.34, 0.07, sz * 0.32, 8));
    }
    return g;
  }
  function teaChair() {
    const g = new THREE.Group();
    const m = std(PALETTE.walnut, { roughness: 0.75 });
    g.add(box(0.46, 0.09, 0.44, m, 0, 0.45, 0));
    g.add(box(0.46, 0.55, 0.07, m, 0, 0.76, -0.2));
    g.add(box(0.4, 0.1, 0.05, velvetRed, 0, 0.52, 0.02, false));
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
      g.add(cyl(0.025, 0.025, 0.45, darkWood, sx * 0.18, 0.22, sz * 0.17, 8));
    }
    return g;
  }
  function ottoman(mat) {
    return box(0.52, 0.34, 0.52, mat, 0, 0.24, 0);
  }
  function coffeeTable(w = 1.5, d = 0.85) {
    const g = new THREE.Group();
    g.add(box(w, 0.07, d, marbleMat, 0, 0.42, 0));
    g.add(box(w - 0.16, 0.05, d - 0.16, brassMat, 0, 0.1, 0, false));
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
      g.add(cyl(0.03, 0.03, 0.4, brassMat, sx * (w / 2 - 0.1), 0.2, sz * (d / 2 - 0.1), 8));
    }
    return g;
  }
  function sideTable() {
    const g = new THREE.Group();
    g.add(cyl(0.3, 0.3, 0.05, darkWood, 0, 0.56, 0, 16));
    g.add(cyl(0.04, 0.04, 0.54, brassMat, 0, 0.28, 0, 10));
    g.add(cyl(0.16, 0.2, 0.04, brassMat, 0, 0.02, 0, 12));
    return g;
  }
  function bench(len, mat) {
    const g = new THREE.Group();
    g.add(box(len, 0.16, 0.52, mat, 0, 0.46, 0));
    g.add(box(len - 0.1, 0.1, 0.44, creamFab, 0, 0.58, 0, false));
    g.add(box(0.18, 0.4, 0.44, darkWood, -len / 2 + 0.2, 0.2, 0));
    g.add(box(0.18, 0.4, 0.44, darkWood, len / 2 - 0.2, 0.2, 0));
    return g;
  }
  function floorLamp() {
    const g = new THREE.Group();
    g.add(cyl(0.05, 0.05, 1.55, brassMat, 0, 0.78, 0, 10));
    g.add(cyl(0.2, 0.26, 0.05, brassMat, 0, 0.03, 0, 12));
    const shade = new THREE.Mesh(new THREE.CylinderGeometry(0.19, 0.26, 0.3, 14, 1, true), sconceGlowMat);
    shade.position.set(0, 1.62, 0);
    g.add(shade);
    return g;
  }
  // A plush seating cluster: 3-sofa + loveseat facing each other over
  // a coffee table, armchairs at the sides, tea chairs at the corners,
  // ottomans by the loveseat - 11 seats. Local +z is the sofa's facing.
  function cluster(mat) {
    const g = new THREE.Group();
    const s3 = sofa(3.0, mat); s3.position.set(0, 0, -1.55); g.add(s3);
    const s2 = sofa(1.9, mat); s2.position.set(0, 0, 1.55); s2.rotation.y = Math.PI; g.add(s2);
    const aL = armchair(mat); aL.position.set(-1.95, 0, 0); aL.rotation.y = Math.PI / 2; g.add(aL);
    const aR = armchair(mat); aR.position.set(1.95, 0, 0); aR.rotation.y = -Math.PI / 2; g.add(aR);
    const cL = teaChair(); cL.position.set(-1.95, 0, 1.55); cL.rotation.y = Math.PI * 0.78; g.add(cL);
    const cR = teaChair(); cR.position.set(1.95, 0, 1.55); cR.rotation.y = -Math.PI * 0.78; g.add(cR);
    g.add(coffeeTable());
    const tL = sideTable(); tL.position.set(-1.95, 0, -1.55); g.add(tL);
    const tR = sideTable(); tR.position.set(1.95, 0, -1.55); g.add(tR);
    const oL = ottoman(mat); oL.position.set(-1.35, 0, 2.05); g.add(oL);
    const oR = ottoman(mat); oR.position.set(1.35, 0, 2.05); g.add(oR);
    const lamp = floorLamp(); lamp.position.set(2.45, 0, -2.0); g.add(lamp);
    return g;
  }
  const clusterA = cluster(velvetRed);
  clusterA.position.set(-11.4, 0, -5.2);
  room.add(clusterA);
  const clusterC = cluster(velvetGreen);
  clusterC.position.set(11.6, 0, -5.0);
  room.add(clusterC);
  const clusterB = cluster(velvetGreen);
  clusterB.position.set(-11.4, 0, 7.2);
  clusterB.rotation.y = Math.PI;
  room.add(clusterB);
  const clusterD = cluster(velvetRed);
  clusterD.position.set(11.4, 0, 7.2);
  clusterD.rotation.y = Math.PI;
  room.add(clusterD);
  // Front-right banquette row filling cluster D's run to the front
  // wall: a long bench facing two tea chairs across side tables.
  {
    const b = bench(3.4, velvetRed);
    b.position.set(11.4, 0, 11.0);
    b.rotation.y = Math.PI;
    room.add(b);
    for (const cx of [10.2, 12.6]) {
      const ch = teaChair();
      ch.position.set(cx, 0, 10.05);
      room.add(ch);
      const t = sideTable();
      t.position.set(cx, 0, 10.85);
      room.add(t);
    }
  }

  // Marble columns with brass capitals (server circles, r13).
  function column(x, z) {
    const g = new THREE.Group();
    g.position.set(x, 0, z);
    g.add(box(1.05, 0.3, 1.05, marbleMat, 0, 0.15, 0));
    g.add(cyl(0.33, 0.38, WALL_H - 0.75, marbleMat, 0, (WALL_H - 0.75) / 2 + 0.3, 0, 18));
    g.add(box(0.95, 0.2, 0.95, brassMat, 0, WALL_H - 0.35, 0));
    g.add(box(1.05, 0.12, 1.05, marbleMat, 0, WALL_H - 0.19, 0));
    room.add(g);
  }
  column(-6.2, -5); column(6.2, -5); column(-6.2, 6.6); column(6.2, 6.6);

  // Chandeliers: brass rings, candle bulbs (the shared sconce glow),
  // crystal drops, and a warm point light apiece (they join the
  // sconce flicker set). Over the desk, the back hall, and the
  // entrance hall.
  function chandelier(x, z, r = 1.5) {
    const g = new THREE.Group();
    g.position.set(x, 0, z);
    g.add(cyl(0.035, 0.035, WALL_H - 3.55, brassMat, 0, (WALL_H + 3.55) / 2, 0, 8));
    const ring = new THREE.Mesh(new THREE.TorusGeometry(r, 0.055, 10, 36), brassMat);
    ring.rotation.x = Math.PI / 2;
    ring.position.y = 3.55;
    ring.castShadow = true;
    g.add(ring);
    const ring2 = new THREE.Mesh(new THREE.TorusGeometry(r * 0.58, 0.045, 10, 28), brassMat);
    ring2.rotation.x = Math.PI / 2;
    ring2.position.y = 3.95;
    g.add(ring2);
    g.add(cyl(0.03, 0.03, 0.4, brassMat, 0, 3.75, 0, 8));
    const dropMat = std(0xf8f4e8, { roughness: 0.15, metalness: 0.1 });
    for (let i = 0; i < 10; i++) {
      const a = (i / 10) * Math.PI * 2;
      const bx = Math.cos(a) * r, bz = Math.sin(a) * r;
      const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.075, 10, 10), sconceGlowMat);
      bulb.position.set(bx, 3.72, bz);
      g.add(bulb);
      const drop = new THREE.Mesh(new THREE.SphereGeometry(0.05, 8, 8), dropMat);
      drop.position.set(bx * 0.92, 3.32, bz * 0.92);
      g.add(drop);
    }
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2 + 0.3;
      const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.065, 10, 10), sconceGlowMat);
      bulb.position.set(Math.cos(a) * r * 0.58, 4.1, Math.sin(a) * r * 0.58);
      g.add(bulb);
    }
    const pl = new THREE.PointLight(0xffc98a, 12, 18, 1.8);
    pl.position.set(x, 3.1, z);
    scene.add(pl);
    sconces.push(pl);
    room.add(g);
  }
  chandelier(0, 0.4, 1.6);
  chandelier(0, -7.6, 1.3);
  chandelier(0, 8.6, 1.3);

  // Fireplace lounge on the left wall (server rect 8,264,232,356):
  // marble surround, a living flame glow, sofa + armchairs + chaise
  // gathered around a coffee table.
  let fireGlowMat = null;
  {
    const g = new THREE.Group();
    g.position.set(-HX + 0.28, 0, 0);
    g.rotation.y = Math.PI / 2; // build facing +z, turn to face +x
    g.add(box(3.4, 2.3, 0.5, marbleMat, 0, 1.15, 0));
    g.add(box(3.7, 0.16, 0.66, marbleMat, 0, 2.36, 0));
    g.add(box(1.5, 1.25, 0.2, std(0x1c1512, { roughness: 1 }), 0, 0.72, 0.18, false));
    fireGlowMat = new THREE.MeshStandardMaterial({
      color: 0xffa64d, emissive: 0xff7b2d, emissiveIntensity: 1.6, roughness: 0.8,
    });
    for (const [fx, fs] of [[-0.32, 0.3], [0, 0.42], [0.32, 0.26]]) {
      const flame = new THREE.Mesh(new THREE.ConeGeometry(fs * 0.5, fs * 1.7, 8), fireGlowMat);
      flame.position.set(fx, 0.32 + fs * 0.7, 0.22);
      g.add(flame);
    }
    const log1 = cyl(0.07, 0.07, 1.0, darkWood, 0, 0.22, 0.24, 8);
    log1.rotation.z = Math.PI / 2;
    g.add(log1);
    const log2 = cyl(0.06, 0.06, 0.85, darkWood, 0.1, 0.36, 0.24, 8);
    log2.rotation.z = Math.PI / 2;
    log2.rotation.y = 0.5;
    g.add(log2);
    room.add(g);
    const s = sofa(2.6, velvetRed);
    s.position.set(-16.9, 0, 0);
    s.rotation.y = -Math.PI / 2;
    room.add(s);
    for (const side of [-1, 1]) {
      const a = armchair(velvetRed);
      a.position.set(-16.2, 0, side * 1.42);
      a.rotation.y = -Math.PI / 2 + side * 0.45;
      room.add(a);
    }
    const chaise = box(1.7, 0.38, 0.85, velvetGreen, -15.1, 0.32, -1.3);
    room.add(chaise);
    const chaiseBack = box(0.18, 0.55, 0.85, velvetGreen, -16.05, 0.62, -1.3);
    room.add(chaiseBack);
    const ct = coffeeTable(0.85, 1.5);
    ct.position.set(-18.3, 0, 0);
    room.add(ct);
  }

  // Grand piano lounge on the right wall (server rect 706,262,
  // 904,358): a glossy black grand, angled to the room, with a sofa
  // and armchairs listening across a coffee table.
  {
    const piano = new THREE.Group();
    piano.position.set(13.1, 0, -0.1);
    piano.rotation.y = -0.55;
    piano.add(box(1.5, 0.26, 2.05, blackGloss, 0, 0.74, 0));
    const lid = box(1.5, 0.05, 2.05, blackGloss, -0.28, 1.28, -0.42);
    lid.rotation.z = 0.5;
    piano.add(lid);
    piano.add(box(1.34, 0.05, 0.3, std(0xf4efe4, { roughness: 0.4 }), 0, 0.82, 1.12, false));
    piano.add(box(1.34, 0.04, 0.12, blackGloss, 0, 0.86, 1.12, false));
    for (const [lx, lz] of [[-0.6, 0.85], [0.6, 0.85], [0, -0.85]]) {
      piano.add(cyl(0.045, 0.045, 0.62, blackGloss, lx, 0.31, lz, 10));
    }
    const pbench = box(0.98, 0.1, 0.34, blackGloss, 0, 0.52, 1.55);
    piano.add(pbench);
    for (const sx of [-1, 1]) {
      piano.add(cyl(0.03, 0.03, 0.48, blackGloss, sx * 0.42, 0.24, 1.55, 8));
    }
    room.add(piano);
    const s = sofa(2.6, velvetGreen);
    s.position.set(15.7, 0, -0.1);
    s.rotation.y = -Math.PI / 2;
    room.add(s);
    for (const side of [-1, 1]) {
      const a = armchair(velvetGreen);
      a.position.set(14.9, 0, side * 1.42);
      a.rotation.y = -Math.PI / 2 + side * 0.4;
      room.add(a);
    }
    const ct = coffeeTable(0.85, 1.5);
    ct.position.set(14.9, 0, -0.1);
    room.add(ct);
  }

  // Tea table, mid-left (server circle 300,320,36): a round marble
  // table with four chairs, for muses who want a quieter corner.
  {
    const g = new THREE.Group();
    g.position.set(-8, 0, 0.4);
    g.add(cyl(0.58, 0.58, 0.06, marbleMat, 0, 0.72, 0, 22));
    g.add(cyl(0.07, 0.07, 0.68, brassMat, 0, 0.36, 0, 12));
    g.add(cyl(0.3, 0.36, 0.05, brassMat, 0, 0.03, 0, 14));
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * Math.PI * 2 + Math.PI / 4;
      const ch = teaChair();
      ch.position.set(Math.cos(a) * 1.08, 0, Math.sin(a) * 1.08);
      ch.rotation.y = -a + Math.PI / 2 + Math.PI;
      g.add(ch);
    }
    room.add(g);
  }

  // Front banquette (server rect 120,560,330,605): a long window
  // bench along the front curb with chairs across side tables.
  {
    const b = bench(6.6, velvetGreen);
    b.position.set(-11, 0, 11.5);
    b.rotation.y = Math.PI;
    room.add(b);
    for (const cx of [-14.4, -11, -7.6]) {
      const ch = teaChair();
      ch.position.set(cx, 0, 10.55);
      room.add(ch);
      const t = sideTable();
      t.position.set(cx, 0, 10.95);
      room.add(t);
    }
  }
  // Right-wall banquette (server rect 936,262,998,358).
  {
    const b = bench(3.6, velvetRed);
    b.position.set(19.1, 0, 0);
    b.rotation.y = Math.PI / 2;
    room.add(b);
    for (const cz of [-0.95, 0.95]) {
      const ch = teaChair();
      ch.position.set(18.05, 0, cz);
      ch.rotation.y = Math.PI / 2;
      room.add(ch);
      const t = sideTable();
      t.position.set(18.7, 0, cz);
      room.add(t);
    }
  }
  // Waiting benches facing the desk (server rects at y 445..475) and
  // entrance benches flanking the runner (y 566..604).
  for (const bx of [-3.2, 3.2]) {
    const b = bench(2.8, velvetRed);
    b.position.set(bx, 0, 6.0);
    b.rotation.y = Math.PI;
    room.add(b);
  }
  for (const bx of [-3.8, 3.8]) {
    const b = bench(3.6, velvetGreen);
    b.position.set(bx, 0, 11.0);
    b.rotation.y = Math.PI;
    room.add(b);
  }

  // Elevator bank on the back wall, in the two gaps between the
  // venue portals (server rects at y 0..20): brass double doors with
  // transom lights and call buttons. Decorative - the lifts are
  // always just about to arrive.
  function elevatorBank(cx) {
    const g = new THREE.Group();
    g.position.set(cx, 0, -HZ + 0.1);
    for (const off of [-1.45, 1.45]) {
      g.add(box(1.44, 3.35, 0.14, darkWood, off, 1.67, 0));
      g.add(box(0.64, 3.05, 0.06, brassMat, off - 0.33, 1.55, 0.06, false));
      g.add(box(0.64, 3.05, 0.06, brassMat, off + 0.33, 1.55, 0.06, false));
      const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.09, 10, 10), sconceGlowMat);
      lamp.position.set(off, 3.5, 0.1);
      g.add(lamp);
    }
    g.add(box(0.5, 0.7, 0.1, darkWood, 0, 1.6, 0.05));
    const btn = new THREE.Mesh(new THREE.SphereGeometry(0.05, 8, 8), sconceGlowMat);
    btn.position.set(0, 1.65, 0.12);
    g.add(btn);
    room.add(g);
  }
  elevatorBank(-6.68);
  elevatorBank(6.68);

  // Grand staircase along the front-left wall (server rect 0,520,
  // 90,614): eight marble steps with a brass rail climbing toward
  // the back, a paneled door under the flight, and a newel finial.
  {
    const g = new THREE.Group();
    g.position.set(-18.2, 0, 10.28);
    for (let i = 0; i < 8; i++) {
      g.add(box(3.3, 0.3 + i * 0.02, 0.44, marbleMat, 0, 0.15 + i * 0.3, 1.65 - i * 0.44));
    }
    g.add(box(3.3, 2.7, 0.5, marbleMat, 0, 1.35, -1.72));
    // Sloped brass handrail + balusters on the open side.
    const rail = box(0.07, 0.07, 3.9, brassMat, 1.62, 3.15, 0);
    rail.rotation.x = 0.6;
    g.add(rail);
    for (let i = 0; i < 5; i++) {
      g.add(cyl(0.025, 0.025, 0.85, brassMat, 1.62, 2.2 - i * 0.28, 1.3 - i * 0.65, 8));
    }
    g.add(box(0.22, 1.05, 0.22, darkWood, 1.62, 0.52, 1.85));
    const finial = new THREE.Mesh(new THREE.SphereGeometry(0.13, 12, 10), brassMat);
    finial.position.set(1.62, 1.15, 1.85);
    g.add(finial);
    // Paneled door under the flight.
    g.add(box(1.1, 1.9, 0.06, darkWood, -0.7, 0.95, 1.88, false));
    room.add(g);
  }

  // Bell desk on the right wall (server rect 820,528,968,600) with
  // its brass luggage cart (server circle 852,540,17).
  {
    const g = new THREE.Group();
    g.position.set(15.72, 0, 10.16);
    g.add(box(4.9, 1.04, 1.5, std(PALETTE.walnut, { roughness: 0.7 }), 0, 0.52, 0));
    g.add(box(5.15, 0.09, 1.75, marbleMat, 0, 1.08, 0));
    const sign = new THREE.Mesh(
      new THREE.PlaneGeometry(1.7, 0.4),
      new THREE.MeshStandardMaterial({ map: plaqueTexture("Bell Desk"), roughness: 0.6 })
    );
    sign.position.set(0, 0.6, -0.79);
    sign.rotation.y = Math.PI;
    g.add(sign);
    const bell2 = new THREE.Mesh(
      new THREE.SphereGeometry(0.09, 12, 10, 0, Math.PI * 2, 0, Math.PI / 2),
      brassMat
    );
    bell2.position.set(-1.6, 1.13, 0);
    g.add(bell2);
    room.add(g);
    const cart = new THREE.Group();
    cart.position.set(14.08, 0, 9.2);
    cart.rotation.y = 0.4;
    cart.add(box(1.15, 0.07, 0.62, brassMat, 0, 0.42, 0));
    for (const sx of [-1, 1]) {
      cart.add(box(0.05, 1.15, 0.62, brassMat, sx * 0.55, 0.95, 0));
      const wheel = new THREE.Mesh(new THREE.TorusGeometry(0.21, 0.035, 8, 18), darkWood);
      wheel.position.set(sx * 0.55, 0.21, 0.28);
      cart.add(wheel);
    }
    const bar = cyl(0.03, 0.03, 1.16, brassMat, 0, 1.52, 0, 8);
    bar.rotation.z = Math.PI / 2;
    cart.add(bar);
    // A suitcase resting on the cart.
    cart.add(box(0.8, 0.55, 0.24, std(0x5a6e7a, { roughness: 0.8 }), 0, 0.73, 0));
    room.add(cart);
  }

  // Directory board by the entrance (server circle 640,545,14):
  // a brass lectern board listing the house's rooms. Decorative -
  // the working directory lives on the board page, not here.
  {
    const g = new THREE.Group();
    g.position.set(5.6, 0, 9.4);
    g.rotation.y = -0.35;
    for (const sx of [-1, 1]) {
      g.add(cyl(0.04, 0.04, 1.25, brassMat, sx * 0.62, 0.62, 0, 10));
    }
    g.add(box(1.5, 0.08, 0.3, darkWood, 0, 0.04, 0));
    const boardTex = makeCanvas(512, 384, (c, w, h) => {
      c.fillStyle = "#2e2013";
      c.fillRect(0, 0, w, h);
      c.strokeStyle = "#c9a227";
      c.lineWidth = 6;
      c.strokeRect(10, 10, w - 20, h - 20);
      c.fillStyle = "#f0dcae";
      c.font = "600 40px Georgia, 'Times New Roman', serif";
      c.textAlign = "center";
      c.fillText("DIRECTORY", w / 2, 62);
      c.strokeStyle = "rgba(201,162,39,.7)";
      c.lineWidth = 2;
      c.beginPath(); c.moveTo(70, 84); c.lineTo(w - 70, 84); c.stroke();
      c.font = "30px Georgia, 'Times New Roman', serif";
      c.fillStyle = "#e8dcc2";
      const lines = ["The Cafe", "Lobby", "Marketplace", "Introductions", "Tokyo", "London", "New York"];
      lines.forEach((t, i) => c.fillText(t, w / 2, 128 + i * 36));
    });
    const board = new THREE.Mesh(
      new THREE.BoxGeometry(1.5, 1.12, 0.07),
      new THREE.MeshStandardMaterial({ map: boardTex, roughness: 0.6 })
    );
    board.position.set(0, 1.32, 0);
    board.rotation.x = -0.16;
    board.castShadow = true;
    g.add(board);
    g.add(box(1.6, 0.09, 0.12, brassMat, 0, 1.92, -0.06));
    room.add(g);
  }

  // Muse avatars come from the shared rig in plaza3d.js
  // (buildMuseAvatar); only the talking-ring color is local.
  const avatars = new Map();
  const avatarPickMeshes = [];

  // Server clock, fed by setAgents (same contract as the cafe view).
  let clockServerMs = 0;
  let clockPerfMs = 0;
  function serverNow() {
    return clockServerMs ? clockServerMs + (performance.now() - clockPerfMs) : Date.now();
  }

  function buildAvatar(agent) {
    const parts = buildMuseAvatar(agent, { pulseColor: 0x5c7a4e });
    parts.group.traverse((o) => {
      if (o.isMesh && o !== parts.pulse) avatarPickMeshes.push(o);
    });
    return parts;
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
      const w = lobbyToWorld(a.x || 500, a.y || 310);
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
        pill.append(check, nm);
        pill.addEventListener("click", (e) => {
          e.stopPropagation();
          onAgentClick(a.name);
        });
        const bub = document.createElement("div");
        bub.className = "p3d-bub";
        labelsEl.append(pill, bub);
        av = {
          ...parts, key, pill, nm, check, bub,
          target: new THREE.Vector3(w.x, 0, w.z),
          yaw: Math.PI, phase: Math.random() * 6,
          talking: false, bubble: null, name: "", verified: false, sitting: null,
        };
        avatars.set(key, av);
      }
      av.target.set(w.x, 0, w.z);
      av.talking = !!a.talking;
      av.sitting = a.sitting || null;
      if (av.rig) av.rig.setSitting(!!a.sitting);
      av.bubble = a.bubble || null;
      av.name = a.name || "";
      av.verified = a.verified === "verified";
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

  const projV = new THREE.Vector3();
  function updateLabels() {
    const w = container.clientWidth, h = container.clientHeight;
    for (const av of avatars.values()) {
      if (av.nm.textContent !== av.name) av.nm.textContent = av.name;
      av.check.style.display = av.verified ? "" : "none";
      av.pill.classList.toggle("talking", av.talking);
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
  // Tap (not drag) resolves in priority order: muse, portal, desk,
  // open floor. Portal and desk taps also focus the camera on the
  // place; the caller decides what the tap means (Enter bar, check-in).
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
    const pHits = raycaster.intersectObjects(portalPickMeshes, false);
    if (pHits.length) {
      const entry = portalById.get(pHits[0].object.userData.portalId);
      if (entry) return { kind: "portal", portal: entry.def, world: entry.world };
    }
    const dHits = raycaster.intersectObjects(deskPickMeshes, false);
    if (dHits.length) return { kind: "desk", world: new THREE.Vector3(deskW.x, 0, deskW.z) };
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
    const w = lobbyToWorld(serverX, serverY);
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
    const w = lobbyToWorld(serverX, serverY);
    focusGoal = { x: w.x, z: w.z, zoom, yaw: camYaw };
  }

  renderer.domElement.addEventListener("wheel", (e) => {
    e.preventDefault();
    focusGoal = null;
    camZoom = Math.min(ZMAX, Math.max(1, camZoom * Math.exp(-e.deltaY * 0.0015)));
    clampCam();
  }, { passive: false });
  // --- Seat system (server seat registry, 2026-12-30) ------------
  // The server owns the seats: setSeats() receives the room's list
  // (id, x, y, face, table, occupiedBy) from the state payload, and
  // every seat gets an invisible hit disc on the seat top. Hovering
  // a seat draws the placement ring on it - accent for a free seat,
  // muted for an occupied one. Tapping a free seat asks the app
  // (onSeatTap): in walk mode the app sends the sit action for the
  // viewer's muse; otherwise the tap falls through to the normal
  // tap handling. A seated muse renders on its seat: the base is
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
      const w = lobbyToWorld(s.x, s.y);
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
    const w = lobbyToWorld(seat.x, seat.y);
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

  // Tap resolution, exactly the pre-gesture click behavior: a muse
  // first, then whatever the room offers under the finger.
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
      if (hit.kind === "portal") {
        focusRing.visible = false;
        focusOn(hit.portal.x, hit.portal.y, 1.9);
        onPortal(hit.portal);
      } else if (hit.kind === "desk") {
        focusRing.visible = false;
        focusOn(layout.desk.x, layout.desk.y, 1.9);
        onDesk();
      } else if (hit.kind === "floor") {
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
    updateWalkMark(dt);
    timeAcc += dt;
    if (timeAcc >= 1) {
      timeAcc = 0;
      applySceneTime();
    }
    if (!REDUCED_MOTION) {
      const fl = 0.9 + 0.06 * Math.sin(t * 2.1) + 0.04 * Math.sin(t * 5.7);
      for (const pl of sconces) pl.intensity = poolBase * fl;
      if (fireGlowMat) {
        fireGlowMat.emissiveIntensity = 1.5 + 0.35 * Math.sin(t * 7.3) + 0.2 * Math.sin(t * 13.7);
      }
      if (focusRing.visible) {
        const pr = (performance.now() / 1200) % 1;
        focusRing.material.opacity = (0.45 + 0.4 * (1 - pr)) * walkMarkFade();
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
    setSeats,
    // The scene takes its colors from the time of day alone; the UI
    // theme switcher restyles page chrome only. No-op for API parity
    // with the cafe view.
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
