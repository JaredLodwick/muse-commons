// Mobile thumb joystick tests: the pure stick state machine in
// web/joystick.js, imported headless (the module must not touch
// window/document at module scope).
//
// Covers Jared's engagement spec: a press engages only if it starts on
// the circle; once engaged, dragging outside the circle keeps movement
// going with the vector clamped at the rim; release stops movement
// fully; after release only a fresh press on the circle re-engages.
//
//   node test/joystick.js
//
// Exit 0 = all pass, 1 = any failure.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { pathToFileURL } = require("url");

const REPO = path.join(__dirname, "..");

let failures = 0;
function check(name, cond, detail) {
  if (cond) {
    console.log(`  ok   ${name}`);
  } else {
    failures++;
    console.log(`  FAIL ${name}${detail ? " - " + detail : ""}`);
  }
}

const near = (a, b) => Math.abs(a - b) < 1e-9;
const isZero = (v) => near(v.x, 0) && near(v.y, 0);

async function main() {
  console.log("thumb joystick state machine");

  // The module imports under node (copied to .mjs like the other web
  // module tests; browsers load the .js bytes directly).
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "joystick-"));
  fs.copyFileSync(path.join(REPO, "web", "joystick.js"), path.join(tmp, "joystick.mjs"));
  let mod = null;
  try {
    mod = await import(pathToFileURL(path.join(tmp, "joystick.mjs")).href);
  } catch (e) {
    check("module imports headless", false, e.message);
  }
  check("module imports headless", !!mod);
  check("exports createStick", !!mod && typeof mod.createStick === "function");
  check("exports attachJoystick", !!mod && typeof mod.attachJoystick === "function");
  fs.rmSync(tmp, { recursive: true, force: true });
  if (!mod) {
    console.log(`${failures} FAILURE(S)`);
    process.exit(1);
  }

  const R = 50;

  // 1. Press inside the circle engages; vector matches the press point.
  {
    const s = mod.createStick({ radius: R });
    check("starts disengaged with zero vector", !s.engaged && isZero(s.vector));
    check("press inside circle engages", s.press(10, 0) === true && s.engaged === true);
    check("vector reflects press point", near(s.vector.x, 0.2) && near(s.vector.y, 0), JSON.stringify(s.vector));
  }

  // 2. Vector grows with the drag, up to full deflection at the rim.
  {
    const s = mod.createStick({ radius: R });
    s.press(0, 0);
    s.move(25, 0);
    check("half drag gives half vector", near(s.vector.x, 0.5) && near(s.vector.y, 0), JSON.stringify(s.vector));
    s.move(50, 0);
    check("rim drag gives full vector", near(s.vector.x, 1) && near(s.vector.y, 0), JSON.stringify(s.vector));
    s.move(0, 25);
    check("down drag gives positive y (y-down)", near(s.vector.x, 0) && near(s.vector.y, 0.5), JSON.stringify(s.vector));
  }

  // 3. Dragging far outside the circle keeps the stick engaged, with
  // the vector clamped at the rim (magnitude 1, direction preserved).
  {
    const s = mod.createStick({ radius: R });
    s.press(5, 5);
    s.move(500, 0);
    check("far outside drag stays engaged", s.engaged === true);
    check("far outside vector clamps to rim", near(s.vector.x, 1) && near(s.vector.y, 0), JSON.stringify(s.vector));
    s.move(300, 400);
    const mag = Math.hypot(s.vector.x, s.vector.y);
    check("diagonal outside drag clamps magnitude to 1", near(mag, 1), String(mag));
    check("diagonal direction preserved", near(s.vector.x, 0.6) && near(s.vector.y, 0.8), JSON.stringify(s.vector));
    check("knob offset clamps to radius", near(Math.hypot(s.offset.x, s.offset.y), R), JSON.stringify(s.offset));
  }

  // 4. Release stops movement fully: zero vector, disengaged.
  {
    const s = mod.createStick({ radius: R });
    s.press(0, 0);
    s.move(40, 0);
    s.release();
    check("release disengages", s.engaged === false);
    check("release zeroes the vector", isZero(s.vector), JSON.stringify(s.vector));
    check("release zeroes the knob offset", isZero(s.offset), JSON.stringify(s.offset));
  }

  // 5. Move without a press does nothing.
  {
    const s = mod.createStick({ radius: R });
    s.move(30, 0);
    check("move without press does not engage", s.engaged === false);
    check("move without press keeps zero vector", isZero(s.vector), JSON.stringify(s.vector));
  }

  // 6. A press starting outside the circle does not engage, and the
  // drag that follows (even into the circle) does not engage either.
  {
    const s = mod.createStick({ radius: R });
    check("press outside circle does not engage", s.press(80, 0) === false && s.engaged === false);
    s.move(10, 0);
    check("dragging into the circle still does not engage", s.engaged === false && isZero(s.vector));
  }

  // 7. After release, a move alone does not re-engage; only a fresh
  // press on the circle does.
  {
    const s = mod.createStick({ radius: R });
    s.press(0, 0);
    s.move(50, 0);
    s.release();
    s.move(20, 0);
    check("move after release does not re-engage", s.engaged === false && isZero(s.vector));
    check("fresh press on circle re-engages", s.press(5, 5) === true && s.engaged === true);
    s.move(0, -50);
    check("re-engaged stick moves again", near(s.vector.x, 0) && near(s.vector.y, -1), JSON.stringify(s.vector));
  }

  // 8. Boundary: a press exactly on the rim engages.
  {
    const s = mod.createStick({ radius: R });
    check("press exactly on rim engages", s.press(R, 0) === true && s.engaged === true);
    check("rim press gives full vector", near(s.vector.x, 1) && near(s.vector.y, 0), JSON.stringify(s.vector));
  }

  if (failures) {
    console.log(`${failures} FAILURE(S)`);
    process.exit(1);
  }
  console.log("all joystick checks passed");
}

main().catch((e) => {
  console.error("ERROR", e);
  process.exit(1);
});
