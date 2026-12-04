# Manhattan Sandbox

A 3D city-building sandbox in Three.js, set in New York City at real scale (1 unit = 1 m). Only the five boroughs are land: Manhattan, Brooklyn, Queens, The Bronx and Staten Island, plus Roosevelt, Randalls/Wards, Governors Island and the Rockaway peninsula. Everything around them is open water. The base map includes the real street network and the real bridges between the boroughs. There are no buildings: you build every structure yourself.

## Run

```bash
npm install
npm run dev        # http://127.0.0.1:5173
npm run build      # static production build in dist/
```

## Controls

The cursor is always a normal, free pointer. No mode captures or hides it, and the game contains no pointer-lock code. Clicking always acts exactly where the cursor points, while flying or walking. The view can be turned three ways, all usable together at any time: the arrow keys, Q/E, or right-drag with the mouse (orbit when flying, look when walking). None of them hides or captures the cursor.

| Action | Input |
|---|---|
| Hover / select / place | Move the mouse / click (in every mode, including walking) |
| Move a selected piece | Drag it |
| Move | W A S D (Shift = faster / run) |
| Turn | ← → (or Q / E). Eased: about 0.1 s to full speed, then a short glide to a stop |
| Tilt / look up and down | ↑ ↓ (flying: tilts in place without changing height) |
| Fly up / down | Space / C (Shift = faster). Walking: Space jumps |
| Orbit (flying) or look (walking) with the mouse | Right-drag. Works alongside the arrow keys and Q/E |
| Pan | Middle-drag |
| Zoom | Scroll / pinch, or `+` / `-`. All the way in is street level (it hands off to walking); all the way out is a map of the five boroughs |
| Cancel / back to Select | Right-click (no drag) or Esc |
| Tools | V select · 1 foundation · 2 slab · 3 wall · 4 column · 5 beam · 6 building · 7 road · 8 bridge · X demolish |
| Rotate / height / snap | R (Shift+R the other way) · [ and ] · G |
| Delete / duplicate / undo | ⌫ · ⌘D · ⌘Z (⇧⌘Z redo) |
| Walk mode | F (or zoom all the way in). WASD walk, ←/→ turn, ↑/↓ look, Shift run, Space jump. F or scroll out to fly again |

A hint bar above the material palette always shows the controls for the current tool or mode.

The placement preview is the placement: clicking commits exactly the position and rotation that the preview is showing, including snapping and street alignment, with no recalculation at click time. A red preview is refused.

Point at the top face of a piece to stack on it, or at a side face to place against it. With snapping on, pieces align their rotation and edges/corners to the nearest piece. Away from other pieces they line up with the nearest street, so 0° means parallel to the street; the panel shows "0° · street". Rotations are added in 15° steps on top of that. Hold Shift while dragging a road to make it straight. Your city autosaves to localStorage, and you can export or import it as JSON.

## Base-map streets

The real street grid comes from OpenStreetMap: 62k street segments, 50k intersections and 800 parks across the five boroughs. It is pre-placed, can't be deleted, and isn't saved with your city. It is drawn at three levels of detail:

- **Near (within about 0.7–1.9 km):** streamed 500 m chunks with asphalt, curbs and sidewalks that stop at intersections, intersection pads, crosswalks, and lane markings (double yellow on two-way arterials, dashed lanes on one-way avenues and expressways).
- **Mid (up to about 9 km):** plain asphalt ribbons merged into 4 km chunks.
- **Far and map view:** a 4096² street/park texture baked once at startup and sampled by the terrain shader. Above about 4 km altitude the terrain and water blend into a cartographic style: light land, white streets, gold arterials, green parks and blue water.

Walk mode uses the real surface heights of streets and sidewalks. Labels are crisp DOM text: boroughs, water bodies, parks, neighbourhoods, bridges and major street names. Each label category has its own typography and zoom range, labels rotate along rivers and streets, and they avoid overlapping each other.

To regenerate the data (the source is the BBBike NYC extract, © OpenStreetMap contributors, ODbL):

```bash
curl -o NewYork.osm.pbf https://download.bbbike.org/osm/bbbike/NewYork/NewYork.osm.pbf
node --max-old-space-size=8192 tools/build-streets.mjs NewYork.osm.pbf   # writes public/data/nyc-streets.{bin,json}
```

The build keeps motorway through residential roads. It drops tunnels and elevated expressways, splits streets at the coastline, and simplifies the geometry while keeping junction points exact.

## Base-map bridges

Brooklyn, Manhattan, Williamsburg, Queensboro, George Washington, Verrazzano-Narrows, Bronx-Whitestone, Throgs Neck, Marine Parkway and Cross Bay (to Rockaway), plus the Macombs Dam, Third Avenue and Broadway bridges over the Harlem River. New Jersey is not modelled, so the GWB ends at a barrier over the Hudson. They are generated at startup from their real centre, bearing, span and deck height, and their ends are extended until they reach land so the approach ramps always connect. They take part in the physics but can't be deleted, and they aren't stored in your save.

## Camera range & walk mode

