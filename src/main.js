import * as THREE from 'three';
import { MapControls } from 'three/addons/controls/MapControls.js';
import { Environment, FrameGovernor } from './env.js';
import { generateTextures } from './textures.js';
import { createMaterials } from './materials.js';
import { createGeometries } from './geometry.js';
import { Terrain, ll, REAL_BRIDGES } from './terrain.js';
import { World } from './world.js';
import { Editor, isTyping } from './editor.js';
import { UI } from './ui.js';
import { Walk } from './walk.js';
import { ZoomRig } from './zoom.js';
import { StreetLayer } from './streets.js';
import { LabelLayer } from './labels.js';
import { mapUniforms } from './materials.js';

const $ = (s) => document.querySelector(s);
const step = (pct, text) => new Promise((res) => {
  $('#ld-fill').style.width = pct + '%';
  $('#ld-text').textContent = text;
  requestAnimationFrame(() => setTimeout(res, 0));
});

async function boot() {
  const canvas = $('#c');
  const env = new Environment(canvas);
  await step(15, 'Generating PBR materials…');
  const tex = generateTextures(env.renderer);
  const mats = createMaterials(tex);
  const geoms = createGeometries();
  await step(45, 'Shaping the island…');
  const terrain = new Terrain(env.scene, mats);
  await step(30, 'Loading the real street network…');
  const streets = new StreetLayer(env, mats);
  try {
    await streets.load((t) => { $('#ld-text').textContent = t; });
  } catch (e) {
    console.warn('street network unavailable', e);
  }
  const world = new World(env.scene, geoms, mats, terrain);

  // camera + controls
  const camera = env.camera;
  const controls = new MapControls(camera, canvas);
  controls.mouseButtons = { LEFT: null, MIDDLE: THREE.MOUSE.PAN, RIGHT: THREE.MOUSE.ROTATE };
  controls.enableDamping = true;
  controls.dampingFactor = 0.22; // short glide: the camera settles quickly after an orbit
  controls.zoomToCursor = true;
  controls.screenSpacePanning = false;
  controls.minDistance = 4;
  controls.maxDistance = 16000;
  controls.maxPolarAngle = THREE.MathUtils.degToRad(84);
  controls.zoomSpeed = 1.4;
  controls.keys = {};
  const [tx, tz] = ll(40.758, -73.982);
  controls.target.set(tx, 0, tz);
  camera.position.set(tx - 260, 320, tz + 480);
  controls.update();

  let fly = null;
  const flyTo = (loc) => {
    if (walk.busy) { ui.toast('Leave walk mode (F) to fly'); return; }
    if (loc === 'map') { zoom.zoomToMap(); return; }
    const [x, z] = ll(loc.lat, loc.lon);
    const off = camera.position.clone().sub(controls.target);
    const dist = THREE.MathUtils.clamp(off.length(), 300, 900);
    off.setLength(dist);
    fly = { t: 0, fromT: controls.target.clone(), toT: new THREE.Vector3(x, 0, z), fromP: camera.position.clone(), toP: new THREE.Vector3(x, 0, z).add(off) };
  };

  const governor = new FrameGovernor(env, (q) => ui.setQualityLabel(q));
  const ctx = { env, world, terrain, controls, mats, geoms, canvas };
  const editor = new Editor(ctx);
  const ui = new UI({ editor, world, env, tex, flyTo, governor });
  editor.ui = ui;
  const zoom = new ZoomRig({ camera, controls, canvas, editor, floorAt: null });
  const walk = new Walk({ env, world, terrain, controls, canvas, editor, ui, zoom });
  zoom.walk = walk;
  walk.streets = streets;
  const labels = new LabelLayer(camera, $('#labels'));
  if (streets.ready) labels.addStreets(streets.streetLabelAnchors());
  zoom.floorAt = (x, z) => walk.floorAt(x, z);
  zoom.groundAt = (x, z) => walk.baseHeight(x, z);
  editor.walk = walk;
  editor.zoom = zoom;
  ui.walk = walk;
  ui.refresh();

  world.onCollapse = (n, reasons) => {
    const why = reasons.slender ? 'too tall and thin' : reasons.overhang ? 'unsupported overhang' : 'lost its support';
    ui.toast(`${n} piece${n > 1 ? 's' : ''} collapsed — ${why}`, 'warn');
  };

  // Real bridges are part of the base map
  await step(60, 'Raising the bridges…');
  const baseSpecs = [];
  for (const b of REAL_BRIDGES) {
    const [cx, cz] = ll(b.lat, b.lon);
    const br = THREE.MathUtils.degToRad(b.bearing);
    const ux = Math.sin(br), uz = -Math.cos(br); // compass bearing -> world direction
    let A = [cx - ux * b.L / 2, cz - uz * b.L / 2], B = [cx + ux * b.L / 2, cz + uz * b.L / 2];
    // push both ends onto solid land so the walkway always connects
    const reach = (P, s) => {
      const Q = [P[0], P[1]];
      for (let i = 0; i < 80 && !terrain.isLand(Q[0], Q[1]); i++) { Q[0] += s * ux * 15; Q[1] += s * uz * 15; }
      if (!terrain.isLand(Q[0], Q[1])) return P; // far shore is open water now (e.g. GWB's NJ side): dead-end at the real span
      return [Q[0] + s * ux * 15, Q[1] + s * uz * 15];
    };
    A = reach(A, -1); B = reach(B, 1);
    const spec = world.buildBridgeSpec(A, B, { style: b.style, lanes: b.lanes, elevation: b.deck, spacing: b.spacing || 60, mat: b.mat, mainFrac: b.mainFrac, grade: 0.08, base: true });
    for (const p of spec.pieces) baseSpecs.push({ ...p, baseName: b.name });
    b.ends = [A, B];
  }
  world.setBase(baseSpecs);
  labels.addBridges(REAL_BRIDGES);

  await step(70, 'Restoring your city…');
  if (world.restore()) ui.toast(`Welcome back — ${world.pieces.size} pieces, ${world.roads.size} roads restored`);

  // Pre-compile every material variant so the first placement never hitches
  await step(85, 'Compiling shaders…');
  const warm = new THREE.Group();
  for (const [name, m] of Object.entries(mats)) {
    for (const g of ['box', 'ibeamY', 'cyl']) {
      const im = new THREE.InstancedMesh(geoms[g], m, 1);
      im.castShadow = true; im.receiveShadow = true;
      im.position.set(tx, -500, tz);
      warm.add(im);
    }
    const plain = new THREE.Mesh(geoms.box, m);
    plain.position.set(tx, -500, tz);
    warm.add(plain);
    void name;
  }
  env.scene.add(warm);
  try { await env.renderer.compileAsync(env.scene, camera); } catch { /* older drivers: compile lazily */ }
  env.render();
  env.scene.remove(warm);
  warm.traverse((o) => o.isInstancedMesh && o.dispose());

  window.addEventListener('resize', () => env.resize());
  env.resize();

  // ---------------------------------------------------------------- loop
  const clock = new THREE.Clock();
  const needle = $('#needle');
  const fwd = new THREE.Vector3(), right = new THREE.Vector3(), mv = new THREE.Vector3();
  let statT = 0;
  let lastCam = '';
  let labelT = 0;
  const flyTurn = { v: 0, t: 0, r: 0 };
  const flySph = new THREE.Spherical();
  const PERSPECTIVE_SHIFT = THREE.MathUtils.degToRad(24);
  await step(100, 'Ready');
  $('#loading').classList.add('done');

  env.renderer.setAnimationLoop(() => {
    const dt = Math.min(clock.getDelta(), 0.1);
    // keyboard camera
    const K = editor.keys;
    const dist = camera.position.distanceTo(controls.target);
    if (walk.busy) {
      walk.update(dt);
    } else {
      if (K.size) {
        camera.getWorldDirection(fwd); fwd.y = 0; fwd.normalize();
        right.crossVectors(fwd, camera.up).normalize();
        mv.set(0, 0, 0);
        if (K.has('KeyW')) mv.add(fwd);
        if (K.has('KeyS')) mv.sub(fwd);
        if (K.has('KeyD')) mv.add(right);
        if (K.has('KeyA')) mv.sub(right);
        if (mv.lengthSq()) {
          mv.normalize().multiplyScalar(Math.max(4, dist) * 0.9 * dt * (K.has('ShiftLeft') ? 3 : 1));
          camera.position.add(mv); controls.target.add(mv);
        }
        if (K.has('Equal') || K.has('NumpadAdd')) zoom.zoomBy(-dt * 6);
        if (K.has('Minus') || K.has('NumpadSubtract')) zoom.zoomBy(dt * 6);
      }
      // Arrow keys (and Q/E) turn; ↑/↓ tilt the view in place; Space / C fly
      // up / down. All eased: ~0.1 s to full speed, short glide out.
      {
        const typing = isTyping();
        const turnIn = typing ? 0 : (K.has('ArrowLeft') || K.has('KeyQ') ? 1 : 0) - (K.has('ArrowRight') || K.has('KeyE') ? 1 : 0);
        const tiltIn = typing ? 0 : (K.has('ArrowUp') ? 1 : 0) - (K.has('ArrowDown') ? 1 : 0);
        const riseIn = typing ? 0 : (K.has('Space') && !editor._camDrag ? 1 : 0) - (K.has('KeyC') ? 1 : 0);
        const fast = K.has('ShiftLeft') || K.has('ShiftRight') ? 1.8 : 1;
        const ease = 1 - Math.exp(-dt * 10);
        const tg = controls.target;
        const groundY = walk.baseHeight(camera.position.x, camera.position.z);
        const hAbove = camera.position.y - (isFinite(groundY) ? groundY : -3);
        flyTurn.v += (turnIn * 1.3 * fast - flyTurn.v) * ease;
        flyTurn.t += (tiltIn * 0.8 * fast - flyTurn.t) * ease;
        flyTurn.r += (riseIn * Math.max(4, hAbove * 0.9) * (fast > 1 ? 3 : 1) - flyTurn.r) * ease;
        if (Math.abs(flyTurn.v) > 1e-4) {
          // turn: orbit around the point being looked at
          const off = camera.position.clone().sub(tg);
          off.applyAxisAngle(camera.up, flyTurn.v * dt);
          camera.position.copy(tg).add(off);
        }
        if (Math.abs(flyTurn.t) > 1e-4) {
          // tilt in place: the camera stays put, the look point slides along the
          // ground (never swings the camera into the street)
          flySph.setFromVector3(camera.position.clone().sub(tg));
          const h = Math.max(0.3, camera.position.y - tg.y);
          let phi = THREE.MathUtils.clamp(flySph.phi + flyTurn.t * dt, 0.02, THREE.MathUtils.degToRad(87));
          let d = Math.min(h / Math.cos(phi), 50000);
          const [lo, hi] = zoom.phiRange(d);
          phi = THREE.MathUtils.clamp(phi, lo, hi);
          d = Math.min(h / Math.cos(phi), 50000);
          flySph.set(d, phi, flySph.theta);
          const off = new THREE.Vector3().setFromSpherical(flySph);
          tg.set(camera.position.x - off.x, tg.y, camera.position.z - off.z);
          zoom.sync();
        }
        if (Math.abs(flyTurn.r) > 1e-3) {
          // fly up / down: camera rises straight up, view angle unchanged
          const minY = (isFinite(groundY) ? groundY : -3) + 1.2;
          const newY = THREE.MathUtils.clamp(camera.position.y + flyTurn.r * dt, minY, 50000);
          flySph.setFromVector3(camera.position.clone().sub(tg));
          const phi = Math.min(flySph.phi, THREE.MathUtils.degToRad(87));
          const ht = Math.max(0.3, newY - tg.y);
          flySph.set(Math.min(ht / Math.cos(phi), 50000), phi, flySph.theta);
          const off = new THREE.Vector3().setFromSpherical(flySph);
          camera.position.y = newY;
          tg.set(camera.position.x - off.x, tg.y, camera.position.z - off.z);
          camera.position.y = tg.y + off.y;
          zoom.sync();
        }
      }
      if (fly) {
        fly.t = Math.min(1, fly.t + dt / 1.4);
        const e = fly.t < 0.5 ? 4 * fly.t ** 3 : 1 - (-2 * fly.t + 2) ** 3 / 2;
        controls.target.lerpVectors(fly.fromT, fly.toT, e);
        camera.position.lerpVectors(fly.fromP, fly.toP, e);
        if (fly.t >= 1) fly = null;
      }
      controls.update();
      zoom.update(dt);
      // Perspective correction near the ground (like walk mode): part of the
      // downward look becomes an image shift, so walls stay vertical. Fades out
      // with altitude so aerial and map views are unchanged.
      {
        camera.getWorldDirection(fwd);
        const pitch = Math.asin(THREE.MathUtils.clamp(fwd.y, -1, 1));
        const amt = 1 - THREE.MathUtils.smoothstep(camera.position.y, 300, 1500);
        const shift = THREE.MathUtils.clamp(pitch, -PERSPECTIVE_SHIFT, PERSPECTIVE_SHIFT) * amt;
        if (Math.abs(shift) > 1e-4) {
          camera.rotateX(-shift);
          const H = window.innerHeight;
          camera.setViewOffset(window.innerWidth, H, 0, (-Math.tan(shift) / Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2)) * (H / 2), window.innerWidth, H);
        } else if (camera.view?.enabled) camera.clearViewOffset();
      }
    }

    // adaptive clip planes for depth precision over a 20 km world
    const d2 = walk.busy ? 60 : camera.position.distanceTo(controls.target);
    // near plane scales with altitude: at full map zoom (58 km) the land/water
    // gap is only 3 m, so depth precision must come from a far-out near plane
    const near = walk.active && !walk.tween ? 0.08 : THREE.MathUtils.clamp(Math.min(d2, camera.position.y + 5) * 0.01, 0.08, 2000);
    if (Math.abs(near - camera.near) / camera.near > 0.1) { camera.near = near; camera.updateProjectionMatrix(); }

    const camKey = camera.position.toArray().map((v) => v.toFixed(2)).join() + camera.quaternion.toArray().map((v) => v.toFixed(4)).join();
    // map style blends in with altitude; labels follow the camera
    const mapT = walk.busy ? 0 : THREE.MathUtils.smoothstep(camera.position.y, 3800, 12500);
    mapUniforms.uMapT.value = mapT;
    streets.update(camera);
    if (camKey !== lastCam || labelT > 0.25) { labels.update(mapT, walk.busy); labelT = 0; }
    labelT += dt;
    if (camKey !== lastCam) { lastCam = camKey; editor.refreshGhost(); }

    // atmospheric haze scales with view distance so aerial views stay clear
    env.scene.fog.density = Math.min(7e-5, 0.6 / (d2 * 3 + 5000));
    terrain.update(dt, camera.position.y);
    world.debris.update(dt);
    if (world.debris.active) env.shadowDirty = true;
    world.store.lodScale = env.quality === 'low' ? 0.6 : env.quality === 'high' ? 1.3 : 1;
    world.store.updateLOD(camera.position);
    // lookAt / the perspective tweak change the camera after three.js last
    // updated its matrices: refresh them so preview raycasts, labels and
    // clicks all use exactly the camera that will be rendered
    camera.updateMatrixWorld();
    editor.frame();
    env.aoSuppressed = d2 > 2600; // AO is meaningless from far above; skip its cost
    env.updateShadow(walk.busy ? camera.position : controls.target, d2);
    env.render();
    governor.tick(dt);

    // compass
    camera.getWorldDirection(fwd);
    const az = Math.atan2(-fwd.x, -fwd.z);
    needle.setAttribute('transform', `rotate(${(-az * 180) / Math.PI + 180} 20 20)`);

    statT += dt;
    if (statT > 0.5) { statT = 0; ui.stats(governor.fps, env.renderer.info, world.store, world); }
  });

  window.__sandbox = { env, world, editor, terrain, controls, ui, walk, zoom, streets, labels, bridges: REAL_BRIDGES };
}

boot().catch((e) => {
  console.error(e);
  $('#ld-text').textContent = 'Failed to start: ' + e.message;
});
