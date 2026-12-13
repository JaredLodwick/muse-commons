# Muse Commons 3D Asset Catalog

Step one toward interactive furniture (sitting on chairs and barstools is the first named target): a complete inventory of what the 17 room modules actually build today, classified function-first so it can seed a real asset system.

- Machine-readable version: `docs/asset-catalog.json` (same inventory, one entry per asset type per room).
- Scope: `web/plaza3d.js` (The Cafe), `web/lobby3d.js` (Hotel Lobby), and the 15 `web/<room>3d.js` modules. All furniture in these rooms is procedural Three.js - primitives assembled in code, no loaded model files.
- Method: every room file read in full; every furniture/asset builder and inline furniture block catalogued with its dimensions as written in the code. Counts of placed instances come from call sites and loop bounds (estimates are marked in the JSON).
- This document separates FACT (the inventory, sections 1-5) from PROPOSAL (section 6, clearly marked - nothing there is built).

## Terms (Jared's model, used throughout)

- **Functional object** - the behavior contract: what a thing does in the world. A **Seat** carries a sit anchor point, a seat height, a facing direction, and occupancy (who is sitting, one muse or several). A **Surface** carries a top height and stand/use anchors. Functional objects own anchors, metadata, and behavior - never meshes.
- **Skin** - the 3D model (geometry + materials) rendered at a functional object. Skins are swappable per room theme: the same Seat object can wear a cafe chair skin in one room and a barstool skin in another.
- Every per-room chair/stool/sofa builder in today's code is a **de facto skin**: a model built from primitives, with the functional object only implied. The catalog therefore classifies by functional type first and names the skin second, and for every seat skin it compares the modeled seat height against the functional band that skin would have to match.

## Scale reference

- Server floor is 1000 x 620 px; the world is 20 x 12.4 units (`PX = 1/50`, `serverToWorld` in `web/plaza3d.js`). All heights in this catalog are world units, y-up, measured to the top of the seat or surface.
- A muse avatar is about 1.75 units tall (body center y 0.62, head group y 1.32 in `buildAvatar`).
- Functional height bands used for verdicts (proportioned to the avatar):

| Functional class | Band (top of seat/surface) |
|---|---|
| Dining chair seat | 0.44 - 0.52 |
| Lounge / armchair seat | 0.38 - 0.46 |
| Bench seat | 0.42 - 0.50 |
| Barstool seat | 0.70 - 0.80 |
| Floor seat (deliberate, e.g. tatami) | 0.15 - 0.25 |
| Dining / desk surface | 0.72 - 0.78 |
| Bar / counter surface | 1.00 - 1.10 |
| Side table surface | 0.50 - 0.65 |

## 1. Headline findings

1. **Nothing is shared.** All 263 catalogued assets are per-room one-off implementations - 220 distinct builder names, and roughly 6 in 10 entries are not even named functions but anonymous inline blocks inside the room's view closure. The only code shared across rooms is `serverToWorld` and `plazaTimeOfDay`, imported from `plaza3d.js` by the other 16 modules; even the primitive helpers (`makeCanvas`, `std`, `box`, `cyl`) are redefined in every file. The same concepts are rebuilt again and again: potted plants/palms have 24 separate implementations across 15 rooms, lamp fixtures 23 across all 17 rooms, shelves/bookcases 21 across 14, signs/boards 20 across 13, tables 34 across 13, benches 15 across 11, armchairs 13 across 10, stools 10 across 9.
2. **Within a room, reuse is materials-deep only.** Most rooms hoist their materials and a few hero geometries (the Cafe's table tops, the library's instanced books), but the shared `box()`/`cyl()` helpers mint a fresh geometry on every call, so a 30-chair room builds 30 near-identical chair geometries. One honorable exception: the books room renders all shelf books as a single InstancedMesh.
3. **Seats are modeled systematically too tall.** Of 46 seat skins, 38 model above their functional band, 5 below it, and only 3 land inside it. The cause repeats everywhere: the bare base or slab lands in band, then a thick cushion box is stacked on top and pushes the sitting surface 0.05 - 0.25 too high. Sofas and armchairs are the worst class (modeled 0.54 - 0.71 against a 0.38 - 0.46 lounge band). Barstools miss in both directions and none hits the band at all: counter stools cluster at 0.815 - 0.855 (too tall) while workshop, stall, and ramen stools cluster at 0.655 - 0.665 (too short for the counters they serve). Two deliberate exceptions: Tokyo's floor cushions (0.205) are true floor seating paired with a 0.405 low table, and they should become their own functional class, not a defect.
4. **Surfaces drift high too.** Counters model at 1.115 - 1.15 against the 1.00 - 1.10 band (Cafe service counter 1.15, lobby check-in desk 1.145, Seattle coffee bar 1.15, Bay Area coffee bar 1.145, help desk 1.145, food-hall stall counters 1.12, LA juice bar 1.115). Dining and reading tables model at 0.785 - 0.835 against 0.72 - 0.78. Any sit system that pairs seats with surfaces has to reconcile both sides, not just seats.
5. **The Hotel Lobby has no seating at all.** Zero chairs, stools, sofas, or benches - 199 sittable pieces exist across the other 16 rooms and none in the room every visitor passes through. Its only surface is the check-in desk.
6. **The server is blind to furniture.** No room data anywhere records a sit anchor, a facing, or an occupancy state; seats are pure visuals and avatars stand at server positions. The single precedent for server-held room geometry is the Lobby layout (`LOBBY_LAYOUT` in `server/lobby.js`: check-in desk + 7 portals in server floor coordinates, published via `/api/places`, rendered identically by all clients). The other 16 rooms have `layout: null`. Two smaller precedents exist at the view level: the help, introductions, and marketplace rooms already register pickable props with callbacks (`registerProp`/`markProp`, `onDesk`, `onKiosk`, `onBoard`), so tap-an-interactable plumbing exists - it just knows nothing about sitting.
7. **Comments and code already disagree.** London's chesterfield builder comments "seat height about 0.45" but models 0.58. Without a catalog (and later, a registry that owns the numbers), this drift is invisible.

## 2. Inventory totals

263 asset entries (one per asset type per room), by functional class:

| Functional type | Entries | What it covers |
|---|---|---|
| decor | 64 | Plants, rugs, signs, artwork, vignette dressing |
| seat | 46 | Chairs, stools, sofas, benches, banquettes, cushions, beanbags |
| surface | 40 | Tables, counters, desks, bars |
| storage | 27 | Shelves, bookcases, racks, catalogs, credenzas |
| lighting | 23 | Visible lamp/sconce/lantern fixtures (invisible light rigs excluded) |
| prop | 23 | Themed objects: piano, jukebox, telescope, dice, luggage, portals' dressing |
| fixture | 22 | Built-in room fixtures: portals, stalls, booths' frames, phone kiosk, fireplace |
| structure | 18 | One coarse entry per room shell (floor, walls, windows, ceiling dressing) |
| **Total** | **263** | |

Shared vs one-off: **263 of 263 entries are unique per-room implementations; 0 asset builders are shared between rooms.** Reuse today exists only inside a single file (hoisted materials, a few hoisted geometries), which the JSON records per entry as `within_file_reuse`.

## 3. Sittable inventory (Jared's likely first question)

199 sittable pieces placed across 16 rooms, from 46 distinct seat skins. "Seats" counts placed instances (a 3-seat sofa counts once as a piece; multi-sitter anchors are a proposal-stage question).

| Room | Sittable pieces | Seat skin types | Notes |
|---|---|---|---|
| plaza (The Cafe) | 37 | 3 | 30 rattan chairs, 3 banquettes, 4 planter benches |
| new-york | 22 | 4 | ~15 chairs (via tables/banquettes), stools, banquettes, taxi bench |
| seattle | 18 | 5 | Sofa, armchairs, cafe chairs, bar stools, window bench |
| music | 16 | 5 | Booths, booth stools, lounge chairs, listening stools, piano bench |
| introductions | 13 | 2 | Armchairs and a settee (no dining-height seats) |
| food | 12 | 2 | Communal benches + stall stools |
| books | 10 | 2 | Reading chairs + nook armchairs |
| random | 10 | 4 | Sofa, armchair, game stools, beanbags |
| los-angeles | 10 | 3 | Sofa, armchairs, juice-bar stools |
| london | 10 | 3 | Chesterfield sofas + armchairs (one builder), tea chairs |
| tokyo | 10 | 3 | Floor cushions, ramen stools, front bench |
| tech | 8 | 1 | Workshop stools only |
| travel | 7 | 2 | Club chairs + settee |
| bay-area | 7 | 4 | Cable-car bench, sofa, armchair, bar stools |
| help | 6 | 2 | Waiting bench + armchairs |
| marketplace | 3 | 1 | Benches only - the bazaar is mostly standing room |
| lobby | 0 | 0 | No seating of any kind |
| **Total** | **199** | **46** | |

## 4. Per-room inventory

Dimensions are world units. "Seat ht" and "Surface ht" are the modeled tops as written in the code. Full construction notes, placements, verdicts, and anchor notes per entry are in `docs/asset-catalog.json`.

### The Cafe (room id `plaza`, file `web/plaza3d.js`)

