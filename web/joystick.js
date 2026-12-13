// joystick.js - shared virtual thumb joystick for the 3D room view.
//
// Touch devices get a small fixed circle at the bottom-left of the room
// stage; dragging from it moves your own Muse around the room. Two
// layers:
//
//   createStick()    - pure, DOM-free stick state machine. Importable in
//                      node for headless tests (no window/document at
//                      module scope anywhere in this file).
//   attachJoystick() - DOM layer: renders the control into a host
//                      element and reports a normalized vector through
//                      onVector(x, y), y-down screen space.
//
// Engagement semantics (Jared's spec):
//   - A press engages ONLY if it starts on the circle.
//   - Once engaged, dragging outside the circle keeps movement going;
//     the vector clamps at the rim while the finger stays down.
//   - Release (finger up) stops movement fully.
//   - After release, movement restarts only with a NEW press on the
//     circle. A drag that begins outside never engages.

// ---------------------------------------------------------------------
// Pure layer
// ---------------------------------------------------------------------

// Coordinates passed to press/move are relative to the stick center
// unless centerX/centerY options say otherwise.
//
//   const stick = createStick({ radius: 56 });
//   stick.press(x, y)  -> true if the press engaged
//   stick.move(x, y)   -> current vector { x, y }
//   stick.release()
//   stick.engaged      -> boolean
//   stick.vector       -> { x, y } normalized, magnitude <= 1, y-down
//   stick.offset       -> { x, y } knob displacement in px, clamped
//                         to the rim (what the DOM layer draws)
export function createStick({ radius = 48, centerX = 0, centerY = 0 } = {}) {
  const r = Math.max(1, radius);
  let engaged = false;
  let ox = 0; // clamped knob offset, px, relative to center
  let oy = 0;

  function clampToRim(dx, dy) {
    const d = Math.hypot(dx, dy);
    if (d <= r || d === 0) return { x: dx, y: dy };
    const s = r / d;
    return { x: dx * s, y: dy * s };
  }

  const stick = {
    press(x, y) {
      const dx = x - centerX;
      const dy = y - centerY;
      // Only a press that starts ON the circle engages. A press outside
      // leaves the stick disengaged, and later moves do nothing until a
      // fresh press lands on the circle.
      if (Math.hypot(dx, dy) > r) {
        engaged = false;
        ox = 0;
        oy = 0;
        return false;
      }
      engaged = true;
      const c = clampToRim(dx, dy);
      ox = c.x;
      oy = c.y;
      return true;
    },
    move(x, y) {
      if (!engaged) return stick.vector;
      // Engaged drags may leave the circle: the offset clamps at the
      // rim and movement continues while the finger stays down.
      const c = clampToRim(x - centerX, y - centerY);
      ox = c.x;
      oy = c.y;
      return stick.vector;
    },
    release() {
      engaged = false;
      ox = 0;
      oy = 0;
    },
    get engaged() {
      return engaged;
    },
    get vector() {
      if (!engaged) return { x: 0, y: 0 };
      return { x: ox / r, y: oy / r };
    },
    get offset() {
      return { x: ox, y: oy };
    },
    get radius() {
      return r;
    },
  };
  return stick;
}

// ---------------------------------------------------------------------
// DOM layer (browser only - nothing here runs at module scope)
// ---------------------------------------------------------------------

