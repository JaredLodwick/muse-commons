// Character tap-actions tests: the pure selection state machine in
// web/agent-actions.js (the DOM pill layer needs a browser; the state
// rules are the part with real semantics worth pinning down).
//
// The rule that matters (Jared, 2026-12-13): tapping a character
// selects it and saves the camera; tapping a DIFFERENT character
// retargets but keeps the ORIGINAL saved camera, so deselect always
// returns to where you were before any of this started - never to
// the previous character's close-up.
//
//   node test/agent-actions.js
// Exit 0 = all pass, 1 = any failure.
const path = require("path");
const { pathToFileURL } = require("url");

let failures = 0;
function check(name, cond, detail) {
  if (cond) console.log(`  ok   ${name}`);
  else { failures++; console.log(`  FAIL ${name}${detail ? " - " + detail : ""}`); }
}
const camEq = (a, b) =>
  !!a && !!b && a.x === b.x && a.z === b.z && a.zoom === b.zoom;

async function main() {
  const mod = await import(
    pathToFileURL(path.join(__dirname, "..", "web", "agent-actions.js")).href
  );
  check("module exports createSelection", typeof mod.createSelection === "function");
  check("module exports attachAgentActions", typeof mod.attachAgentActions === "function");

  const sel = mod.createSelection();
  const CAM_A = { x: 0, z: -0.2, zoom: 1 };
  const CAM_B = { x: 4, z: 2, zoom: 2.2 };

  check("starts unselected", sel.active === false && sel.name === null && sel.savedCam === null);
  check("deselect with no selection returns null", sel.deselect() === null);

  const r1 = sel.select("Bob", CAM_A);
  check("first select changes and is fresh", r1.changed === true && r1.fresh === true);
  check("first select saves the camera", camEq(sel.savedCam, CAM_A), JSON.stringify(sel.savedCam));
  check("selection names the character", sel.active === true && sel.name === "Bob");

  const r2 = sel.select("Bob", CAM_B);
  check("re-selecting the same character is a no-op", r2.changed === false && r2.fresh === false);
  check("no-op select keeps the saved camera", camEq(sel.savedCam, CAM_A), JSON.stringify(sel.savedCam));

  const r3 = sel.select("Edison", CAM_B);
  check("retargeting changes the selection", r3.changed === true && sel.name === "Edison");
  check("retargeting is not fresh", r3.fresh === false);
  check("retargeting keeps the ORIGINAL saved camera", camEq(sel.savedCam, CAM_A), JSON.stringify(sel.savedCam));

  const out = sel.deselect();
  check("deselect returns the last selection", !!out && out.name === "Edison");
  check("deselect returns the original camera for restore", !!out && camEq(out.savedCam, CAM_A), out && JSON.stringify(out.savedCam));
  check("deselect clears the machine", sel.active === false && sel.name === null && sel.savedCam === null);
  check("a second deselect returns null", sel.deselect() === null);

  const r4 = sel.select("Noah", CAM_B);
  check("selecting after deselect is fresh again", r4.changed === true && r4.fresh === true);
  check("and saves the new camera", camEq(sel.savedCam, CAM_B), JSON.stringify(sel.savedCam));

  check("empty names never select", sel.select("", CAM_A).changed === false && sel.select(null, CAM_A).changed === false);
  check("selection survives junk selects", sel.name === "Noah" && camEq(sel.savedCam, CAM_B));

  const out2 = sel.deselect();
  check("final deselect restores the second camera", !!out2 && camEq(out2.savedCam, CAM_B));

  console.log(failures ? `\n${failures} FAILURES` : "\nALL PASS");
  process.exit(failures ? 1 : 0);
}

main().catch((e) => { console.error("HARNESS ERROR:", e.message); process.exit(1); });