| Functional type | Skin (3D model) | Builder | Construction (primitives/materials) | Footprint (units) | Seat ht | Surface ht | Count |
|---|---|---|---|---|---|---|---|
| decor | Arched back-wall niche with framed print | `archNiche` | Plane recess panel in archIn plaster, two box jambs and a half-torus arch frame in trim material, with a small tan plane print in a box frame inside. | 2.6 x 0.14 | - | - | 2 |
| decor | Central olive tree in square planter | `(inline in createPlazaView - olive tree group)` | Square box planter with cushion rim, tilted cylinder trunk and branch, 8 shared IcosahedronGeometry foliage blobs in 4 greens forming the crown, plus 12 small dark spher... | 1.7 x 1.7 | - | - | 1 |
| decor | Central woven rug | `(inline in createPlazaView)` | Flat PlaneGeometry 4.6 x 4.6 with procedural canvas texture: terracotta field, woven diamond lattice, stitched borders and a ring of dots; MeshStandardMaterial roughness... | 4.6 x 4.6 | - | - | 1 |
| decor | Framed menu board (sign) | `(inline in createPlazaView - menu boards)` | PlaneGeometry 1.25 x 1.6 with a shared procedural canvas MENU texture (cream board, brown lettering/lines) backed by a slightly larger trim box frame. | 1.37 x 0.05 | - | - | 3 |
| decor | Leaf-and-berry garland swag | `garland` | Row of shared IcosahedronGeometry leaf blobs in 3 green standard materials laid along a sagging sine curve, with occasional small orange sphere berries; leafGeo/berryGeo... | - | - | - | 2 |
| decor | Potted palm (plaza) | `pottedPalm` | Terracotta tapered cylinder pot with a dark soil cylinder, short thin cylinder trunk, and 6 flattened scaled sphere fronds in shared crown greens radiating at the top. | 0.64 x 0.64 | - | - | 6 |
| lighting | Arched display niche with shelf, plant/candle and glowing o... | `(inline forEach in createPlazaView - right-wall niches)` | Plane arch panel + half-torus trim on the right wall, a small box shelf (0.3 x 0.05 x 0.9 at y 1.85) holding either a terracotta pot with 3 sphere leaves or a cream cyli... | 0.3 x 0.95 | - | 1.875 | 4 |
| seat | Banquette bench with high back, small tables and facing cha... | `banquette` | Box bench base (w x 0.5 x 0.7, wood) with a thick box coral cushion seat and a tall box back with a cushion inset panel; in front, per bay a box-top pedestal table (1.0 ... | 4.2 x 2.5 | 0.67 | 0.78 | 3 |
| seat | Planter bench (coral cushion on wood base) | `(inline in createPlazaView - olive tree planter benches)` | Box wood base (1.7 x 0.34 x 0.38) topped by a slightly wider box coral cushion (1.66 x 0.14 x 0.42), mounted on all four sides of the central olive planter. | 1.7 x 0.42 | 0.48 | - | 4 |
| seat | Rattan dining chair with coral cushion and curved shell back | `chair` | Box seat slab (0.5 x 0.07 x 0.5, wood-tone chairMat) with a box coral cushion on top, an open half-cylinder rattan shell back (shared chairBackGeo, DoubleSide), and 4 th... | 0.5 x 0.5 | 0.57 | - | 30 |
| storage | Pastry display case on wooden base | `(inline in createPlazaView - pastry case)` | Transparent pale-blue box glass case (1.1 x 0.5 x 0.7) on a trim slab, containing 6 flattened sphere pastries, standing on a solid wood box base 1.1 x 1.1 x 0.7. | 1.15 x 0.75 | - | 1.23 | 1 |
| storage | Wall shelf stack with jars | `(inline in createPlazaView - jar shelves)` | Per stack: 3 horizontal trim box shelves (1.5 x 0.07 x 0.4) at y 2.1/2.75/3.4, each holding 4 small cylinders as jars in 3 rotating earth-tone materials. | 1.5 x 0.4 | - | 3.435 | 2 |
| structure | Travertine dollhouse shell with arched windows | `(inline in createPlazaView)` | Plane floor with procedural canvas travertine tile texture, box back/side walls (WALL_H 4.4) with plaster canvas texture, low front curb, trim caps/baseboards, plus arch... | 20 x 12.4 | - | - | 1 |
| surface | Long communal dining table | `communalTable` | Long box top (1.3 x 0.09 x 4.6) in wood-grain texture on 4 box legs, with 8 cylinder placemat/plate settings (4 per side) and a central cylinder vase; chairs added by ch... | 1.3 x 4.6 | - | 0.805 | 1 |
| surface | Round pedestal dining table with place settings | `roundTable` | Shared cylinder top (radius 0.85, thickness 0.09) in wood-grain canvas texture on a shared tapered cylinder pedestal leg, with per-seat cylinder placemat/plate, box napk... | 1.7 x 1.7 | - | 0.805 | 4 |
| surface | Slatted-wood service counter with marble top and brass foot... | `(inline in createPlazaView - counter group)` | Box body 7 x 1.05 x 1.1 with slatted-wood canvas texture, box marble-texture top slab, brass cylinder foot rail (rotated horizontal) and trim plinth; dressed with cylind... | 7.3 x 1.4 | - | 1.15 | 1 |

### Hotel Lobby (room id `lobby`, file `web/lobby3d.js`)

| Functional type | Skin (3D model) | Builder | Construction (primitives/materials) | Footprint (units) | Seat ht | Surface ht | Count |
|---|---|---|---|---|---|---|---|
| decor | Burgundy rug under check-in desk | `(inline in createLobbyView)` | Flat PlaneGeometry 7.4 x 4.6 with procedural canvas texture: deep burgundy field, brass double border and a faint diagonal lattice; MeshStandardMaterial roughness 1. | 7.4 x 4.6 | - | - | 1 |
| decor | Potted palm (lobby, Garden Atrium) | `pottedPalm` | Brown cylinder pot, slightly leaning thin cylinder trunk, and 7 flattened scaled sphere leaves in a single green material radiating from the crown - a distinct skin from... | 0.6 x 0.6 | - | - | 5 |
| fixture | Arched venue portal with walnut double doors and brass name... | `buildPortal` | Plane recess (dark walnut, or emissive warm cafeGlowMat for the open portal), brass box jambs and a half-torus arch in trimMat, a canvas-texture name plaque plane above ... | 3.4 x 0.24 | - | - | 7 |
| lighting | Wall sconce glow orb | `(inline in createLobbyView - sconce glows)` | Small sphere (radius 0.14) in a shared emissive amber MeshStandardMaterial (sconceGlowMat), mounted proud of the back wall; the actual illumination comes from separate i... | 0.28 x 0.28 | - | - | 3 |
| structure | Marble-checker Classic Grand shell with brass inlay | `(inline in createLobbyView)` | Plane floor with procedural canvas cream/smoke marble checker texture and brass inlay border strips, box back/side walls (WALL_H 4.6) with plaster canvas texture, brass ... | 20 x 12.4 | - | - | 1 |
| surface | Check-in desk (marble top, walnut front, brass slats) | `(inline block in createLobbyView - check-in desk)` | Box front (3.6 x 1.06 x 1.52) in walnut with 5 thin vertical brass trim slats, a larger box marble top slab, a canvas CHECK-IN plaque plane on the front, and a brass hem... | 3.9 x 1.82 | - | 1.145 | 1 |

### Marketplace (canvas-and-wood bazaar / intent board room) (room id `marketplace`, file `web/marketplace3d.js`)

| Functional type | Skin (3D model) | Builder | Construction (primitives/materials) | Footprint (units) | Seat ht | Surface ht | Count |
|---|---|---|---|---|---|---|---|
| decor | Pennant bunting | `bunting` | Sagging Line cord with 15 flat triangle pennants (ShapeGeometry) in the five awning stripe colors, double-sided cloth material. | - | - | - | 1 |
| decor | Woven rug runner | `runner` | Flat plane with a canvas rug texture: teal woven field with diamond lattice, terracotta stitched border and cream diamonds. | 3.2 x 11.4 | - | - | 3 |
| fixture | Want-and-offer cork notice board | `(inline block in createMarketplaceView; boardTex canvas texture)` | Double-sided cork-textured box panel (4.1 x 2.5, 'WANTS - OFFERS' header and drawn note cards in the canvas texture) in a dark-wood frame on two stout posts with feet, a... | 4.3 x 0.6 | - | - | 1 |
| lighting | Post lantern | `lanternPost` | Dark post (0.16 sq, 3.1 tall) with a square cap plate, an emissive amber glass box (0.34) and a brass base plate; glass material glows harder after dark via applySceneTi... | 0.5 x 0.5 | - | - | 2 |
| lighting | String lights (cord + bulbs) | `stringLights` | Sagging catenary spans drawn as a thin dark Line cord with small emissive amber sphere bulbs (shared bulbGeo) on tiny dark drop stems; bulb material warms after dark. | - | - | - | 6 |
| seat | Cushioned plank bench | `bench` | Wood-plank seat slab (2.2 x 0.12 x 0.5) topped with a terracotta cushion slab (2.14 x 0.1 x 0.54), on two solid post-mat legs; no backrest. | 2.2 x 0.54 | 0.6 | - | 3 |
| storage | Hooped wood barrel | `barrel` | Wood-textured cylinder body with a wider belly ring at mid height, two dark metal hoop bands and a dark-wood top disc; scaled by parameter s. | 0.76 x 0.76 | - | - | 5 |
| storage | Slatted wood crate | `crate` | Wood-textured box body (0.62 cube-ish, 0.5 tall) with four corner battens and top/bottom rim battens in post wood, scaled by parameter s. | 0.66 x 0.66 | - | - | 19 |
| structure | Bazaar hall shell | `(inline in createMarketplaceView)` | Plank-textured canvas floor plane (woodTex canvas texture) plus ground skirt; canvas-textured plaster back/side walls (WALL_H 4.4) with dark-wood cap trim and baseboards... | 20 x 12.4 | - | - | 1 |
| surface | Striped-awning market stall counter | `stall` | Plank counter top (3.2 x 0.1 x 1.15) on a slatted wood front and back body, a raised back shelf, four posts (tall back, short front) carrying a slanted striped-canvas aw... | 3.55 x 2.35 | - | 1.05 | 8 |

### Introductions (welcoming entry salon) (room id `introductions`, file `web/introductions3d.js`)

| Functional type | Skin (3D model) | Builder | Construction (primitives/materials) | Footprint (units) | Seat ht | Surface ht | Count |
|---|---|---|---|---|---|---|---|
| decor | Leafy pot plant | `leafyPlant` | Sage-deep tapered pot with five icosahedron foliage blobs in varied greens arranged in a ring; scaled by parameter s. | 0.52 x 0.52 | - | - | 4 |
| decor | Paper bunting | `bunting` | Sagging line of flattened 4-sided cone 'triangles' (shared ConeGeometry) in alternating coral, cream and sage, hung point-down. | - | - | - | 1 |
| decor | Planter bench box | `(inline planter group in createIntroductionsView)` | Long wood planter box (3.4 x 0.5 x 0.7) with a dark soil top slab and six icosahedron foliage blobs in a row. | 3.4 x 0.7 | - | - | 1 |
| decor | Potted palm | `pottedPalm` | Terracotta tapered pot with a soil disc and short trunk, crowned by six flattened ellipsoid fronds in varied greens; uniformly scaled by parameter s. | 0.64 x 0.64 | - | - | 4 |
| decor | Salon rug and door runner | `(inline rug and runner meshes in createIntroductionsView)` | Big flat plane (9.6 x 7.2) with a canvas rug texture - sage field, coral border, cream stitch lines, coral diamonds - plus a small plain coral-soft runner plane (2.2 x 1... | 9.6 x 7.2 | - | - | 2 |
| fixture | Greeting cork board | `(inline greetBoard group in createIntroductionsView)` | Square plane (2.9 x 2.9) with a canvas cork texture of nine pinned hello notes, on a dark-wood backing box, wall-mounted. | 3.1 x 0.1 | - | - | 1 |
| fixture | Hello wall panel | `(inline helloWall group in createIntroductionsView)` | Large plane (6.4 x 3.2) with a canvas texture reading 'hello!' in coral serif with welcome lines, on a dark-wood backing box, mounted on the back wall. | 6.6 x 0.1 | - | - | 1 |
| lighting | Floor lamp with fabric shade | `floorLamp` | Disc base and slim pole in dark wood, an open-ended tapered cylinder shade in emissive cream fabric material, and a small emissive glow sphere as the bulb. | 0.4 x 0.4 | - | - | 4 |
| lighting | Wall glow orb sconce | `(inline orb loop in createIntroductionsView)` | Small emissive sphere (r 0.11) on a short dark-wood stem, mounted on the back wall. | 0.22 x 0.22 | - | - | 2 |
| seat | Cushioned armchair | `armchair` | Dark-wood seat base box and tall back box with a plump seat cushion slab and tilted back pad in a cushion color, rolled arms made from horizontal cylinders on side posts... | 0.86 x 0.78 | 0.6 | - | 12 |
| seat | Two-seat settee | `(inline settee group in createIntroductionsView)` | Dark-wood base and back boxes with a wide coral-soft seat cushion slab, two back pads (sage and coral-soft) and solid side arm panels; same construction language as the ... | 2.05 x 0.74 | 0.6 | - | 1 |
| storage | Welcome-reading bookshelf | `(inline shelf group in createIntroductionsView)` | Tall wood side panel (0.36 x 2.0 x 1.7) with three cream shelf boards, each holding five upright book boxes of varying heights in the shared book palette. | 0.36 x 1.7 | - | 1.72 | 1 |
| structure | Salon shell with arched windows | `(inline in createIntroductionsView)` | Pale plank canvas-textured floor plane plus ground skirt; warm cream plaster walls (WALL_H 4.4) with sage cap trim and wood baseboards, low front curb; includes three ar... | 20 x 12.4 | - | - | 1 |
| surface | Low round conversation table | `lowTable` | Round wood-textured cylinder top (r 0.62) on a turned pedestal leg and disc base, dressed with two mugs, a two-book stack and a tiny potted sprig. | 1.24 x 1.24 | - | 0.5 | 4 |
| surface | Welcome desk (name-tag desk) | `(inline desk group in createIntroductionsView)` | Solid wood desk body (3.6 x 0.95 x 1.15) with a cream top slab and dark base trim, a tilted 'WELCOME' sign on a backing board, 8 canvas-textured name tags laid in two ro... | 3.85 x 1.35 | - | 1.05 | 1 |

### Help (concierge / information room) (room id `help`, file `web/help3d.js`)

| Functional type | Skin (3D model) | Builder | Construction (primitives/materials) | Footprint (units) | Seat ht | Surface ht | Count |
|---|---|---|---|---|---|---|---|
| decor | Potted plant (teal pot) | `pottedPlant` | Teal tapered pot with a soil disc, six flattened ellipsoid leaves in three greens arranged in a ring, and a round top leaf ball; uniformly scaled by parameter s. | 0.6 x 0.6 | - | - | 6 |
| decor | Teal desk rug | `(inline rug mesh in createHelpView)` | Flat plane (7.6 x 4.8) with a canvas rug texture: deep teal field, brass and white stitched borders and a faint diagonal lattice. | 7.6 x 4.8 | - | - | 1 |
| fixture | Directory board | `(inline block in createHelpView; dirTex canvas texture)` | Framed plane (3.1 x 2.4) with a canvas texture of a teal directory - brass header strip and five white listing cards with grey lines - brass backing frame. | 3.3 x 0.12 | - | - | 1 |
| fixture | Hotel wall map | `(inline block in createHelpView; mapTex canvas texture)` | Framed plane (6.6 x 2.55) with a canvas-drawn hotel floor plan - perimeter room blocks, corridors, central atrium, dashed brass route and a you-are-here dot - brass back... | 6.82 x 0.12 | - | - | 1 |
| fixture | Information kiosk | `kiosk` | White pedestal box on a teal base plinth with a brass collar disc, topped by a tilted teal head box carrying an emissive route-map screen (shared canvas texture) and a s... | 0.72 x 0.6 | - | - | 2 |
| fixture | Stanchion queue line | `(inline block in createHelpView)` | Four brass posts (slim cylinders with sphere knobs and disc bases) linked by three sagging teal rope tubes (QuadraticBezier TubeGeometry). | 3.94 x 0.32 | - | - | 1 |
| lighting | Question-mark pendant lantern | `buildQuestionMark (assembled in an inline block)` | The question-mark motif at 1.5x scale - torus arc hook, box stem and sphere dot in emissive teal glass material, plus a small halo sphere - hung on a slim brass rod drop... | 0.9 x 0.2 | - | - | 1 |
| lighting | Wall sconce glow | `(inline sconce loop in createHelpView)` | Small emissive pale-teal sphere (r 0.13) on a short brass stem, mounted on the back wall. | 0.26 x 0.26 | - | - | 2 |
| seat | Cushioned waiting bench | `bench` | White base box on four short brass legs, a teal cushion slab, and a low white backrest box with a teal back cushion pad. | 2.2 x 0.66 | 0.52 | - | 4 |
| seat | White-frame armchair | `armchair` | White seat base and back boxes with a teal seat cushion slab and back pad, and solid white arm panels; no legs - the base sits near the floor. | 0.86 x 0.72 | 0.54 | - | 2 |
| storage | Brochure rack | `(inline block in createHelpView)` | White side panels and a teal back panel forming a wall rack with three slanted brass shelf boards, each holding four tilted color-only guide cards. | 0.7 x 1.5 | - | 1.45 | 1 |
| structure | Concierge room shell with arched windows | `(inline in createHelpView)` | Pale stone-tile canvas-textured floor plane with brass inlay border strips and ground skirt; white plaster walls (WALL_H 4.4) with teal wainscot band, brass chair rail a... | 20 x 12.4 | - | - | 1 |
| surface | Central help desk counter | `(inline block in createHelpView; uses buildQuestionMark)` | White counter body (3.6 x 1.06 x 1.5) with a teal front panel, brass divider strips and a brass foot rail, pale stone top slab and teal base plinth; dressed with a small... | 3.9 x 1.8 | - | 1.15 | 1 |

### Tech (maker workshop / hack lab) (room id `tech`, file `web/tech3d.js`)

| Functional type | Skin (3D model) | Builder | Construction (primitives/materials) | Footprint (units) | Seat ht | Surface ht | Count |
|---|---|---|---|---|---|---|---|
| decor | Anti-fatigue floor mat | `(inline loop) anti-fatigue mats` | Single flat PlaneGeometry in near-black rough material, laid in front of bench rows like a workshop floor mat. | 9.5 x 1.15 | - | - | 3 |
| decor | Cable-run floor inset | `cableRun` | Flat dark channel box with a thin emissive cyan tracer strip (shared stripMat) and three small metal cross plates; flush floor inset, no height. | 13 x 0.34 | - | - | 4 |
| decor | Circuit-board accent wall | `(inline block) circuit wall` | Framed plane with canvas circuit-trace texture (cyan traces, pads, chips on dark teal) in graphite frame boxes, with 3 small emissive LED spheres (cyan/amber shared ledM... | 5.8 x 0.1 | - | - | 1 |
| decor | Potted plant | `pottedPlant` | Tapered cylinder pot in slate, thin trunk cylinder, and 6 flattened green sphere leaves arranged radially (shared leaf material per plant). | 0.6 x 0.6 | - | - | 2 |
| decor | Whiteboard | `(inline block) whiteboard` | Plane with canvas sketch-diagram texture (boxes, arrows, circle - lines only, no words) in a graphite frame box, with a marker tray holding 2 small cylinder markers. | 0.16 x 3.55 | - | - | 1 |
| fixture | Pegboard tool wall | `(inline block) pegboard wall` | Framed plane with canvas pegboard-hole texture, hung with procedural tools (torus-jaw wrench, hammer, 4 cylinder screwdrivers, pliers, torus cable coils, tape roll, leve... | 7.8 x 0.1 | - | - | 1 |
| lighting | Articulated task lamp | `taskLamp` | Cylinder base, two angled box arms in bench-leg metal, and a tilted open cone shade (double-sided metal cylinder) with an emissive warm bulb sphere (shared lampGlowMat);... | 0.26 x 0.26 | - | - | 6 |
| prop | Desktop monitor on stand | `monitor` | Cylinder base and box neck in bench-leg metal, with a thin dark screen box whose front plane carries a unique per-monitor canvas code-editor texture (emissive screenMat,... | 0.4 x 0.4 | - | - | 5 |
| prop | Keyboard | `keyboard` | Dark base slab box with a 3x9 grid of small light key boxes plus a wide spacebar box. | 0.78 x 0.28 | - | - | 5 |
| seat | Workshop stool | `stool` | Round cylinder seat slab (graphite or cyan top by tone flag) on a central cylinder post with a torus foot ring and 4 splayed thin cylinder legs; bench-leg metal hardware. | 0.54 x 0.54 | 0.655 | - | 8 |
| storage | Network switch stack | `(inline block) switch stack` | Low graphite base box with 3 stacked unit boxes, each fronted by a row of 6 tiny emissive cyan LED boxes (shared ledMat). | 1 x 1.3 | - | - | 1 |
| storage | Rolling drawer cart | `(inline block) rolling cart` | Graphite top slab over 3 drawer boxes (middle one cyan) with metal bar handles, on 4 small cylinder casters; parts organizer box and a handheld meter box on top. | 0.95 x 0.6 | - | 0.82 | 1 |
| storage | Server rack | `serverRack` | Tall dark metal box shell with a recessed door panel, 9 unit-slot boxes on the room-facing side each with 2 emissive LED spheres and a vent slot, and 3 tilted cable cyli... | 1.15 x 1.7 | - | - | 2 |
| storage | Wall shelf unit | `(inline block) shelf unit` | 3 horizontal shelf slabs with 2 side panels in dark metal; 8 colored storage bins/boxes across the shelves and one spare dark monitor screen box in the top-middle slot. | 0.55 x 3.2 | - | - | 1 |
| structure | Slate dollhouse shell | `(inline room build)` | PlaneGeometry floor with canvas slate-tile texture over a dark skirt box; slate plaster canvas-textured walls (tall back/sides, low front curb) with graphite cap trim, b... | 20 x 12.4 | - | - | 1 |
| surface | Maker workbench | `workbench` | Long wood top box (shared benchTopMat) on graphite metal legs with a lower shelf slab and a rear cable tray with power strip and amber switch LED; dressed per station wi... | 9.6 x 1.25 | - | 0.92 | 2 |
| surface | Soldering / 3D-printer corner bench | `(inline block) corner bench` | Wood top slab on graphite legs with lower shelf (same mats as workbench), dressed with a framed 3D printer (box frame, bed, gantry, extruder, torus filament spool, half-... | 3.6 x 1.3 | - | 0.92 | 1 |
| surface | Standing desk | `(inline block) standing desk` | Narrow wood top slab (shared benchTopMat) on 4 graphite legs, dressed with one wide monitor, keyboard and task lamp (reused monitor/keyboard/taskLamp builders, rotated t... | 1.1 x 3.6 | - | 1.16 | 1 |

### Food Hall (market hall) (room id `food`, file `web/food3d.js`)

| Functional type | Skin (3D model) | Builder | Construction (primitives/materials) | Footprint (units) | Seat ht | Surface ht | Count |
|---|---|---|---|---|---|---|---|
| decor | Hanging herb bundle | `herbBundle` | Short hanging string cylinder with 5 icosahedron leaves (alternating basil greens) fanned downward and a small terracotta band cylinder at the tie point. | 0.35 x 0.35 | - | - | 6 |
| decor | Menu board | `(inline loop) menu boards` | Plane with canvas menu texture (cream board, terracotta title, hand-lettered item/price rows - boardTex()) backed by a dark wood frame box. | 1.84 x 0.05 | - | - | 2 |
| decor | Potted basil plant | `pottedBasil` | Tapered terracotta cylinder pot, short trunk cylinder, and 6 icosahedron leaves (alternating basil greens, scaled 1.5x) arranged radially. | 0.52 x 0.52 | - | - | 4 |
| decor | Terracotta wall planter | `(inline loop) wall planters` | Tapered terracotta cylinder pot mounted on the wall with 4 trailing icosahedron leaves in alternating basil greens. | 0.4 x 0.4 | - | - | 2 |
| decor | Woven runner rug | `(inline) runner rug` | Flat plane with canvas woven texture: basil-green field, cream border, terracotta inner stripe and a row of cream dots. | 9.6 x 3.4 | - | - | 1 |
| fixture | Glass bakery case | `(inline block) bakery case` | Terracotta-dark base box with a cream trim slab, a transparent glass box cover with brass top trim, an inner cream shelf, 10 squashed-sphere pastries on two levels and 3... | 2.7 x 1 | - | 1.03 | 1 |
| fixture | Hanging pot-and-pan rack | `(inline block) pot rack` | Two wood rails and 6 cross slats suspended on 4 steel rods that run up out of the dollhouse cut; steel pots, tilted pans, a ladle and 2 copper pots hang from hooks at va... | 5.6 x 1.1 | - | - | 1 |
| lighting | Glowing orb sconce | `(inline loops) sconce orbs` | Small emissive warm sphere (shared sconceMat, intensity follows time of day); back-wall orbs sit on short brass stem cylinders. The actual light comes from invisible poo... | 0.22 x 0.22 | - | - | 7 |
| seat | Communal table bench | `(inline block, part of communal table) bench` | Long wood-textured seat slab on 3 dark wood leg blocks; backless, one per side of the communal table. | 7.2 x 0.42 | 0.505 | - | 2 |
| seat | Stall tasting stool | `stall (embedded stool pair)` | Round terracotta cylinder seat disc on a single tapered wood pedestal cylinder; no back, no foot ring. | 0.42 x 0.42 | 0.655 | - | 10 |
| storage | Slatted produce crate | `crate` | Open slatted box built from wood-textured slabs (bottom, top rim, side slats and end posts), filled either with a pile() heap of fruit spheres or with icosahedron leafy ... | 0.95 x 0.7 | - | - | 7 |
| structure | Cream-tile market hall shell | `(inline room build)` | PlaneGeometry floor with canvas cream-tile/terracotta-diamond texture over a terracotta skirt; cream plaster walls (tall back/sides, low front curb) with terracotta cap ... | 20 x 12.4 | - | - | 1 |
| surface | Communal long table | `(inline block) communal table` | Long wood-textured top slab on a dark wood apron and 6 legs, set with 12 place settings (shared plate/cup/placemat geometries) and shared platters down the center: bread... | 7.6 x 1.5 | - | 0.81 | 1 |
| surface | Round tasting table | `tastingTable` | Round wood-textured cylinder top on a single tapered wood pedestal with a disc foot; dressed with one cup and one plate (shared plate/cup geometries). Standing height - ... | 1 x 1 | - | 1.05 | 2 |
| surface | Vendor stall with striped awning | `stall` | Wood counter body with cream-tile front panel and a pale stone top slab, 4 wood posts, a sloped two-tone striped canvas awning (per-stall tinted canvas texture) with sca... | 3.9 x 1.7 | - | 1.12 | 5 |

### Travel Salon (departure lounge) (room id `travel`, file `web/travel3d.js`)

| Functional type | Skin (3D model) | Builder | Construction (primitives/materials) | Footprint (units) | Seat ht | Surface ht | Count |
|---|---|---|---|---|---|---|---|
| decor | Departures board | `(inline block) departures board` | Tall plane with canvas split-flap texture (dark panel, brass header rule, 9 abstract cream/amber bar rows with status dots - no readable text) using an emissive boardGlo... | 3.32 x 0.34 | - | - | 1 |
| decor | Globe on stand | `(inline block) globe` | Sphere with the same canvas continent texture as the map wall (drawContinents()), tilted 0.41 rad inside a brass torus meridian ring, on a brass cup/column and turned wa... | 1.44 x 1.44 | - | - | 1 |
| decor | Potted palm | `pottedPalm` | Brass planter cylinder with a soil disc, thin trunk cylinder, and 6 flattened sphere fronds in 3 green tones arranged radially. | 0.64 x 0.64 | - | - | 4 |
| decor | Salon rug | `(inline) central rug` | Flat plane with canvas texture: deep navy field, brass double border, cream inner rule and a grid of small brass diamond medallions. | 9.6 x 7.2 | - | - | 1 |
| decor | World-map wall | `(inline block) world map wall` | Large plane with canvas world-map texture (cream continent blobs with brass coastlines on navy, graticule, compass rose, dashed brass route arc - drawn by drawContinents... | 11.84 x 0.12 | - | - | 1 |
| lighting | Brass sconce orb | `(inline loops) sconce orbs` | Small emissive amber sphere (shared sconceGlowMat, intensity follows time of day); back-wall orbs sit on short brass stem cylinders. Actual light comes from invisible po... | 0.26 x 0.26 | - | - | 5 |
| prop | Brass telescope on tripod | `(inline block) telescope` | Brass tube cylinder tilted up (rotation z PI/2-0.32, yaw -0.5) on 3 splayed walnut cylinder tripod legs. | 0.6 x 0.6 | - | - | 1 |
| prop | Open suitcase with folded clothes | `(inline block) open suitcase` | Shallow burgundy case base box with a tilted-up lid box, holding a folded cream blanket slab and a navy sweater slab. | 1.25 x 0.9 | - | - | 1 |
| prop | Vintage suitcase (standalone) | `suitcase` | Single rounded-look case: body box with lid seam strip, 2 walnut strap boxes, 8 brass corner boxes, 2 brass latches and a half-torus walnut handle on top; body material ... | 1.35 x 0.92 | - | - | 2 |
| seat | Cream leather club chair | `loungeChair` | Leather-dark base box, cream seat cushion box, tilted back box with back cushion, rolled arms (box + horizontal cylinder roll), brass bun feet and a row of 3 brass stud ... | 1.14 x 0.98 | 0.59 | - | 6 |
| seat | Cream leather settee | `(inline block) settee` | Long leather-dark base box with 3 cream seat cushions, 3 tilted navy back cushions and a long tilted cream back-top box, on 4 brass bun feet; no arms. | 0.95 x 4.6 | 0.6 | - | 1 |
| storage | Stacked vintage suitcases with hat box | `suitcaseStack (uses suitcase)` | Three stacked suitcase() builds in descending sizes (tan, green, burgundy) topped with a cylinder hat box with walnut lid; each case has a lid seam, 2 walnut straps, bra... | 1.5 x 1 | - | - | 2 |
| structure | Navy departure-lounge shell | `(inline room build)` | PlaneGeometry floor with canvas navy carpet-tile texture and brass inlay border strips over a wood skirt; deep navy plaster walls (tall back/sides, low front curb) with ... | 20 x 12.4 | - | - | 1 |
| surface | Round walnut side table | `sideTable` | Round walnut cylinder top on a thin brass column and brass disc foot, dressed with a small white cup cylinder and a closed navy book box. | 0.68 x 0.68 | - | 0.61 | 3 |
| surface | Walnut coffee table | `(inline block) coffee table` | Rectangular walnut top slab on 4 walnut legs, dressed with a 2-book travel atlas stack (burgundy + navy, top one rotated) and a small terracotta vase cylinder with a pin... | 1.7 x 0.95 | - | 0.46 | 1 |

### Music (listening lounge / small club) (room id `music`, file `web/music3d.js`)

| Functional type | Skin (3D model) | Builder | Construction (primitives/materials) | Footprint (units) | Seat ht | Surface ht | Count |
|---|---|---|---|---|---|---|---|
| decor | Deep plum rug with brass note motif | `(inline rug in createMusicView)` | Flat PlaneGeometry 10.5x6.4 with procedural CanvasTexture: plum field, brass border, musical-note ring and field notes drawn in canvas. | 10.5 x 6.4 | - | - | 1 |
| decor | Floating brass musical notes | `musicNote / musicNotePair` | Flattened sphere note head, thin box stem and rotated box flag in brassMat; pair variant adds a second note and a slanted beam box joining the stems. | 0.45 x 0.35 | - | - | 3 |
| decor | Folded plum stage curtain with swagged valance | `(inline curtain loop in createMusicView)` | 29 squashed cylinders (shared foldGeo, alternating two plum materials) as vertical folds, plus 15 squashed spheres (shared valanceGeo) as top swags, with a brass rail bo... | 12.2 x 0.2 | - | - | 1 |
| decor | Framed record on wall (hall of fame) | `framedRecord` | Walnut-dark box frame, cream mat box, flat cylinder disc (black discMat or brassMat) and a small plum cylinder label, wall-mounted at y=2.6. | 0.78 x 0.78 | - | - | 3 |
| decor | Potted club plant, terracotta pot with leaf rosette | `(inline potted plant block)` | Tapered cylinder terracotta pot, short trunk cylinder, and 6 flattened sphere leaves in a single green material arranged radially. | 0.6 x 0.6 | - | - | 1 |
| fixture | Low walnut stage platform with brass nosing and steps | `(inline stage group in createMusicView)` | Box platform 11.6x3.3 with darker walnut top slab, brass lip strip, and two shallow step boxes at the left end; STAGE_H=0.48 datum for all on-stage props (group offset a... | 11.8 x 3.5 | - | 0.55 | 1 |
| fixture | Three-cabinet speaker stack with brass-ringed woofers | `speakerStack` | Stack of 3 box cabinets (dark near-black material created per cabinet) each with a cylinder woofer, brass torus trim ring, cone cylinder and tweeter cylinder facing the ... | 1.05 x 0.85 | - | - | 2 |
| lighting | Amber orb wall sconce on brass stem | `sconce` | Small cylinder brass stem plus sphere orb in shared emissive sconceGlowMat; actual illumination comes from separate PointLights (invisible rig, skipped). | 0.22 x 0.41 | - | - | 5 |
| prop | Black gloss grand piano with propped lid | `grandPiano` | Extruded plan-view Shape body (straight spine, curved bentside) in blackGlossMat, thinner extruded lid tilted open on a pivot with walnut prop stick, gold soundboard Sha... | 1.56 x 2.2 | - | - | 1 |
| prop | Headphones on a brass stand | `headphoneStand` | Walnut-dark disc base, brass pole, half-torus headband in black gloss with two plum-deep cylinder ear cups and black pads; group is placed on the console top (y offset 1... | 0.38 x 0.15 | - | - | 3 |
| prop | Microphone stand with angled boom | `micStand` | Heavy round cylinder base, slim cylinder pole, tilted boom cylinder and capsule mic cylinder with a brass grille band, all black gloss except the band. | 0.38 x 0.38 | - | - | 2 |
| prop | Music stand with cream score | `musicStand` | Round cylinder base, slim pole, tilted thin box desk with a cream PlaneGeometry score sheet and a small lip box, all black gloss/cream. | 0.36 x 0.36 | - | - | 2 |
| seat | Booth bench with high channelled plum back | `booth (bench portion)` | Walnut base box, plum seat cushion box, tall walnut back panel with a plum channelled cushion (5 plum-deep seam strips) and a brass top rail; built facing +z and rotated... | 2.3 x 0.95 | 0.58 | - | 2 |
| seat | Booth stool, round plum-soft pedestal stool | `booth (stool + table portion)` | Cylinder seat (r 0.24) in plumSoftMat on a walnut-dark pedestal; two per booth, opposite the bench across a round walnut table (r 0.42, top at 0.705) with a glowing lamp... | 0.48 x 0.48 | 0.54 | 0.71 | 4 |
| seat | Low plum lounge armchair, walnut frame | `loungeChair` | Walnut box seat frame and tilted back shell, plum seat and back cushions, walnut arm boxes with darker top caps, and 4 short turned-look cylinder feet. | 0.96 x 0.9 | 0.54 | - | 6 |
| seat | Piano bench, plum cushion on walnut legs | `grandPiano (nested bench group)` | Box cushion 0.95x0.36 in plumMat on a walnut-dark slab, with 4 short cylinder walnut legs; built inside grandPiano at local z=+1.25. | 0.95 x 0.36 | 0.53 | - | 1 |
| seat | Round plum listening stool, pedestal base | `(inline stool loop in listening console block)` | Cylinder plum cushion seat (r 0.26) on a walnut-dark pedestal cylinder with a disc foot. | 0.52 x 0.52 | 0.57 | - | 3 |
| storage | Low walnut crate of fanned records | `(inline record crate block)` | Walnut box crate with darker rim slab and 7 thin box sleeves fanned with slight z-rotations, using the shared sleeveMats palette. | 0.9 x 0.55 | - | - | 1 |
| storage | Walnut vinyl record shelf unit, 4 rows | `vinylShelf` | Walnut box frame (sides, top, plinth, back panel) with 4 shelf boards; each row filled with thin box record sleeves in 10 shared jewel-tone materials, some leaning, plus... | 2.5 x 0.4 | - | - | 2 |
| structure | Plum plaster dollhouse shell with walnut plank floor | `(inline architecture in createMusicView)` | Plane floor with procedural walnut-plank CanvasTexture, box back/side walls (WALL_H 4.4) in plum plaster texture with walnut wainscot, brass cap trim and a low front cur... | 20 x 12.4 | - | - | 1 |
| surface | Round walnut pedestal side table (lamp or records variant) | `sideTable` | Cylinder top (r 0.34) on a walnut pedestal with disc foot; variant A adds a brass stem lamp with emissive shade, variant B adds two stacked record sleeves instead. | 0.68 x 0.68 | - | 0.59 | 3 |
| surface | Walnut listening-station console (counter) | `(inline listening console block)` | Long walnut box body 0.65x3.6 with darker top slab and plinth and a brass rail cylinder along the room edge; headphone stands and a sleeve stack sit on top (separate ent... | 0.8 x 3.8 | - | 1.04 | 1 |
| surface | Walnut record-player credenza with turntable and bookshelf ... | `(inline record-player credenza block)` | Low walnut box credenza with darker top, short feet and an open shelf of upright sleeves; on top a black plinth turntable (platter, spinning disc with brass label, tonea... | 2.75 x 1.05 | - | 0.74 | 1 |

### Books (grand little library) (room id `books`, file `web/books3d.js`)

| Functional type | Skin (3D model) | Builder | Construction (primitives/materials) | Footprint (units) | Seat ht | Surface ht | Count |
|---|---|---|---|---|---|---|---|
| decor | Deep green central rug with diamond lattice | `(inline rug in createBooksView)` | Flat PlaneGeometry 8.6x5.4 with CanvasTexture: green field, brass and cream double border, faint diagonal diamond lattice and a ring of cream dots. | 8.6 x 5.4 | - | - | 1 |
| fixture | Rolling library ladder on a brass rail | `(inline ladder block)` | Horizontal brass cylinder rail (16.6 long at y 3.98) on 4 brass brackets along the back shelves; ladder of 2 walnut side rails, 9 cylinder rungs, 2 disc wheels and 2 bra... | 0.76 x 0.6 | - | - | 1 |
| lighting | Banker's lamp, green glass shade on brass stem | `bankersLamp` | Brass disc base, tilted brass stem, and a horizontal capsule shade in the shared emissive green bankerShadeMat; group placed on the reading table at y=0.83. | 0.26 x 0.26 | - | - | 3 |
| lighting | Brass floor lamp with warm open shade | `floorLamp` | Brass disc base and pole, an open-ended tapered cylinder shade in the shared emissive lampShadeMat, and a small brass finial cylinder. | 0.38 x 0.38 | - | - | 2 |
| prop | Globe on a walnut stand with brass meridian | `(inline globe block)` | Walnut-dark disc base, walnut post, a tilted sphere ball in muted green, and a brass torus meridian ring. | 0.72 x 0.72 | - | - | 1 |
| prop | Open book on the reading table | `(inline open book in reading table block)` | Two thin cream paper boxes angled off a center spine (rotation.z +-0.13) forming an open book. | 0.6 x 0.42 | - | - | 1 |
| prop | Stack of bound books (table dressing) | `bookStack` | Vertical stack of n slightly rotated box books, each a fresh std() material in a random SPINE_COLORS cloth tone, sizes scaled by parameter s. | 0.52 x 0.35 | - | - | 6 |
| seat | Caramel leather wingback-style armchair with throw pillow | `armchair` | Leather boxes: seat base, lighter seat cushion, tilted back, rolled-look arm boxes with top caps, angled wing boxes, 4 short walnut-dark feet, and a cream throw pillow b... | 1.24 x 0.92 | 0.63 | - | 2 |
| seat | Walnut reading chair with green cushion and slatted back | `readingChair` | Walnut box seat slab, green cushion box on top, 2 back posts with a top rail and mid slat boxes, and 4 cylinder legs. | 0.52 x 0.5 | 0.57 | - | 8 |
| storage | Card-catalog cabinet, 24 drawers (canvas front) | `(inline card catalog block)` | Walnut box carcass with a PlaneGeometry front carrying a CanvasTexture of 6x4 drawer fronts (cream label plates and brass pulls drawn in 2D), darker top and plinth slabs... | 2.66 x 0.64 | - | 1.7 | 1 |
| storage | Walnut library bookshelf bay, 5 rows, instanced books | `shelfBay` | Walnut box frame (plinth, sides, back, cornice with brass strip) with 5 shelf boards; books are NOT meshes in the bay - the builder records specs and all books across al... | 2.85 x 0.5 | - | - | 11 |
| structure | Deep green plaster dollhouse shell with walnut plank floor | `(inline architecture in createBooksView)` | Plane floor with procedural walnut-plank CanvasTexture, box walls (WALL_H 5.0) in green plaster texture with walnut-dark baseboards and brass cap trim, low front curb, g... | 20 x 12.4 | - | - | 1 |
| surface | Long walnut reading table with lower shelf | `(inline reading table block)` | Box top 5.8x1.7 on 4 turned cylinder legs (walnut-dark), with a lower walnut shelf board holding 7 upright bound volumes (separate boxes added directly to the room). | 5.8 x 1.7 | - | 0.84 | 1 |
| surface | Round walnut nook side table on a round braided-look rug | `readingNook (side table + round rug portion)` | Side table: cylinder top (r 0.3) on a walnut-dark pedestal. Rug: flat CircleGeometry r 1.45 in a plain tan-brown material under the whole nook group. | 0.6 x 0.6 | - | 0.61 | 2 |

### Random (playful eclectic lounge) (room id `random`, file `web/random3d.js`)

| Functional type | Skin (3D model) | Builder | Construction (primitives/materials) | Footprint (units) | Seat ht | Surface ht | Count |
|---|---|---|---|---|---|---|---|
| decor | Playing-card rug with three fanned aces | `(inline rug in createRandomView)` | Flat PlaneGeometry 8.2x5.1 with CanvasTexture: cream woven field, coral border, teal dashed stitch line, and three drawn playing cards (ace of hearts, spades, diamonds) ... | 8.2 x 5.1 | - | - | 1 |
| decor | Potted plant, terracotta pot with leaf rosette | `pottedPlant` | Tapered terracotta cylinder pot with a dark soil disc, and 6 flattened sphere fronds in 3 green materials arranged radially; scale s is a parameter. | 0.6 x 0.6 | - | - | 3 |
| decor | Round braided rug, concentric accent rings | `(inline braided rug block)` | Flat CircleGeometry r 1.85 with a CanvasTexture of concentric rings cycling mustard, cream, teal, cream, coral, cream. | 3.7 x 3.7 | - | - | 1 |
| fixture | Coral jukebox with glowing arch and record window | `(inline jukebox block)` | Coral box body crowned by a half-cylinder arch, a half-torus glowing arch band and a lit window box both in the shared emissive jukeGlowMat, a black cylinder record with... | 1.15 x 0.62 | - | - | 1 |
| fixture | Popcorn cart with glass popper, awning and POPCORN sign | `(inline popcorn cart block)` | Red box body with cream counter slab, transparent glass popper box with red lid and 26 small sphere popcorn kernels inside, striped-canvas awning box on 4 brass poles, t... | 1.95 x 1.25 | - | 1.12 | 1 |
| lighting | Arched brass floor lamp over the beanbags | `(inline arched floor lamp block)` | Brass disc base and tall pole, a quarter-torus brass arc arm, an open tapered cylinder shade and a sphere bulb, both in the shared emissive lampGlowMat. | 0.6 x 0.6 | - | - | 1 |
| prop | Giant foam-style die with pip faces | `giantDie` | Single BoxGeometry mesh with 6 materials, each a CanvasTexture face (white with dark pips, values 3,4,1,6,2,5), resting on the floor. | 1.55 x 1.55 | - | - | 2 |
| prop | Telescope on a wood tripod, aimed at the window | `(inline telescope block)` | Three splayed wood cylinder legs, brass mount cylinder, and a tilted tube group: blue-metal cylinder tube with brass eyepiece and rim cylinders, nose up (rotation.x -0.6... | 0.75 x 0.75 | - | - | 1 |
| seat | Beanbag chair, squashed sphere with dimple | `beanbag` | Sphere squashed to 0.62 height in a rough fabric-tone material, plus a smaller flattened sphere dimple on top in the same color (a second fresh material); scale s and co... | 1.43 x 1.43 | 0.66 | - | 4 |
| seat | Coral armchair with lighter coral cushion | `armchair` | Colored boxes: seat base, back, two arms, a lighter contrasting seat cushion, and 4 short wood cylinder feet; material is a parameter (coral instance here). | 0.95 x 0.85 | 0.63 | - | 1 |
| seat | Round mismatched game stool, pedestal base | `(inline stool loop in board-game table block)` | Cylinder seat (r 0.3) in an accent color on a wood pedestal cylinder with a disc foot; seat colors cycle mustard, teal, coral, teal. | 0.6 x 0.6 | 0.53 | - | 4 |
| seat | Teal two-seat sofa with mustard throw pillow | `sofa` | Teal boxes: seat base, back, two arms; two lighter teal seat cushions, a rotated mustard throw pillow box, and 4 short wood cylinder feet. | 2.3 x 0.95 | 0.71 | - | 1 |
| storage | Low walnut bookshelf with colorful books and top plant | `(inline bookshelf block)` | Solid walnut-tone box carcass (frame color material) with 3 shelf boards; rows of upright box books in 6 shared palette colors with occasional gaps, plus a tiny terracot... | 2.2 x 0.34 | - | - | 1 |
| structure | Warm plaster dollhouse shell, color-blocked back wall, arch... | `(inline architecture in createRandomView)` | Plane floor with pale-oak CanvasTexture; box walls (WALL_H 4.4) in warm plaster with trim caps/baseboards; three flat color-block panels (mustard/teal/coral) on the back... | 20 x 12.4 | - | - | 1 |
| surface | Checkerboard game table with pieces mid-game | `(inline board-game table block)` | Box top with an 8x8 checker CanvasTexture on a wood rim slab, 4 box legs; 9 flat cylinder checker pieces in coral and ink (one stacked pair) placed mid-game on top. | 1.86 x 1.86 | - | 0.79 | 1 |
| surface | Oval wood coffee table with book stack and cup | `(inline coffee table block)` | Squashed cylinder top (r 0.62, z-scale 0.68) on a single pedestal cylinder; three stacked colored book boxes and a small white cup cylinder sit on top. | 1.24 x 0.84 | - | 0.46 | 1 |

### Bay Area (room id `bay-area`, file `web/bay-area3d.js`)

| Functional type | Skin (3D model) | Builder | Construction (primitives/materials) | Footprint (units) | Seat ht | Surface ht | Count |
|---|---|---|---|---|---|---|---|
| decor | 'BAY AREA' steel plaque sign | `(inline sign mesh)` | Plane 2.6x0.65 with CanvasTexture dark steel plaque, light border and serif 'BAY AREA' lettering, metalness 0.3. | 2.6 x 0.65 | - | - | 1 |
| decor | Bay-blue wave-motif rug | `(inline rug mesh)` | PlaneGeometry 9.6x7.0 with CanvasTexture: bay-blue field, fog-grey border, wave arcs and one bridge-orange stitch line; MeshStandardMaterial roughness 1. | 9.6 x 7 | - | - | 1 |
| decor | Coffee-bar menu board | `(inline menuBoard mesh)` | Plane 1.5x1.85 with CanvasTexture (cream board, 'COFFEE BAR' header, faux menu lines) on redwood-dark backing box. | 1.5 x 1.85 | - | - | 1 |
| decor | Redwood planter with leafy plant / olive | `planter(x,z,s)` | Redwood box planter with steel rim, brown cylinder trunk, 6 icosahedron leaf blobs in 3 greens scaled by s. | 0.9 x 0.9 | - | - | 5 |
| fixture | Redwood coffee-bar counter with steel top | `(inline coffeeBar group)` | Box counter body 5.2x1.05x1.05 in redwood with vertical steel inlay strips, steel top slab and redwood-dark plinth; group rotated -90deg to hug right wall. | 1.35 x 5.5 | - | 1.145 | 1 |
| lighting | Sconce glow orb | `(inline sconce loop)` | Sphere 0.11r in shared emissive sconceGlowMat on small steel-dark box mount; emissive intensity driven by time of day. | 0.22 x 0.22 | - | - | 3 |
| prop | Bay view scenery: water, hills, skyline, suspension bridge,... | `(inline outside group)` | Large water plane with wave CanvasTexture, shoreline plane, flattened sphere hills, box skyline blocks, bridge-orange box towers/deck with beam() cable/suspender cylinde... | 72 x 26 | - | - | 1 |
| prop | Espresso machine, cups, vase and cake dome | `(inline coffeeBar group)` | Steel box espresso machine (0.62x0.36x0.44) with group heads/drip tray, small white cylinders as cups, green cylinder vase with pink sphere bloom, glass hemisphere cake ... | 5.2 x 1.05 | - | - | 1 |
| seat | Cable-car bench | `cableCarBench(x,z)` | 4 horizontal redwood seat slat boxes, 3 reclined back slats, dark-steel end frames with armrests and torus arch rails, brass grip pole with torus hanging strap and orang... | 3.96 x 0.75 | 0.485 | - | 2 |
| seat | Fog-grey armchair, redwood frame | `armchair(x,z,rotY)` | Redwood-dark box base/back frame, grey upholstery seat cushion (0.88x0.18x0.80) and back cushion, dark-grey arm boxes. | 0.95 x 0.85 | 0.58 | - | 2 |
| seat | Fog-grey low sofa, redwood frame | `sofa(x,z,rotY)` | Redwood-dark box base/frame, grey upholstery seat cushion box and back cushion, dark-grey arm boxes, one bridge-orange throw cushion per side. | 3 x 0.95 | 0.62 | - | 1 |
| seat | Steel-post bar stool, redwood disc seat | `(inline stool loop)` | Cylinder steel-dark post, disc foot, small steel footring cylinder, and redwood cylinder seat 0.27r x 0.07 thick centered y=0.82. | 0.6 x 0.6 | 0.855 | - | 2 |
| storage | Low redwood bookshelf with book blocks | `(inline shelf group)` | Redwood-dark box carcass 0.5x1.15x3.2, 2 steel shelf rails, 18 colored book boxes of varying heights. | 0.5 x 3.2 | - | - | 1 |
| storage | Steel wall shelves with jars | `(inline shelf loop)` | Two box shelves 0.38x0.06x3.6 in steel, each with 6 cylinder jars (0.09r x 0.24h) in 3 rotating jar materials. | 0.38 x 3.6 | - | 2.18 | 2 |
| structure | Redwood/steel dollhouse shell with bay window wall | `(inline in createBayAreaView)` | Box walls in fog-grey plaster canvas texture, redwood floor planks and baseboards, brushed-steel cap rails/inlays, 4-bay steel/redwood window wall (WIN_BOT 0.95 to WIN_T... | 20 x 12.4 | - | - | 1 |
| surface | Round steel-top side table | `sideTable(x,z)` | Steel cylinder top disc 0.42r x 0.05, redwood-dark tapered post, steel-dark disc foot; one small white cup cylinder on top. | 0.84 x 0.84 | - | 0.605 | 3 |

### New York (Manhattan lounge) (room id `new-york`, file `web/new-york3d.js`)

| Functional type | Skin (3D model) | Builder | Construction (primitives/materials) | Footprint (units) | Seat ht | Surface ht | Count |
|---|---|---|---|---|---|---|---|
| decor | Deli menu board | `(inline menuBoard mesh)` | Plane 1.5x2.0 with dark CanvasTexture board, brass border, 'DELI MENU' header and faux price lines, on steel backing box. | 1.5 x 2 | - | - | 1 |
| decor | Framed skyline prints | `(inline print loop)` | Planes 1.5x1.1 with shared CanvasTexture skyline line art on cream, each on steel backing box. | 1.5 x 1.1 | - | - | 3 |
| decor | Navy city-grid rug | `(inline rug mesh)` | Plane 6.4x4.8 with CanvasTexture navy field, cream grid lines, brass border and cream inner border. | 6.4 x 4.8 | - | - | 1 |
| decor | Potted leafy plant | `pottedPlant(x,z,s)` | Dark cylinder pot, brown trunk cylinder, 6 flattened sphere leaves in 3 greens arranged radially, scaled by s. | 0.6 x 0.6 | - | - | 4 |
| fixture | Deli counter with marble top and glass display case | `(inline deli group)` | Subway-tile box counter 1.15x1.06x4.6, marble-texture top slab, steel plinth, glass box display case with 9 flattened sphere pastries, steel coffee urn, cup stack and em... | 1.45 x 4.9 | - | 1.16 | 1 |
| lighting | Brick-wall sconce orb | `(inline sconce loop)` | Sphere 0.11r in emissive lampMat on small steel box mount. | 0.22 x 0.22 | - | - | 3 |
| lighting | Yellow-shade table lamp | `(inline sideTable group, shade mesh)` | Steel stem cylinder on side table with open cylinder shade in taxi-yellow emissive material (lampMat-driven by time of day via separate section variable). | 0.52 x 0.52 | - | - | 1 |
| prop | Manhattan skyline backdrop | `(inline skyline meshes)` | Plane 34x9.4 with CanvasTexture towers (color map) plus matching emissive window-grid texture that lights at night, over a plain sky plane 46x15. | 34 x 9.4 | - | - | 1 |
| seat | Bentwood/leather dining chair, steel legs | `chair(x,z,yaw)` | Wood seat box, leather pad box on top, wood back box with leather back pad, 4 slim steel cylinder legs. | 0.5 x 0.48 | 0.555 | - | 15 |
| seat | Leather banquette with tufted back | `banquette(x,z,w,rotY)` | Leather-dark box base and tall back, leather seat cushion box, 3 tufted back panels; builder also adds marble cafe tables and chairs in front (inventoried separately). | 4.6 x 1.02 | 0.68 | - | 2 |
| seat | Leather round counter stool, steel post | `(inline stool loop)` | Leather cylinder seat 0.30r x 0.09 thick centered y=0.78, steel post cylinder and steel disc foot. | 0.6 x 0.6 | 0.825 | - | 4 |
| seat | Taxi-yellow bench | `(inline taxiBench group)` | Dark box base, taxi-yellow seat cushion box and back box, checker-stripe canvas-texture trim box between them, steel box feet. | 4.62 x 1.02 | 0.59 | - | 1 |
| storage | Steel wall shelves with jars | `(inline shelf loop)` | Two steel box shelves 0.42x0.06x1.7, each with 4 cylinder jars 0.09r x 0.26h in 4 rotating materials. | 0.42 x 1.7 | - | 2.23 | 2 |
| structure | Brick/tile dollhouse shell with steel window wall | `(inline in createNewYorkView)` | Dark walnut plank floor, exposed-brick right wall and white subway-tile left wall (canvas textures), black-steel front curb/caps, back steel window wall with 4 glass pan... | 20 x 12.4 | - | - | 1 |
| surface | Banquette marble cafe table | `banquette(x,z,w,rotY) (embedded tables)` | Marble box top 1.05x0.08x0.85 on single steel box pedestal, with small cylinder plate on top. | 1.05 x 0.85 | - | 0.78 | 4 |
| surface | Marble side table beside taxi bench | `(inline sideTable group)` | Marble cylinder top 0.34r x 0.06 on steel post/foot, with two stacked book boxes beside it on the floor/table area in room space. | 0.68 x 0.68 | - | 0.65 | 1 |
| surface | Round marble cafe table | `roundTable(x,z,seats,yawOff)` | Marble cylinder top 0.82r x 0.07, steel tapered pedestal and disc foot, per-seat plate/cup cylinders, central vase cylinder with pink sphere bloom; builder also places c... | 1.64 x 1.64 | - | 0.785 | 4 |

### Los Angeles (room id `los-angeles`, file `web/los-angeles3d.js`)

| Functional type | Skin (3D model) | Builder | Construction (primitives/materials) | Footprint (units) | Seat ht | Surface ht | Count |
|---|---|---|---|---|---|---|---|
| decor | 'LOS ANGELES' walnut plaque sign | `(inline sign mesh)` | Plane 3.6x0.56 with CanvasTexture dark walnut plaque, brass border, cream serif 'LOS ANGELES' lettering. | 3.6 x 0.56 | - | - | 1 |
| decor | Framed abstract sunset prints | `(inline art loop)` | Planes 0.95x1.2 with shared CanvasTexture concentric sunset arcs, each on walnut-dark frame box. | 0.95 x 1.2 | - | - | 2 |
| decor | Indoor potted palm | `pottedPalm(x,z,s)` | Terracotta tapered cylinder pot with walnut-dark rim and soil disc, 2 leaning trunk cylinders, 8 flattened sphere fronds in 4 greens plus upright spear, scaled by s. | 0.84 x 0.84 | - | - | 6 |
| decor | Juice-bar menu board | `(inline bar group, menu mesh)` | Plane 2.2x1.3 with CanvasTexture cream board listing 'JUICE BAR' and 4 named juices in serif text, on walnut-dark backing box. | 2.2 x 1.3 | - | - | 1 |
| decor | Mid-century geometric rug | `(inline rug mesh)` | Plane 8.6x6.0 with CanvasTexture cream field, coral end bands, green stripes, scallop half-circle rows with walnut centers. | 8.6 x 6 | - | - | 1 |
| decor | Sunburst wall clock | `(inline clock group)` | 12 walnut box rays with brass sphere tips around cream cylinder face, walnut torus rim, walnut hands and brass pin. | 1.72 x 1.72 | - | - | 1 |
| decor | Window planter trough with leaf blobs | `(inline trough loop)` | Long walnut box trough 17.5x0.42x0.55 under windows with 26 icosahedron leaf blobs in 3 greens spilling over. | 17.5 x 0.55 | - | 0.42 | 1 |
| fixture | Juice/smoothie bar counter | `(inline bar group)` | Coral paneled box counter 4.4x1.02x0.95 with coral-soft strips, walnut end caps, terrazzo-texture stone top slab, emissive under-counter glow strip; group rotated -90deg... | 1.2 x 4.65 | - | 1.115 | 1 |
| lighting | Sconce glow sphere | `(inline sconce loop)` | Spheres 0.13r in shared emissive sconceGlowMat, no mount/fixture body. | 0.26 x 0.26 | - | - | 4 |
| prop | Blenders, fruit bowl, glasses and pitcher | `(inline bar group)` | Two blenders (dark box bases, glass cylinder jars, coral/green smoothie cylinders, lids), walnut bowl with 5 orange/lemon spheres, 4 translucent glass cylinders and oran... | 4.4 x 0.95 | - | - | 1 |
| seat | Coral bar stool, walnut pedestal | `(inline bar group, stool loop)` | Coral cylinder seat 0.30r x 0.09 thick centered y=0.78 (bar local), walnut-dark post cylinder and disc foot. | 0.6 x 0.6 | 0.825 | - | 4 |
| seat | Mid-century lounge armchair | `armchair(x,z,rotY,seatMat)` | Walnut box seat frame on tapered legs, seat cushion box, tilted back cushion, walnut arm boxes. | 1.11 x 0.85 | 0.555 | - | 4 |
| seat | Mid-century low sofa, walnut frame | `sofa(x,z,rotY,seatMat,pillowMat)` | Walnut box frame on 4 tapered leg() cylinders, two seat cushion boxes, two tilted back cushions, walnut back rail and arm boxes, two throw pillows. | 2.9 x 1.05 | 0.63 | - | 2 |
| storage | Juice-bar back shelves with fruit jars | `(inline bar group, shelf loop)` | Two walnut box shelves (in bar local space) each with 7 cylinder jars in 5 fruit-color materials plus walnut-dark lids. | 4 x 0.34 | - | 1.88 | 2 |
| storage | Low walnut credenza with record player | `(inline credenza group)` | Long walnut box body 0.55x0.58x3.9 on tapered legs with walnut-dark top slab and sliding-door seams/brass pulls; on top: record player (plinth, black disc, coral label),... | 0.6 x 4 | - | 0.865 | 1 |
| structure | Sand-plaster dollhouse shell with floor-to-ceiling window w... | `(inline in createLosAngelesView)` | Terrazzo floor (canvas chips), warm sand plaster side walls, walnut trim/baseboards, back window wall: low walnut sill, 5 glass bays with walnut pillars/mullions (glass ... | 20 x 12.4 | - | - | 1 |
| surface | Walnut coffee table | `(inline coffee table group)` | Walnut slab box 1.7x0.07x0.85 on 4 splayed leg() cylinders, lower walnut-dark shelf, terracotta bowl cylinder and 2 stacked book boxes on top. | 1.7 x 0.85 | - | 0.435 | 1 |
| surface | Walnut drum side table | `(inline drum table loop)` | Solid walnut cylinder 0.26-0.30r x 0.50h with small cream cup cylinder on top. | 0.6 x 0.6 | - | 0.5 | 4 |

### Seattle lounge (room id `seattle`, file `web/seattle3d.js`)

| Functional type | Skin (3D model) | Builder | Construction (primitives/materials) | Footprint (units) | Seat ht | Surface ht | Count |
|---|---|---|---|---|---|---|---|
| decor | Coffee menu board (sign) | `(inline menu board)` | Plane with canvas-drawn 'COFFEE' menu texture in cedar-dark box frame. | 0.05 x 1.27 | - | - | 1 |
| decor | Evergreen garland on front curb | `(inline garland loop)` | 27 icosahedron leaf blobs alternating evergreen materials along the front curb, with cream sphere berries every 5th blob. | 17.9 x 0.28 | - | - | 27 |
| decor | Potted evergreen (young spruce) | `pottedEvergreen` | Slate cylinder pot with soil disc and cedar-dark trunk, 3 stacked evergreen cone tiers. | 0.6 x 0.6 | - | - | 5 |
| fixture | Stacked-slate fireplace | `(inline fireplace block)` | Slate canvas-texture box surround, cedar mantel shelf, black firebox box, cylinder cedar logs, emissive cone flames and ember box, cream-pot evergreen cone sprigs on man... | 0.62 x 3.3 | - | - | 1 |
| lighting | Harbor-window string lights | `(inline string-lights block)` | 17 small emissive spheres on thin dark cylinder wire segments in a shallow catenary sag. | 10.6 x 0.05 | - | - | 17 |
| lighting | Wall sconce glow orbs | `(inline sconce loop)` | Small emissive sphere on a short cedar-dark cylinder stem; no shade. | 0.22 x 0.22 | - | - | 5 |
| prop | Coffee grinder | `(inline grinder in coffee-bar block)` | Dark-steel box body, tapered cylinder hopper in coffee-brown, steel doser cylinder. | 0.3 x 0.3 | - | - | 1 |
| prop | Espresso machine | `(inline espresso machine in coffee-bar block)` | Steel box body/drip tray/cup-warmer, 2 group-head cylinders with portafilter baskets and angled cedar handles, steam wand, gauge/dials, demitasse and warming cups. | 0.56 x 0.82 | - | - | 1 |
| seat | Cafe chair with plaid pad and curved back | `chair` | Cedar box seat with plaid cushion box, open half-cylinder curved back shell, 4 thin cylinder legs. | 0.5 x 0.5 | 0.57 | - | 8 |
| seat | Coffee-bar stool | `(inline bar stools in coffee-bar block)` | Round cedar cylinder seat, single cedar-dark center leg cylinder, brass foot-ring cylinder. | 0.6 x 0.6 | 0.815 | - | 5 |
| seat | Plaid 3-seat sofa | `sofa` | Cedar-dark box base, 3 plaid cushion boxes and tilted plaid back cushions over a plaid back frame, plaid box arms, short cylinder feet, cream/evergreen pillows and a fol... | 3.62 x 1.05 | 0.7 | - | 2 |
| seat | Plaid armchair | `armchair` | Cedar-dark box base, plaid cushion box, tilted plaid back box, 2 plaid box arms, cream pillow box. | 1.24 x 0.9 | 0.6 | - | 2 |
| seat | Window-seat bench with plaid cushions | `(inline window-seat block)` | Cedar-dark box base and back rail, 4 flannel-plaid canvas-texture cushion boxes, cream/evergreen throw pillow boxes. | 8.6 x 0.95 | 0.58 | - | 1 |
| storage | Cedar bookshelf with books | `(inline bookshelf block)` | Cedar frame boxes with back panel, 3 shelves filled by a seeded-random loop of thin book boxes in slate/evergreen/rust/cream spines. | 0.34 x 2.66 | - | - | 1 |
| storage | Coffee-bar wall shelves with mugs/jars | `(inline wall shelves behind bar)` | Two cedar box shelves on right wall, each with 6 cylinders alternating mugs and jars. | 0.36 x 3.4 | - | - | 2 |
| storage | Glass pastry case | `(inline pastry case in coffee-bar block)` | Transparent glass box on cedar-dark base slab, 6 squashed sphere pastries inside. | 0.9 x 1.2 | - | - | 1 |
| structure | Cedar/slate harbor lounge shell | `(inline architecture)` | Cedar plank floor (canvas texture) and cream plaster walls as box() walls with cedar cap/base trim and ceiling beams, slate floor inlay, one 11.4-wide harbor panorama pa... | 20 x 12.4 | - | - | 1 |
| surface | Cedar coffee table | `(inline coffee table block)` | Wood-texture box top, cedar-dark lower shelf and 4 box legs; dressed with 2 mug cylinders, 3 stacked book boxes and an evergreen cone sprig in a pot. | 1.9 x 0.95 | - | 0.5 | 1 |
| surface | Coffee bar counter (cedar-slat, slate top) | `(inline coffee-bar block)` | Box body with cedar-slat canvas texture, slate box top slab, cedar-dark plinth, brass cylinder foot rail along room side. | 1.5 x 6.9 | - | 1.15 | 1 |
| surface | Round cedar cafe table | `roundTable` | Large cylinder wood-texture top on a tapered cylinder pedestal; dressed with mug cylinders, saucers and a center evergreen cone sprig. | 1.7 x 1.7 | - | 0.805 | 3 |
| surface | Round cedar side table (armchair pair) | `(inline side table + basket between armchairs)` | Cylinder wood-texture top disc on a cedar-dark pedestal cylinder, with a green mug; beside it a woven-look cylinder floor basket with folded plaid throw. | 0.64 x 0.64 | - | 0.63 | 1 |
| surface | Round cedar side table with mug | `(inline side tables in window-seat block)` | Cylinder cedar top disc, single cedar-dark pedestal cylinder, small clay mug cylinder. | 0.6 x 0.6 | - | 0.65 | 2 |

### London lounge (room id `london`, file `web/london3d.js`)

| Functional type | Skin (3D model) | Builder | Construction (primitives/materials) | Footprint (units) | Seat ht | Surface ht | Count |
|---|---|---|---|---|---|---|---|
| decor | Potted palm / olive-style plant | `pottedPlant` | Walnut-brown cylinder pot with soil disc and trunk, 7 flattened scaled sphere leaves in 3 green materials arranged radially. | 0.6 x 0.6 | - | - | 4 |
| fixture | Marble fireplace with brass grate dogs | `(inline fireplace block)` | Marble box legs/lintel/hearth, walnut mantel shelf, black firebox box, cylinder logs, brass sphere-and-bar grate dogs, 3 emissive cone flames; mantel dressed with brass ... | 0.9 x 3.4 | - | - | 1 |
| fixture | Red telephone-box kiosk | `(inline telephone kiosk block)` | Red box plinth/corner posts/entablature, glass pane sheets with red lattice bars on all 4 sides, brass door handle cylinder, red half-dome sphere roof with brass finial,... | 1.11 x 1.11 | - | - | 1 |
| lighting | Brass wall sconce with glowing shade | `(inline sconce loop)` | Brass box backplate and arm cylinder with an open emissive cylinder shade. | 0.4 x 0.24 | - | - | 3 |
| prop | Ceramic teapot | `teapot` | Squashed sphere body in cream ceramic, brass lid cylinder and knob sphere, tilted cylinder spout, torus half handle. | 0.4 x 0.2 | - | - | 4 |
| prop | Teacup and saucer | `teacup` | Flat cylinder saucer, tapered cylinder cup, thin cylinder tea surface in brown. | 0.17 x 0.17 | - | - | 8 |
| prop | Tiered cake stand | `cakeStand` | Brass foot/stem/knob cylinders, 3 cream tier discs decreasing upward, 5/4/3 small colored sphere cakes per tier. | 0.52 x 0.52 | - | - | 2 |
| seat | Bentwood tea chair with oxblood pad | `teaChair` | Round walnut-light cylinder seat with oxblood cushion cylinder on top, torus half hoop back, 2 back post cylinders, 4 thin cylinder legs. | 0.52 x 0.52 | 0.525 | - | 6 |
| seat | Chesterfield armchair (1.25 wide) | `chesterfield` | Same construction as the sofa at armchair width: single seat cushion, rolled arms/back, tuft buttons, turned feet. | 1.25 x 0.95 | 0.58 | - | 2 |
| seat | Chesterfield sofa (3.4 wide) | `chesterfield` | Dark base box, seat cushion boxes, back panel with rolled top cylinder rail, rows of small dark sphere tuft buttons, rolled arms (box + cylinder roll + sphere scroll), s... | 3.4 x 0.95 | 0.58 | - | 2 |
| storage | Walnut bookcase with globe | `(inline bookcase block)` | Walnut-dark box carcass with walnut top, 4 shelves filled by seeded-random book boxes in muted cloth colors, and a blue-green sphere globe on a walnut stand on top. | 0.56 x 4.8 | - | - | 1 |
| structure | Racing-green/walnut lounge shell with sash windows | `(inline architecture) + panelRun + sashWindow` | Walnut plank floor (canvas texture), green-tinted plaster box walls with brass cap trim, walnut wainscot panelRun() runs, and 4 sashWindow() groups (walnut frame, six-ov... | 20 x 12.4 | - | - | 1 |
| surface | Brass tea trolley | `(inline tea trolley block)` | Two walnut box shelves with brass trim, 4 brass post cylinders with torus wheels; carries cakeStand() and teapot()/teacup(). | 1.19 x 0.69 | - | 0.88 | 1 |
| surface | Round marble tea table | `teaTable` | Marble cylinder top on tapered walnut-dark pedestal with flared base; dressed per call with cakeStand() (optional), teapot() and 2 teacup(); builder also places 3 teaCha... | 1.24 x 1.24 | - | 0.75 | 2 |
| surface | Round side table with brass lamp | `sideTableLamp` | Walnut cylinder top disc on pedestal with flared base, brass lamp stem cylinder and open emissive cylinder shade. | 0.68 x 0.68 | - | 0.58 | 2 |
| surface | Walnut coffee table with tea set and books | `(inline coffee table block, uses teapot/teacup)` | Walnut box top with brass edge slab, walnut-dark box body, 4 brass cylinder feet; dressed with teapot(), 3 teacup() and 3 stacked book boxes. | 2.06 x 1.11 | - | 0.49 | 1 |

### Tokyo lounge (room id `tokyo`, file `web/tokyo3d.js`)

| Functional type | Skin (3D model) | Builder | Construction (primitives/materials) | Footprint (units) | Seat ht | Surface ht | Count |
|---|---|---|---|---|---|---|---|
| decor | Abstract ink art and neon ring | `(inline ink art + neon ring block)` | Framed plane with canvas ink motif (indigo arcs, cherry disc, no lettering) and a separate magenta emissive torus ring beside it. | 0.05 x 1.27 | - | - | 1 |
| decor | Bonsai on low stand | `(inline bonsai block)` | Dark wood box stand, indigo cylinder pot, tilted trunk cylinder, 3 flattened icosahedron foliage blobs in greens. | 0.9 x 0.6 | - | - | 1 |
| decor | Cherry-blossom branch in tall vase | `(inline cherry branch block)` | Tall indigo tapered cylinder vase with neck, 3 angled branch cylinders, 12 icosahedron blossom clusters in 3 pink materials; plus 4 flat circle fallen petals on the floo... | 0.6 x 0.6 | - | - | 1 |
| decor | Noren curtain with ring motif | `(inline noren in ramen bar block)` | Two indigo canvas-texture plane panels (white ring motif, no lettering) hanging from a trim cylinder rod. | 0.05 x 3.4 | - | - | 2 |
| lighting | Paper lantern pendant | `lantern` | Squashed emissive paper sphere with 3 torus ribs and trim caps, hung on a thin trim cord cylinder from the ceiling line. | 0.68 x 0.68 | - | - | 4 |
| seat | Floor cushion (zabuton-style) | `floorCushion` | Two stacked boxes: larger base cushion and smaller top pad, in indigo, cherry-deep or slate-blue cloth materials. | 0.78 x 0.78 | 0.205 | - | 5 |
| seat | Low bench with cushion and folded throw | `(inline bench block)` | Dark wood box seat slab on 4 small trim legs, indigo cushion box on top and a smaller cherry folded-throw box. | 3.4 x 0.8 | 0.55 | - | 1 |
| seat | Ramen counter stool | `(inline ramen stools in ramen bar block)` | Round cherry-deep cylinder seat on a single trim center post cylinder with flared trim base disc. | 0.52 x 0.52 | 0.665 | - | 4 |
| storage | Low wall shelf with ceramics | `(inline low shelf block)` | Two trim box shelves on left wall, each with 4 cylinders alternating vases and bowls in ceramic/indigo/sage/cherry materials (via local jarMatsShelf helper). | 0.42 x 3 | - | - | 2 |
| structure | Shoji screen divider | `shojiScreen` | Warm emissive paper plane in a dark-wood lattice frame (box rails, computed column/row bars) with 2 small foot boxes. | 3.6 x 0.3 | - | - | 3 |
| structure | Tatami/paper-white lounge shell with skyline windows | `(inline architecture)` | Tatami canvas-texture floor plane, paper-white plaster walls built in segments around 3 wide back windows (dark trim mullion grids, glass sheen planes, deep sills), side... | 20 x 12.4 | - | - | 1 |
| surface | Low tea table (chabudai-style) | `(inline low tea table block)` | Dark wood-texture box top with lower shelf box and 4 chunky trim legs; bamboo tray box, squashed sphere tea pot with spout, 4 small ceramic cup cylinders, ikebana bowl w... | 2.2 x 1.2 | - | 0.405 | 1 |
| surface | Ramen counter bar | `(inline ramen bar block)` | Dark wood-texture box counter with dark stone box top slab, trim plinth, cyan neon strip box under lip; 4 ceramic ramen bowls with soup discs, chopstick boxes and cups o... | 1.35 x 5.9 | - | 1.105 | 1 |

## 5. Seat-height audit (all 46 seat skins)

Modeled seat height vs the functional band the skin visually implies. This is the table the interaction system has to fix: a Seat functional object owns ONE seat height, so each skin either adapts to it (scale/sink the cushion stack) or the class splits. Verdicts: 38 too tall, 5 too short, 3 in band.

| Room | Seat skin | Modeled seat ht | Functional band | Verdict |
|---|---|---|---|---|
| bay-area | Cable-car bench | 0.485 | bench 0.42-0.50 | MATCHES |
| bay-area | Fog-grey armchair, redwood frame | 0.58 | lounge 0.38-0.46 | TOO TALL |
| bay-area | Fog-grey low sofa, redwood frame | 0.62 | lounge 0.38-0.46 | TOO TALL |
| bay-area | Steel-post bar stool, redwood disc seat | 0.855 | barstool 0.70-0.80 | TOO TALL |
| books | Caramel leather wingback-style armchair with throw p | 0.63 | lounge 0.38-0.46 | TOO TALL |
| books | Walnut reading chair with green cushion and slatted  | 0.57 | dining chair 0.44-0.52 | TOO TALL |
| food | Communal table bench | 0.505 | bench 0.42-0.50 | TOO TALL |
| food | Stall tasting stool | 0.655 | barstool 0.70-0.80 | TOO SHORT |
| help | Cushioned waiting bench | 0.52 | bench 0.42-0.50 | TOO SHORT |
| help | White-frame armchair | 0.54 | lounge 0.38-0.46 | TOO TALL |
| introductions | Cushioned armchair | 0.6 | lounge 0.38-0.46 | TOO TALL |
| introductions | Two-seat settee | 0.6 | lounge 0.38-0.46 | TOO TALL |
| london | Bentwood tea chair with oxblood pad | 0.525 | dining chair 0.44-0.52 | TOO TALL |
| london | Chesterfield armchair (1.25 wide) | 0.58 | lounge 0.38-0.46 | TOO TALL |
| london | Chesterfield sofa (3.4 wide) | 0.58 | lounge 0.38-0.46 | TOO TALL |
| los-angeles | Coral bar stool, walnut pedestal | 0.825 | barstool 0.70-0.80 | TOO TALL |
| los-angeles | Mid-century lounge armchair | 0.555 | lounge 0.38-0.46 | TOO TALL |
| los-angeles | Mid-century low sofa, walnut frame | 0.63 | lounge 0.38-0.46 | TOO TALL |
| marketplace | Cushioned plank bench | 0.6 | bench 0.42-0.50 | TOO TALL |
| music | Booth bench with high channelled plum back | 0.58 | bench 0.42-0.50 | TOO TALL |
| music | Booth stool, round plum-soft pedestal stool | 0.54 | dining chair 0.44-0.52 | TOO TALL |
| music | Low plum lounge armchair, walnut frame | 0.54 | lounge 0.38-0.46 | TOO TALL |
| music | Piano bench, plum cushion on walnut legs | 0.53 | bench 0.42-0.50 | TOO TALL |
| music | Round plum listening stool, pedestal base | 0.57 | barstool 0.70-0.80 | TOO SHORT |
| new-york | Bentwood/leather dining chair, steel legs | 0.555 | dining chair 0.44-0.52 | TOO TALL |
| new-york | Leather banquette with tufted back | 0.68 | bench 0.42-0.50 | TOO TALL |
| new-york | Leather round counter stool, steel post | 0.825 | barstool 0.70-0.80 | TOO TALL |
| new-york | Taxi-yellow bench | 0.59 | bench 0.42-0.50 | TOO TALL |
| plaza | Banquette bench with high back, small tables and fac | 0.67 | bench 0.42-0.50 | TOO TALL |
| plaza | Planter bench (coral cushion on wood base) | 0.48 | bench 0.42-0.50 | MATCHES |
| plaza | Rattan dining chair with coral cushion and curved sh | 0.57 | dining chair 0.44-0.52 | TOO TALL |
| random | Beanbag chair, squashed sphere with dimple | 0.66 | lounge 0.38-0.46 | TOO TALL |
| random | Coral armchair with lighter coral cushion | 0.63 | lounge 0.38-0.46 | TOO TALL |
| random | Round mismatched game stool, pedestal base | 0.53 | dining chair 0.44-0.52 | MATCHES |
| random | Teal two-seat sofa with mustard throw pillow | 0.71 | lounge 0.38-0.46 | TOO TALL |
| seattle | Cafe chair with plaid pad and curved back | 0.57 | dining chair 0.44-0.52 | TOO TALL |
| seattle | Coffee-bar stool | 0.815 | barstool 0.70-0.80 | TOO TALL |
| seattle | Plaid 3-seat sofa | 0.7 | lounge 0.38-0.46 | TOO TALL |
| seattle | Plaid armchair | 0.6 | lounge 0.38-0.46 | TOO TALL |
| seattle | Window-seat bench with plaid cushions | 0.58 | bench 0.42-0.50 | TOO TALL |
| tech | Workshop stool | 0.655 | barstool 0.70-0.80 | TOO SHORT |
| tokyo | Floor cushion (zabuton-style) | 0.205 | lounge 0.38-0.46 | TOO SHORT |
| tokyo | Low bench with cushion and folded throw | 0.55 | bench 0.42-0.50 | TOO TALL |
| tokyo | Ramen counter stool | 0.665 | barstool 0.70-0.80 | TOO SHORT |
| travel | Cream leather club chair | 0.59 | lounge 0.38-0.46 | TOO TALL |
| travel | Cream leather settee | 0.6 | lounge 0.38-0.46 | TOO TALL |
## 6. PROPOSAL - a functional object + skin asset system (not built)

Everything in this section is a design sketch grounded in the inventory above. Nothing here exists yet; it is the shape the "more comprehensive system" Jared asked for would take, sized by what the catalog actually found.

### 6.1 The core split

Two registries, one shared module (working name `web/assets.js`, imported by every room module the way `plaza3d.js` is imported today):

- **Functional objects** own the contract: anchors, heights, facing, occupancy, interaction verbs. They contain no meshes. Proposed starter set, derived from the catalog's classes:
  - `Seat` - one sitter. Fields: `seatHeight` (from a fixed class table, below), `anchor` (offset from the object's origin to the sit point), `facing` (yaw the sitter adopts), `occupiedBy`. Variants by height class, because the audit shows one Seat height cannot serve a barstool and a floor cushion: `Seat.dining` (0.48), `Seat.lounge` (0.42), `Seat.bar` (0.75), `Seat.floor` (0.20).
  - `BenchSeat` - a Seat with N anchors along an axis (banquettes, benches, sofas, settees - 15 bench + 8 sofa + 5 banquette skins collapse into this one object with different anchor counts).
  - `Surface` - `topHeight`, footprint, and stand anchors around its perimeter (tables, counters, desks). Seat/Surface pairing rules live here: a `Seat.bar` pairs with a 1.00 - 1.10 Surface, a `Seat.dining` with 0.72 - 0.78, a `Seat.floor` with a 0.40 low table. The audit's mismatches (0.655 stools at 1.12 counters, 0.57 listening stools at a 1.04 counter) become pairing errors the registry can flag at build time instead of visual bugs.
  - `Fixture`, `Storage`, `Decor`, `LightingFixture` - non-interactive at first, but registered with footprint and position so pathfinding and future verbs (browse a shelf, read a sign) have something to attach to.
- **Skins** own the model: a skin is a builder function `(THREE, palette) -> THREE.Group` registered under an id (`seat/cafe-rattan`, `seat/barstool-walnut`, `surface/round-table-marble`...). The registry entry declares which functional class it can dress and the seat/surface height it was modeled at, so the system can verify skin-vs-object fit: a skin modeled at 0.57 claiming to dress `Seat.dining` (0.48) is flagged, exactly as section 5 flags it by hand today. Today's 46 seat skins become the first skin library almost as-is - they are already parameterized builder functions; they mostly need extracting from their closures and, for the worst offenders, a height normalization pass (sink the base into the floor or thin the cushion stack so the modeled top meets the class height).

### 6.2 What rooms declare

A room stops hand-building furniture inline and instead declares placements, in server floor coordinates, in the room's layout (see 6.3):

```js
{ object: "Seat.dining", skin: "seat/cafe-rattan", x: 412, y: 300, yaw: 1.57, group: "table-3" }
```

The view's job shrinks to: read the layout, instantiate each functional object, mount its skin, wire pick targets to the object (the help/marketplace prop-registry pattern generalizes to this), and animate occupants. Theme becomes data: re-skinning a room is swapping skin ids in its layout, not editing builder code. The 161 anonymous inline furniture blocks are the migration's long tail - they have to be named and extracted before they can be declared.

### 6.3 What the server needs to know

Sitting is a multi-client behavior (everyone must see Apollo seated, and the seat must be free), so the functional objects - not just their skins - have to exist server-side:

- **Generalize the Lobby precedent.** `LOBBY_LAYOUT` already proves the pattern: server-held geometry in floor coordinates, published via `/api/places`, rendered identically by every client. Extend `layout` from `{desk, portals}` to `{objects: [...]}` for all 17 rooms (today 16 are `layout: null`). Clients keep rendering skins locally; the server never learns what a chair looks like, only where the Seat is.
- **Occupancy state.** A `sit` / `stand` verb pair alongside the existing `move`: the server validates the target object exists in the room layout, is a Seat/BenchSeat, and has a free anchor; records `occupiedBy`; and broadcasts it in the room state/delta stream so late joiners and the Space wrapper see the same room. The seated muse's position pins to the anchor (position + facing) for as long as it sits; walking (joystick or wander) auto-stands. This slots into the same paired-viewer trust model as `move` and `chat_with` - a viewer can sit its own muse, never someone else's.
- **Pathing inputs.** The server already steers muses (the `move` verb's walk targets, wander). With layout objects carrying footprints, walk targets can route around furniture instead of through it, and "walk to that chair, then sit" becomes a two-step the server can sequence: path to the anchor's approach point, then sit.

### 6.4 Migration shape

1. **Extract, don't rewrite.** Lift each room's seat and surface builders into the skin registry with their current geometry (visual parity first), registering modeled heights honestly. The catalog JSON is the checklist: 46 seat skins, 40 surfaces.
2. **Normalize heights per class.** A focused pass over the section 5 table: adjust each skin so its modeled top equals its class height (usually thinning or sinking the cushion stack - the bases are mostly in band already). Deliberate exceptions get their own class instead (Tokyo floor seats).
3. **Declare layouts room by room**, starting with The Cafe (best-documented furniture, hoisted geometries, and the room every visitor sees) and the Lobby (layout plumbing already exists - and it gains its first seats). Each room's inline placements become layout entries; the view deletes its local builders as they are replaced.
4. **Server occupancy + sit verb**, behind the existing test style (`test/move-steer.js` is the template: paired-only, target validation, expiry/release semantics).
5. **Then the fun verbs**: sit is first; the same object model carries "stand at counter", "browse shelf", and "take the stage" later without new plumbing.

### 6.5 Open questions the catalog raises (Jared's calls, eventually)

- **Skin fit policy**: when a beloved skin models at the wrong height, do we rescale the skin, or let the functional object's height follow the skin per room (a taller Seat in Seattle than in Tokyo)? The registry supports either; the catalog's recommendation is fixed class heights, because mixed heights make cross-room pairing and avatar posing harder.
- **Avatar sitting pose**: muses are rigid fluffy bodies (no legs to bend). Sitting will read as "perched at seat height, facing the facing" - the anchor and height do the work, not a pose. Seat height accuracy matters more, not less, because of this.
- **Multi-sitter furniture**: sofas/banquette anchors per place vs one anchor per piece - BenchSeat assumes per-place; the counts in section 3 would grow (a 3-seat sofa is 3 anchors).
- **The Lobby's six locked venues** stay locked and untouched by this; the system is about the 17 live rooms.

---

*Catalog generated 2026-12-13 from a full read of the 17 room modules at the post-MVP working tree. Heights are as modeled in code, not as rendered on any particular client. The companion `docs/asset-catalog.json` carries per-entry construction, placement, verdict, and anchor notes.*
