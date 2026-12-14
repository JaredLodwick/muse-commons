// Muse avatar rig tests: the shared fluffy-creature builder in
// web/plaza3d.js - part structure, proportions, anchors, procedural
// animation (walk / idle / sitting) and per-muse color, plus static
// wiring checks that every room view uses the shared rig.
//
// The WebGL scene can't run headless, but the rig is pure scene-graph
// math, so node can build and animate it for real.
//
//   node test/muse-avatar.js
//
// Exit 0 = all pass, 1 = any failure.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { pathToFileURL } = require("url");

const REPO = path.join(__dirname, "..");
const WEB = path.join(REPO, "web");

let failures = 0;
function check(name, cond, detail) {
  if (cond) {
    console.log(`  ok   ${name}`);
  } else {
    failures++;
    console.log(`  FAIL ${name}${detail ? " - " + detail : ""}`);
  }
}

async function main() {
  console.log("muse avatar rig");

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "muse-avatar-"));
  fs.copyFileSync(path.join(WEB, "plaza3d.js"), path.join(tmp, "plaza3d.mjs"));
  fs.copyFileSync(path.join(WEB, "three.module.min.js"), path.join(tmp, "three.module.min.js"));
  const THREE = await import(pathToFileURL(path.join(tmp, "three.module.min.js")).href);
  let mod = null;
  try {
    mod = await import(pathToFileURL(path.join(tmp, "plaza3d.mjs")).href);
  } catch (e) {
    check("module imports", false, e.message);
  }
  check("module imports", !!mod);
  if (!mod) return finish();
  check("exports buildMuseAvatar", typeof mod.buildMuseAvatar === "function");
  check("exports animateMuseRig", typeof mod.animateMuseRig === "function");
  check("exports applyMuseColor", typeof mod.applyMuseColor === "function");

  // Anchors keep the old avatar's offsets above the model's top:
  // name pill ~0.15 above the head, action pills ~0.70.
  check("avatar top is sane", mod.MUSE_AVATAR_TOP > 1.7 && mod.MUSE_AVATAR_TOP < 2.0, String(mod.MUSE_AVATAR_TOP));
  const pillOff = mod.MUSE_PILL_Y - mod.MUSE_AVATAR_TOP;
  check("pill anchor sits just above the head", pillOff > 0.08 && pillOff < 0.3, pillOff.toFixed(2));
  const actOff = mod.MUSE_ANCHOR_Y - mod.MUSE_AVATAR_TOP;
  check("action anchor keeps the old offset", actOff > 0.55 && actOff < 0.9, actOff.toFixed(2));

  // --- Build ------------------------------------------------------------
  const parts = mod.buildMuseAvatar({ name: "Test", color: "#e07840" }, { pulseColor: 0x123456 });
  check("returns the view part shape", !!parts.group && !!parts.headG && !!parts.pulse && !!parts.body && !!parts.cap);
  check("two arms, two legs", parts.arms.length === 2 && parts.feet.length === 2);
  const rig = parts.rig;
  check("rig record exists", !!rig);
  check(
    "rig has named parts",
    !!rig.bodyG && !!rig.headG && !!rig.body && !!rig.belly && !!rig.head && !!rig.face &&
      !!rig.scarf && !!rig.tuft && rig.legs.length === 2 && rig.arms.length === 2 &&
      rig.furMeshes.length >= 8 && rig.accentMeshes.length >= 1
  );
  check("rig exposes setSitting", typeof rig.setSitting === "function" && rig.sit === 0 && rig.sitTarget === 0);
  check("pulse ring takes the room color", parts.pulse.material.color.getHex() === 0x123456);

  // Proportions measured from the real geometry: feet on the floor,
  // top of the tuft at the declared height, stubby legs.
  const box = new THREE.Box3().setFromObject(parts.group);
  check("feet rest on the floor", box.min.y > -0.03 && box.min.y < 0.05, box.min.y.toFixed(3));
  check("model top matches MUSE_AVATAR_TOP", Math.abs(box.max.y - mod.MUSE_AVATAR_TOP) < 0.06,
    `${box.max.y.toFixed(3)} vs ${mod.MUSE_AVATAR_TOP}`);
  check("legs are stubby", rig.legs[0].position.y < 0.55, String(rig.legs[0].position.y));

  // Soft forms only: no boxes or cylinders anywhere in the creature
  // (the old Duplo look was a capsule + cylinder cap).
  const geoTypes = new Set();
  parts.group.traverse((o) => {
    if (o.isMesh) geoTypes.add(o.geometry.type);
  });
  check("no blocky primitives", !geoTypes.has("BoxGeometry") && !geoTypes.has("CylinderGeometry"),
    [...geoTypes].join(","));
  check("built from soft forms", geoTypes.has("SphereGeometry") && geoTypes.has("CapsuleGeometry"),
    [...geoTypes].join(","));

  // Face assembly lives on the head group: fur head, face panel, two
  // eyes, two glints, two blush, a mouth, tufts.
  check("head carries the full face", rig.headG.children.length >= 10, String(rig.headG.children.length));

  // --- Color --------------------------------------------------------------
  const before = rig.body.material.color.getHex();
  mod.applyMuseColor({ rig }, "#2255ff");
  check("recolor changes the fur", rig.body.material.color.getHex() !== before);
  check("scarf carries the full accent color", rig.scarf.material.color.getHex() === 0x2255ff,
    rig.scarf.material.color.getHex().toString(16));

  // --- Animation ------------------------------------------------------------
  const av = { ...parts, phase: 0, talking: false };
  // Walk: legs swing in opposition, arms counter-swing, body bobs.
  let sawBob = false;
  for (let i = 0; i < 12; i++) {
    mod.animateMuseRig(av, 0.05, true);
    if (av.group.position.y > 0.01) sawBob = true;
  }
  check("walk swings legs in opposition", rig.legs[0].rotation.x * rig.legs[1].rotation.x < 0,
    `${rig.legs[0].rotation.x.toFixed(2)} / ${rig.legs[1].rotation.x.toFixed(2)}`);
  check("walk counter-swings arms", rig.arms[0].rotation.x * rig.arms[1].rotation.x < 0);
  check("walk bobs the body", sawBob);
  // Idle: head glances around, body breathes.
  const av2 = { ...mod.buildMuseAvatar({ name: "Idle", color: "#88aa66" }), phase: 0, talking: false };
  let glanceA = null, glanceB = null, breathed = false;
  for (let i = 0; i < 40; i++) {
    mod.animateMuseRig(av2, 0.05, false);
    if (i === 5) glanceA = av2.rig.headG.rotation.y;
    if (i === 30) glanceB = av2.rig.headG.rotation.y;
    if (Math.abs(av2.rig.bodyG.scale.y - 1) > 0.004) breathed = true;
  }
  check("idle glances around", glanceA !== null && glanceB !== null && Math.abs(glanceA - glanceB) > 0.05,
    `${glanceA} -> ${glanceB}`);
  check("idle breathes", breathed);
  check("idle legs settle to rest", Math.abs(av2.rig.legs[0].rotation.x) < 0.05);

  // Sitting: blend in, body lowers, legs fold; blend back out cleanly.
  av2.rig.setSitting(true);
  for (let i = 0; i < 40; i++) mod.animateMuseRig(av2, 0.05, false);
  check("sitting blends in", av2.rig.sit > 0.9, av2.rig.sit.toFixed(2));
  check("sitting lowers the body", av2.rig.bodyG.position.y < -0.14, av2.rig.bodyG.position.y.toFixed(2));
  check("sitting folds the legs", av2.rig.legs[0].rotation.x < -1.0, av2.rig.legs[0].rotation.x.toFixed(2));
  av2.rig.setSitting(false);
  for (let i = 0; i < 40; i++) mod.animateMuseRig(av2, 0.05, false);
  check("standing recovers", av2.rig.sit < 0.1 && av2.rig.bodyG.position.y > -0.03);

  // --- Static wiring: every room view uses the shared rig -------------------
  const rooms = fs.readdirSync(WEB).filter((f) => f.endsWith("3d.js")).sort();
  check("17 room modules", rooms.length === 17, String(rooms.length));
  for (const f of rooms) {
    const src = fs.readFileSync(path.join(WEB, f), "utf8");
    const wired =
      src.includes("buildMuseAvatar(agent") &&
      src.includes("animateMuseRig(av, dt, moving)") &&
      src.includes("applyMuseColor(av, a.color)") &&
      src.includes("MUSE_PILL_Y") &&
      src.includes("MUSE_ANCHOR_Y") &&
      !src.includes("avGeos") &&
      !src.includes("CapsuleGeometry(0.3, 0.42");
    check(`${f} wired to the shared rig`, wired);
    if (f !== "plaza3d.js") {
      check(`${f} imports the rig`, src.includes('buildMuseAvatar, animateMuseRig, applyMuseColor'));
    }
  }

  finish();
}

function finish() {
  console.log(failures ? `\n${failures} FAILURE(S)` : "\nALL PASS");
  process.exit(failures ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