// attachJoystick(hostEl, { onVector, size, onLockedTap }) ->
//   { element, stick, setLocked, destroy }
//
// Renders a circle control pinned to the bottom-left of hostEl (the
// host should be the positioned room stage). Pointer Events with
// pointer capture plus window-level move/up listeners keep tracking
// alive when the finger drags off the circle. Only presses that land
// on the control itself are listened for, so taps elsewhere on the
// canvas are untouched.
//
// onVector(x, y) fires with the normalized vector (each axis -1..1,
// magnitude <= 1, y-down screen space) whenever it changes while
// engaged, and once with (0, 0) on release.
//
// Locked mode (setLocked(true)): the stick stays VISIBLE but greyed,
// with a "Pair with your muse to steer" hint - discoverability for
// unpaired visitors. A press on a locked stick never engages and
// never emits a vector; it calls onLockedTap instead (the web app
// opens the pairing modal). Steering itself is unchanged and still
// requires the paired session end to end.
export function attachJoystick(hostEl, { onVector, size = 112, onLockedTap } = {}) {
  if (!hostEl || typeof document === "undefined") {
    throw new Error("attachJoystick needs a host element in a browser");
  }
  const emit = typeof onVector === "function" ? onVector : () => {};
  const lockedTap = typeof onLockedTap === "function" ? onLockedTap : () => {};
  const diameter = Math.max(56, size);
  const radius = diameter / 2;
  const knobSize = Math.round(diameter * 0.44);
  const stick = createStick({ radius });

  const root = document.createElement("div");
  root.className = "mc-joystick";
  root.setAttribute("role", "application");
  root.setAttribute("aria-label", "Move joystick");
  root.style.cssText = [
    "position:absolute",
    "left:18px",
    "bottom:18px",
    `width:${diameter}px`,
    `height:${diameter}px`,
    "border-radius:50%",
    "background:rgba(20,16,25,0.38)",
    "border:2px solid rgba(255,255,255,0.55)",
    "box-shadow:0 4px 16px rgba(0,0,0,0.30)",
    "touch-action:none",
    "user-select:none",
    "-webkit-user-select:none",
    "z-index:30",
    "cursor:pointer",
  ].join(";");

  const knob = document.createElement("div");
  knob.className = "mc-joystick-knob";
  knob.style.cssText = [
    "position:absolute",
    `left:${(diameter - knobSize) / 2}px`,
    `top:${(diameter - knobSize) / 2}px`,
    `width:${knobSize}px`,
    `height:${knobSize}px`,
    "border-radius:50%",
    "background:rgba(255,255,255,0.78)",
    "border:2px solid rgba(20,16,25,0.25)",
    "box-shadow:0 2px 8px rgba(0,0,0,0.30)",
    "pointer-events:none",
    "will-change:transform",
  ].join(";");
  root.appendChild(knob);

  // Hint pill shown only in locked mode, floating above the circle.
  const hint = document.createElement("div");
  hint.className = "mc-joystick-hint";
  hint.textContent = "Pair with your muse to steer";
  hint.style.cssText = [
    "position:absolute",
    "left:50%",
    "transform:translateX(-50%)",
    `bottom:${diameter + 10}px`,
    "padding:4px 10px",
    "border-radius:999px",
    "background:rgba(20,16,25,0.72)",
    "color:#fff",
    "font-size:11.5px",
    "font-family:inherit",
    "white-space:nowrap",
    "pointer-events:none",
    "display:none",
  ].join(";");
  root.appendChild(hint);
  hostEl.appendChild(root);

  let locked = false;
  function setLocked(v) {
    locked = !!v;
    // Locking mid-drag (say the link token was just rejected) stops
    // steering at once: release the stick and emit the zero vector.
    if (locked && activePointerId !== null) onUp(null);
    root.style.opacity = locked ? "0.55" : "";
    knob.style.background = locked
      ? "rgba(255,255,255,0.45)"
      : "rgba(255,255,255,0.78)";
    hint.style.display = locked ? "" : "none";
    root.setAttribute("aria-disabled", locked ? "true" : "false");
  }

  let activePointerId = null;
  let lastX = 0;
  let lastY = 0;

  function sendVector(v, force) {
    if (!force && Math.abs(v.x - lastX) < 1e-4 && Math.abs(v.y - lastY) < 1e-4) return;
    lastX = v.x;
    lastY = v.y;
    emit(v.x, v.y);
  }

  function drawKnob() {
    const o = stick.offset;
    knob.style.transform = `translate(${o.x}px, ${o.y}px)`;
    root.style.background = stick.engaged
      ? "rgba(20,16,25,0.52)"
      : "rgba(20,16,25,0.38)";
  }

  // Pointer position relative to the control's center, in px.
  function rel(e) {
    const rect = root.getBoundingClientRect();
    return {
      x: e.clientX - (rect.left + rect.width / 2),
      y: e.clientY - (rect.top + rect.height / 2),
    };
  }

  function onMove(e) {
    if (activePointerId === null || e.pointerId !== activePointerId) return;
    const p = rel(e);
    sendVector(stick.move(p.x, p.y), false);
    drawKnob();
    if (e.cancelable) e.preventDefault();
  }

  function onUp(e) {
    if (activePointerId === null || (e && e.pointerId !== activePointerId)) return;
    activePointerId = null;
    stick.release();
    drawKnob();
    lastX = 0;
    lastY = 0;
    emit(0, 0);
    window.removeEventListener("pointermove", onMove);
    window.removeEventListener("pointerup", onUp);
    window.removeEventListener("pointercancel", onUp);
  }

  function onDown(e) {
    if (locked) {
      // Discoverability tap: never engage, never emit a vector. The
      // app decides what a tap on the locked stick means (pairing).
      lockedTap();
      if (e.cancelable) e.preventDefault();
      e.stopPropagation();
      return;
    }
    if (activePointerId !== null) return; // one finger drives the stick
    const p = rel(e);
    if (!stick.press(p.x, p.y)) return; // started off the circle: no engage
    activePointerId = e.pointerId;
    try {
      root.setPointerCapture(e.pointerId);
    } catch (err) {
      /* capture is a bonus; the window listeners below still track */
    }
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    sendVector(stick.vector, true);
    drawKnob();
    if (e.cancelable) e.preventDefault();
    e.stopPropagation();
  }

  root.addEventListener("pointerdown", onDown);

  return {
    element: root,
    stick,
    setLocked,
    destroy() {
      onUp(null);
      root.removeEventListener("pointerdown", onDown);
      root.remove();
    },
  };
}
