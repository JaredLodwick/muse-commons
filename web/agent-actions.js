// agent-actions.js - character tap actions for the 3D room views.
//
// Tapping another muse no longer opens their profile sheet directly.
// Instead the tap SELECTS the character: two pill buttons float above
// it, anchored to it as it moves - "View profile" and "Chat" - and the
// camera glides in closer. Tapping anywhere off the character
// deselects: the pills hide and the camera glides back to exactly
// where it was before the tap. Video-game rules (Jared, 2026-12-13).
//
// Two layers, mirroring joystick.js:
//
//   createSelection()   - pure, DOM-free selection state machine: who
//                         is selected, and the camera state saved when
//                         the selection began. Importable in node for
//                         headless tests (no window/document at
//                         module scope anywhere in this file).
//   attachAgentActions() - DOM layer: renders the two pills into a
//                         host element (the room stage) and reports
//                         button taps through callbacks. The app owns
//                         positioning (it asks the room view for the
//                         character's projected screen point each
//                         frame) and all camera work.
//
// Selection semantics:
//   - The FIRST tap (no active selection) saves the camera state.
//     That saved state is the one deselect restores.
//   - Tapping a DIFFERENT character retargets the selection but keeps
//     the ORIGINAL saved camera - "back" means back to before any of
//     this started, not to the previous character's close-up.
//   - Tapping the selected character again is a no-op (it stays
//     selected; the app may re-focus).
//   - Deselect returns { name, savedCam } once and clears both.

// ---------------------------------------------------------------------
// Pure layer
// ---------------------------------------------------------------------

// What a floor tap in a 3D room means, decided at tap time
// (Jared, 2026-12-13): on DESKTOP (a fine primary pointer - mouse or
// trackpad) there is no movement joystick; a paired viewer's floor
// click instead sends their own muse walking to the clicked spot
// ("walk"). Everywhere else - touch devices, and unpaired visitors
// on any device - a floor tap keeps the original meaning: glide the
// camera to the spot and look ("focus"). The room views consult this
// (via the app's walkTap predicate) before starting their glide, and
// the app sends {type:"walk_to"} only in walk mode.
export function floorTapMode({ finePointer = false, paired = false } = {}) {
  return finePointer && paired ? "walk" : "focus";
}

export function createSelection() {
  let name = null;
  let savedCam = null;
  return {
    // Select `n`. `cam` is the camera state to restore on deselect;
    // it is only recorded when this tap STARTS a selection - later
    // retargets deliberately keep the first saved state.
    // Returns { changed, fresh, name, savedCam }.
    select(n, cam) {
      if (!n || typeof n !== "string") {
        return { changed: false, fresh: false, name, savedCam };
      }
      if (name === n) {
        return { changed: false, fresh: false, name, savedCam };
      }
      const fresh = name === null;
      if (fresh) savedCam = cam || null;
      name = n;
      return { changed: true, fresh, name, savedCam };
    },
    // End the selection. Returns { name, savedCam } for the selection
    // that just ended, or null if nothing was selected.
    deselect() {
      if (name === null) return null;
      const out = { name, savedCam };
      name = null;
      savedCam = null;
      return out;
    },
    get name() {
      return name;
    },
    get savedCam() {
      return savedCam;
    },
    get active() {
      return name !== null;
    },
  };
}

// ---------------------------------------------------------------------
// DOM layer (browser only - nothing here runs at module scope)
// ---------------------------------------------------------------------

const ICON_PROFILE =
  '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="8" r="3.6"/><path d="M5 19.5c1.2-3.2 3.9-4.8 7-4.8s5.8 1.6 7 4.8"/></svg>';
const ICON_CHAT =
  '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 11.5a8.5 8.5 0 0 1-8.5 8.5c-1.5 0-3-.4-4.2-1.1L3 20l1.1-5.3A8.5 8.5 0 1 1 21 11.5z"/></svg>';

// attachAgentActions(hostEl, { onProfile, onChat }) ->
//   { element, show, hide, place, unplace, setChatLocked, destroy }
//
// show(name, { self, chatLocked }): arm the pills for `name`. With
// self:true the Chat button is hidden (a muse cannot be sent to chat
// with itself). With chatLocked:true the Chat button renders dimmed;
// tapping it still fires onChat - the app decides what a locked tap
// means (the pairing modal, same as the locked joystick).
// place(x, y): position the stack's bottom-center at stage px (x, y)
// and make it visible. unplace(): hide without disarming (character
// momentarily off-screen). hide(): disarm entirely.
export function attachAgentActions(hostEl, { onProfile, onChat } = {}) {
  if (!hostEl || typeof document === "undefined") {
    throw new Error("attachAgentActions needs a host element in a browser");
  }
  const emitProfile = typeof onProfile === "function" ? onProfile : () => {};
  const emitChat = typeof onChat === "function" ? onChat : () => {};

  const root = document.createElement("div");
  root.className = "mc-agent-actions";
  root.setAttribute("role", "group");
  root.setAttribute("aria-label", "Character actions");
  root.style.cssText = [
    "position:absolute",
    "left:0",
    "top:0",
    "display:none",
    "flex-direction:column",
    "align-items:center",
    "gap:6px",
    "pointer-events:none",
    "z-index:30",
    "will-change:transform",
  ].join(";");

  function makeButton(act, icon, label) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "mc-agent-action";
    b.dataset.act = act;
    b.style.cssText = [
      "pointer-events:auto",
      "display:flex",
      "align-items:center",
      "gap:7px",
      "padding:7px 14px",
      "border-radius:999px",
      "border:1px solid var(--line, rgba(20,16,25,0.18))",
      "background:var(--card, #fff)",
      "color:var(--ink, #241f2e)",
      "font:600 13px var(--sans, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif)",
      "box-shadow:var(--shadow, 0 4px 16px rgba(0,0,0,0.25))",
      "cursor:pointer",
      "white-space:nowrap",
    ].join(";");
    const ic = document.createElement("span");
    ic.style.cssText = "display:inline-flex; flex:none";
    ic.innerHTML = icon;
    const tx = document.createElement("span");
    tx.textContent = label;
    b.append(ic, tx);
    // A press on a pill must never reach the room canvas underneath
    // (it would read as a background tap and deselect).
    b.addEventListener("pointerdown", (e) => e.stopPropagation());
    b.addEventListener("click", (e) => {
      e.stopPropagation();
      if (!current) return;
      if (act === "profile") emitProfile(current);
      else emitChat(current);
    });
    return b;
  }

  const profileBtn = makeButton("profile", ICON_PROFILE, "View profile");
  const chatBtn = makeButton("chat", ICON_CHAT, "Chat");
  root.append(profileBtn, chatBtn);
  hostEl.appendChild(root);

  let current = null;
  let placed = false;

  function draw() {
    root.style.display = current && placed ? "flex" : "none";
  }

  return {
    element: root,
    show(name, opts = {}) {
      current = name || null;
      chatBtn.style.display = opts.self ? "none" : "";
      this.setChatLocked(!!opts.chatLocked);
      draw();
    },
    hide() {
      current = null;
      placed = false;
      draw();
    },
    place(x, y) {
      root.style.transform =
        `translate(-50%,-100%) translate(${Math.round(x)}px,${Math.round(y)}px)`;
      placed = true;
      draw();
    },
    unplace() {
      placed = false;
      draw();
    },
    setChatLocked(v) {
      chatBtn.style.opacity = v ? "0.55" : "";
      chatBtn.setAttribute("aria-disabled", v ? "true" : "false");
    },
    get name() {
      return current;
    },
    destroy() {
      root.remove();
    },
  };
}