- **Zoom** is a single continuous control, from about 2 m to 55 km, which fits all five boroughs in frame. As you zoom out, the camera rises and pitches down smoothly. At the near end it sits at eye height looking along the street. At the far end it eases to the island centre and turns north-up for a map view. If you orbit by hand, that tilt persists until it fades as you zoom toward either end.
- **Map scale simplification:** beyond about 2.4 km, buildings switch to simple massing with light roof caps. Sun shadows fade out between 2.4 and 5.5 km, AO is skipped past 2.6 km, and haze thins with altitude, so the island reads as a clean map.
- **Zooming in past about 3 m hands off to walk mode.** You are placed on the real surface under the zoom point (ground, a roof or a bridge deck) with gravity active. If the zoom point is over water, you land on the nearest standable surface within 150 m. If there isn't one, the camera stops at 25 m with a message instead of dropping toward the water. Scrolling out while walking returns to the fly camera.
- **Walk mode (F)** tweens down to a 1.65 m eye height at the point you're looking at. The arrow keys or right-drag look around (yaw and pitch, up to ±89° so you can look straight up or down), and the cursor stays free for building. Walk mode uses perspective correction like an architectural camera: glances up or down to 24° shift the image instead of tilting the camera, so walls and other vertical edges stay vertical. Beyond 24° the camera tilts for real. The overhead camera uses the same correction near the ground and fades it out with altitude. You can't pass through walls, buildings or columns. Steps up to 0.45 m (curbs, slabs) are climbed automatically, while taller ones block you. Bridge decks, approach ramps and parapets are solid, and stepping off an edge drops you. If you fall into the river you return to the last safe spot. All build tools still work, and they place wherever you click. Pressing F again tweens back out to the orbit camera.

## Physics (forgiving)

- Every piece has to rest on the ground, on the riverbed (foundations and columns only), or on other pieces. Nothing floats.
- Loads flow from the top down. A piece fails when the combined centre of mass of it and everything above it falls well outside its support contact area. That catches unsupported overhangs and spans that lose a support. There is a tolerance, so small imperfections don't cause a collapse.
- Structures that are far too slender (roughly height / base width > 10, or > 14 for building prefabs) topple.
- There is no stress or load-capacity maths. Pieces that fail become animated debris and cascade.
- Girder bridges are made of separate piers and deck spans that take part in the physics. Remove a pier and the spans next to it fall into the river.

## Rendering & performance

- PBR materials (steel, concrete, wood, brick, glass, asphalt, rebar), generated procedurally at startup with albedo, roughness and normal maps. There are no external assets.
- UVs are box-projected in the shader from each instance's local frame, so one unit mesh can be scaled to any size without stretching textures.
- The physical sky is baked once into a cubemap and a PMREM. That provides image-based lighting and the reflections on glass, steel and water. The bake only re-runs when you change the time of day.
- A single sun shadow map follows the camera in coarse, texel-aligned steps. It only re-renders when the view footprint, the scene or the sun changes.
- GTAO ambient occlusion runs at half resolution on Medium and full resolution on High, and is off on Low.
- Chunked instancing: each (384 m chunk × geometry × material × LOD) combination is one InstancedMesh, which keeps draw calls low and gives per-chunk frustum culling.
- LOD: fine detail (mullions, rebar, lamp heads, lane dashes) disappears beyond about 420 m, and medium detail beyond about 1.1 km. The distances scale with the quality tier.
- Building facades are made of piers, spandrels and recessed glazing rather than per-window geometry. A 364-tower test city came to about 55k instances and 1.3–1.6M triangles.
- Auto quality mode watches frame times. It lowers the render resolution first, then the quality tier, to hold 60 fps.

## Code map

| File | Purpose |
|---|---|
| `src/main.js` | Boot, camera/controls, frame loop |
| `src/env.js` | Renderer, sky/IBL, sun & shadows, GTAO, adaptive quality |
| `src/geo.js` | Projection and five-borough coastlines (shared with the build tool) |
| `src/terrain.js` | Land and water meshes, real bridge list, fly-to locations |
| `src/streets.js` | Street network loading, LOD streaming, baked map texture, walk heights |
| `src/labels.js` | Map labels (DOM) |
| `tools/build-streets.mjs` | OSM to street data builder |
| `src/textures.js` / `materials.js` | Procedural PBR textures, materials, box-UV shader patch |
| `src/geometry.js` | Shared unit meshes (box, I-beams, cylinders, wedge) |
| `src/pieces.js` | Piece types and their decomposition into instanced primitives |
| `src/instances.js` | Chunked instanced renderer + LOD |
| `src/physics.js` | Support detection, stability analysis, debris |
| `src/world.js` | World state, bridges, undo/redo, save/load |
| `src/roads.js` | Road ribbons, curbs, sidewalks, markings |
| `src/walk.js` | First-person walk: colliders, gravity, step-up, arrow-key look, transitions |
| `src/zoom.js` | Continuous street-to-map zoom rig |
| `src/editor.js` | Tools, ghost preview, snapping, selection, road/bridge drafting |
| `src/ui.js` | Toolbar, palette, properties, settings |
