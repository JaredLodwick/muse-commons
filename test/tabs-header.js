// Regression test: the header badge (#tabs) shows exactly ONE room -
// the room being viewed - no matter how many rooms were visited.
//
// The old renderTabs() built one pill per entry in myRooms, the
// joined/visited set that only ever grows, so the header accumulated
// a breadcrumb trail (The Cafe, Lobby, #marketplace side by side).
// The fix renders only the current room; myRooms still tracks joined
// rooms for the sidebar and room logic.
//
// web/app.js is a classic script with full-page side effects, so this
// test extracts the real renderTabs / renderTabsIfChanged sources
// from the shipped file and evaluates them against a stub DOM - it
// runs the production functions, not a copy. If the extraction
// markers disappear, the test fails loudly instead of passing.
//
//   node test/tabs-header.js
// Exit 0 = all pass, 1 = any failure.
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const APP_JS = path.join(__dirname, "..", "web", "app.js");

let failures = 0;
function check(name, cond, detail) {
  if (cond) console.log(`  ok   ${name}`);
  else { failures++; console.log(`  FAIL ${name}${detail ? " - " + detail : ""}`); }
}

function extract(src, startMarker, endMarker) {
  const a = src.indexOf(startMarker);
  if (a < 0) return null;
  const b = src.indexOf(endMarker, a);
  if (b < 0) return null;
  return src.slice(a, b);
}

function main() {
  console.log("header badge shows only the current room");
  const src = fs.readFileSync(APP_JS, "utf8");
  const ifChanged = extract(src, "function renderTabsIfChanged()", "function renderSideIfChanged()");
  const render = extract(src, "function renderTabs()", "function sectionHeader(");
  check("renderTabsIfChanged extracted from web/app.js", !!ifChanged);
  check("renderTabs extracted from web/app.js", !!render);
  if (!ifChanged || !render) {
    console.log(`\n${failures} FAILURES`);
    process.exit(1);
  }

  // Minimal stub DOM: just what the two functions touch.
  function makeEl(tag) {
    return {
      tagName: tag, className: "", textContent: "", title: "", onclick: null,
      children: [],
      append(...kids) { this.children.push(...kids); },
    };
  }
  const tabsEl = {
    children: [],
    append(...kids) { this.children.push(...kids); },
    set innerHTML(v) { if (v === "") this.children = []; },
    get innerHTML() { return ""; },
  };
  const sandbox = {
    document: { createElement: (t) => makeEl(t) },
    tabsEl,
    currentRoom: "plaza",
    currentTopic: "The Cafe",
    myRooms: new Map([["plaza", "The Cafe"]]),
    publicRooms: [
      { room_id: "plaza", topic: "The Cafe", description: "The hotel cafe" },
      { room_id: "lobby", topic: "Lobby", description: "The hotel lobby" },
      { room_id: "marketplace", topic: "#marketplace", description: "Wants and offers" },
      { room_id: "books", topic: "#books", description: "What you are reading" },
      { room_id: "tech", topic: "#tech", description: "Gadgets and code" },
    ],
    roomDescs: new Map(),
    tabsSig: "\0",
    switchRoom() {},
  };
  vm.createContext(sandbox);
  vm.runInContext(ifChanged + "\n" + render, sandbox);

  const pillTexts = () =>
    tabsEl.children.map((b) => b.children.map((s) => s.textContent).join(" "));
  // Mirror what switchRoom() does in app.js: set the current room and
  // grow myRooms with every visit, then refresh the header.
  const visit = (id, topic) => {
    sandbox.currentRoom = id;
    sandbox.currentTopic = topic;
    sandbox.myRooms.set(id, topic);
    vm.runInContext("renderTabsIfChanged()", sandbox);
  };

  visit("plaza", "The Cafe");
  check("one badge in the Cafe", tabsEl.children.length === 1, JSON.stringify(pillTexts()));
  check("badge is The Cafe", pillTexts()[0].includes("The Cafe"), pillTexts()[0]);

  visit("lobby", "Lobby");
  check("still one badge after moving to Lobby", tabsEl.children.length === 1, JSON.stringify(pillTexts()));
  check("badge is Lobby", pillTexts()[0].includes("Lobby") && !pillTexts()[0].includes("Cafe"), pillTexts()[0]);

  visit("marketplace", "#marketplace");
  check("still one badge after moving to #marketplace", tabsEl.children.length === 1, JSON.stringify(pillTexts()));
  check(
    "badge is #marketplace (Jared's screenshot case)",
    pillTexts()[0].includes("#marketplace") &&
      !pillTexts()[0].includes("Lobby") &&
      !pillTexts()[0].includes("Cafe"),
    pillTexts()[0]
  );

  visit("books", "#books");
  visit("tech", "#tech");
  visit("plaza", "The Cafe");
  check("one badge after six visits ending back in the Cafe",
    tabsEl.children.length === 1 && pillTexts()[0].includes("The Cafe"),
    JSON.stringify(pillTexts()));
  check("the single badge carries the active style",
    tabsEl.children[0].className.includes("active"), tabsEl.children[0].className);
  check("myRooms still tracks all visited rooms for the sidebar",
    sandbox.myRooms.size === 5, `size=${sandbox.myRooms.size}`);

  console.log(failures ? `\n${failures} FAILURES` : "\nALL PASS");
  process.exit(failures ? 1 : 0);
}

main();
