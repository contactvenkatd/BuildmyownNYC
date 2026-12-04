// First-person walk mode: eye-height camera, gravity, collision against
// placed pieces (including bridge decks, ramps and parapets), small step-up
// allowance, arrow-key look (cursor always free), and smooth tweened transitions to/from the fly camera.
import * as THREE from 'three';
import { WATER_Y } from './terrain.js';
import { roadWidth, distToRoad } from './roads.js';
import { isTyping } from './editor.js';

const EYE = 1.65, RADIUS = 0.32, HEIGHT = 1.8, STEP = 0.45, SNAP_DOWN = 0.5;
const WALK = 3.6, RUN = 8.5, GRAVITY = 16, JUMP = 5.2;
const WALK_FOV = 70;
const PITCH_MAX = THREE.MathUtils.degToRad(89); // look straight up / straight down
// Perspective correction: glances up/down to this angle shift the image
// instead of rotating the camera, so vertical edges stay vertical (two-point
// perspective, like architectural cameras). Beyond it the camera really tilts.
const SHIFT_MAX = THREE.MathUtils.degToRad(24);

const easeInOut = (t) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);

// ---------------------------------------------------------------- colliders
// Local-space boxes (piece frame, y from piece base). `ramp` boxes have a top
// that rises linearly from y0 at x0 to y1 at x1.
export function collidersFor(p) {
  const { w, h, d } = p;
  switch (p.type) {
    case 'deck': {
      const par = [
        { x0: -w / 2, x1: w / 2, y0: h, y1: h + 0.9, z0: d / 2 - 0.4, z1: d / 2 },
        { x0: -w / 2, x1: w / 2, y0: h, y1: h + 0.9, z0: -d / 2, z1: -d / 2 + 0.4 },
      ];
      return [{ x0: -w / 2, x1: w / 2, y0: 0, y1: h, z0: -d / 2, z1: d / 2 }, ...par];
    }
    case 'abutment':
      return [
        { x0: -w / 2, x1: w / 2, y0: 0, y1: h, z0: -d / 2 + 0.4, z1: d / 2 - 0.4, ramp: true },
        { x0: -w / 2, x1: w / 2, y0: 0, y1: h + 0.9, z0: d / 2 - 0.4, z1: d / 2, ramp: true },
        { x0: -w / 2, x1: w / 2, y0: 0, y1: h + 0.9, z0: -d / 2, z1: -d / 2 + 0.4, ramp: true },
      ];
    case 'suspension': {
      const L = p.w, dw = p.deckW, top = p.deckTop - p.y, depth = 2.6;
      const M = L * (p.mainFrac ?? 0.6), legZ = dw / 2 + 1.8;
      const towerTop = top + Math.max(30, M * 0.11);
      const out = [
        { x0: -L / 2, x1: L / 2, y0: top - depth, y1: top, z0: -dw / 2, z1: dw / 2 },
        { x0: -L / 2, x1: L / 2, y0: top, y1: top + 0.9, z0: dw / 2 - 0.4, z1: dw / 2 },
        { x0: -L / 2, x1: L / 2, y0: top, y1: top + 0.9, z0: -dw / 2, z1: -dw / 2 + 0.4 },
      ];
      // end barrier where a deck ends over open water (e.g. the GWB's former NJ side)
      if (!p.landA) out.push({ x0: -L / 2, x1: -L / 2 + 0.6, y0: top, y1: top + 1.3, z0: -dw / 2, z1: dw / 2 });
      if (!p.landB) out.push({ x0: L / 2 - 0.6, x1: L / 2, y0: top, y1: top + 1.3, z0: -dw / 2, z1: dw / 2 });
      for (const tx of [-M / 2, M / 2]) for (const z of [-legZ, legZ]) {
        out.push({ x0: tx - 2, x1: tx + 2, y0: 0, y1: towerTop, z0: z - 2, z1: z + 2 });
      }
      return out;
    }
    default:
      return [{ x0: -w / 2, x1: w / 2, y0: 0, y1: h, z0: -d / 2, z1: d / 2 }];
  }
}

function topAt(c, lx) {
  if (!c.ramp) return c.y1;
  const t = THREE.MathUtils.clamp((lx - c.x0) / (c.x1 - c.x0), 0, 1);
  // ramp boxes: top rises from (y1 - full rise) .. y1; parapet ramps keep their 0.9 m height above the ramp
  const rise = c.rise ?? c.y1;
  return c.y1 - rise * (1 - t);
}

export class Walk {
  constructor(ctx) {
    Object.assign(this, ctx); // env, world, terrain, controls, canvas, editor, ui, zoom
    this.active = false;
    this.tween = null;
    this.feet = new THREE.Vector3();
    this.vel = new THREE.Vector3();
    this.yaw = 0;
    this.pitch = 0;
    this.onGround = false;
    this.eyeY = 0;
    this.bob = 0;
    this.lastSafe = new THREE.Vector3();
    this.safeT = 0;
    this.dragLook = false;
    this.turnV = 0; // smoothed keyboard turn rates (rad/s)
    this.tiltV = 0;
    this._colCache = new WeakMap();
    this._bind();
  }

  get busy() { return this.active || !!this.tween; }

  // The cursor is never captured. Looking around is done with the arrow keys;
  // holding the right mouse button and dragging is an optional extra.
  _bind() {
    document.addEventListener('mousemove', (e) => {
      if (!this.dragLook) return;
      // button released somewhere we didn't hear about (e.g. outside the window)
      if (!(e.buttons & this.dragMask)) { this.dragLook = false; return; }
      if (this.active && !this.tween) this.look(e.movementX, e.movementY);
    });
    this.canvas.addEventListener('pointerdown', (e) => {
      if (!this.active) return;
      // right-drag, or Control/Option + drag on a Mac trackpad
      if (e.button === 2) { this.dragLook = true; this.dragMask = 2; }
      else if (e.button === 0 && (e.ctrlKey || e.altKey) && !e.metaKey) { this.dragLook = true; this.dragMask = 1; }
    });
    window.addEventListener('pointerup', (e) => { if (e.button === 2 || e.button === 0) this.dragLook = false; });
  }

  // Orientation for the current yaw/pitch, with perspective correction.
  _applyLook(cam) {
    const shift = THREE.MathUtils.clamp(this.pitch, -SHIFT_MAX, SHIFT_MAX);
    cam.quaternion.setFromEuler(new THREE.Euler(this.pitch - shift, this.yaw, 0, 'YXZ'));
    const W = window.innerWidth, H = window.innerHeight;
    const off = (-Math.tan(shift) / Math.tan(THREE.MathUtils.degToRad(cam.fov) / 2)) * (H / 2);
    if (Math.abs(off) < 0.01) { if (cam.view?.enabled) cam.clearViewOffset(); return; }
    cam.setViewOffset(W, H, 0, off, W, H);
  }

  look(dx, dy) {
    this.yaw -= dx * 0.0022;
    this.pitch = THREE.MathUtils.clamp(this.pitch - dy * 0.0022, -PITCH_MAX, PITCH_MAX);
  }

  // ------------------------------------------------------------ world queries
  _localColliders(p) {
    let c = this._colCache.get(p);
    if (!c) {
      c = collidersFor(p);
      for (const b of c) if (b.ramp) b.rise = p.h; // ramp rises by the piece height
      this._colCache.set(p, c);
    }
    return c;
  }

  _near(x, z, r) {
    return this.world.index.queryBox(x - r, z - r, x + r, z + r);
  }

  _toLocal(p, x, z) {
    const c = Math.cos(p.yaw), s = Math.sin(p.yaw);
    const dx = x - p.x, dz = z - p.z;
    return [dx * c - dz * s, dx * s + dz * c];
  }
  _toWorld(p, lx, lz) {
    const c = Math.cos(p.yaw), s = Math.sin(p.yaw);
    return [p.x + lx * c + lz * s, p.z - lx * s + lz * c];
  }

  // ground/road height (no pieces); -Infinity over water
  baseHeight(x, z) {
    if (!this.terrain.isLand(x, z)) return -Infinity;
    let y = 0;
    if (this.streets) y = Math.max(y, this.streets.heightAt(x, z)); // pre-placed street network
    for (const r of this.world.roads.values()) {
      if (!r._samples || r._samples.length < 2) continue;
      if (!r._bbox) {
        let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
        for (const s of r._samples) { x0 = Math.min(x0, s.x); x1 = Math.max(x1, s.x); z0 = Math.min(z0, s.z); z1 = Math.max(z1, s.z); }
        r._bbox = [x0 - 12, z0 - 12, x1 + 12, z1 + 12];
      }
      const b = r._bbox;
      if (x < b[0] || x > b[2] || z < b[1] || z > b[3]) continue;
      const hw = roadWidth(r) / 2;
      const d = distToRoad(r._samples, x, z);
      const ry = 0.04 + (r.id % 7) * 0.004;
      if (d < hw) y = Math.max(y, ry + 0.012);
      else if (r.sidewalk && d < hw + 2.8) y = Math.max(y, ry + 0.16);
    }
    return y;
  }

  // Highest walkable surface at (x,z) whose height is <= maxY
  floorAt(x, z, maxY = Infinity) {
    let best = this.baseHeight(x, z);
    if (best > maxY) best = -Infinity;
    for (const p of this._near(x, z, 1)) {
      const [lx, lz] = this._toLocal(p, x, z);
      for (const c of this._localColliders(p)) {
        if (lx < c.x0 || lx > c.x1 || lz < c.z0 || lz > c.z1) continue;
        const top = p.y + topAt(c, lx);
        if (top <= maxY && top > best) best = top;
      }
    }
    return best;
  }

  // push the player's circle out of any collider that is too tall to step onto
  _resolve(pos, feet) {
    for (let it = 0; it < 3; it++) {
      let moved = false;
      for (const p of this._near(pos.x, pos.z, RADIUS + 1)) {
        const cols = this._localColliders(p);
        let [lx, lz] = this._toLocal(p, pos.x, pos.z);
        let changed = false;
        for (const c of cols) {
          const bottom = p.y + c.y0;
          if (bottom >= feet + HEIGHT) continue;
          const qx = THREE.MathUtils.clamp(lx, c.x0, c.x1);
          const top = p.y + topAt(c, qx);
          if (top <= feet + STEP) continue;
          const qz = THREE.MathUtils.clamp(lz, c.z0, c.z1);
          let dx = lx - qx, dz = lz - qz;
          const dist = Math.hypot(dx, dz);
          if (dist >= RADIUS) continue;
          if (dist > 1e-6) {
            const push = RADIUS - dist;
            lx += (dx / dist) * push; lz += (dz / dist) * push;
          } else {
            // centre inside: exit along the shallowest side
            const opts = [[c.x0 - RADIUS - lx, 0], [c.x1 + RADIUS - lx, 0], [0, c.z0 - RADIUS - lz], [0, c.z1 + RADIUS - lz]];
            opts.sort((a, b) => Math.abs(a[0] + a[1]) - Math.abs(b[0] + b[1]));
            lx += opts[0][0]; lz += opts[0][1];
          }
          changed = true;
        }
        if (changed) {
          const [wx, wz] = this._toWorld(p, lx, lz);
          pos.x = wx; pos.z = wz;
          moved = true;
        }
      }
      if (!moved) break;
    }
  }

  // ------------------------------------------------------------ enter / exit
  // Find the nearest place a person can stand: the surface directly below
  // (x,z) at or under maxY, else the closest walkable surface within 150 m.
  findStandable(x, z, maxY) {
    const y = this.floorAt(x, z, maxY);
    if (isFinite(y)) return [x, y, z];
    for (let r = 4; r <= 150; r += 4) {
      const n = Math.max(8, Math.round((2 * Math.PI * r) / 6));
      let best = null;
      for (let i = 0; i < n; i++) {
        const a = (i / n) * Math.PI * 2;
        const px = x + Math.cos(a) * r, pz = z + Math.sin(a) * r;
        const fy = this.floorAt(px, pz, maxY + 80);
        if (isFinite(fy) && (!best || Math.abs(fy - maxY) < Math.abs(best[1] - maxY))) best = [px, fy, pz];
      }
      if (best) return best;
    }
    return null;
  }

  // opts.at: spawn below this point (zoom handoff); otherwise use the screen centre
  enter(opts = {}) {
    if (this.busy) return false;
    const cam = this.env.camera;
    // drop the overhead camera's lens shift (same view centre) before the glide
    if (cam.view?.enabled) { cam.clearViewOffset(); cam.lookAt(this.controls.target); }
    let x, z, y = null, maxY;
    if (opts.at) {
      x = opts.at.x; z = opts.at.z; maxY = opts.at.y + 0.5;
    } else {
      const saved = this.editor.ndc.clone();
      this.editor.ndc.set(0, 0);
      const hit = this.editor.pick();
      this.editor.ndc.copy(saved);
      if (hit.piece && hit.piece.normal.y > 0.7) {
        x = hit.piece.point.x; z = hit.piece.point.z; maxY = hit.piece.point.y + 0.1;
      } else if (hit.piece) {
        x = hit.piece.point.x + hit.piece.normal.x * (RADIUS + 0.4);
        z = hit.piece.point.z + hit.piece.normal.z * (RADIUS + 0.4);
        maxY = hit.piece.p.y + 0.5;
      } else if (hit.ground && hit.ground.t < 60000) {
        x = hit.ground.x; z = hit.ground.z; maxY = 0.5;
      } else {
        x = this.controls.target.x; z = this.controls.target.z; maxY = this.controls.target.y + 0.5;
      }
    }
    const spot = this.findStandable(x, z, maxY);
    if (!spot) {
      this.ui.toast("Nowhere to stand here — zoom in over land, a roof or a bridge", 'bad');
      return false;
    }
    [x, y, z] = spot;
    const pos = new THREE.Vector3(x, 0, z);
    this._resolve(pos, y);
    let fy = this.floorAt(pos.x, pos.z, y + STEP);
    if (!isFinite(fy)) { pos.set(x, 0, z); fy = y; } // never leave the player over open air
    this.feet.set(pos.x, fy, pos.z);
    this.lastSafe.copy(this.feet);
    this.vel.set(0, 0, 0);
    this.onGround = true;
    const dir = new THREE.Vector3();
    cam.getWorldDirection(dir);
    this.yaw = Math.atan2(-dir.x, -dir.z);
    this.pitch = -0.04;
    this.eyeY = this.feet.y + EYE;

    this.controls.enabled = false;
    this.active = true;
    const toPos = new THREE.Vector3(this.feet.x, this.eyeY, this.feet.z);
    const toQ = new THREE.Quaternion().setFromEuler(new THREE.Euler(this.pitch, this.yaw, 0, 'YXZ'));
    const dist = cam.position.distanceTo(toPos);
    this._startTween(toPos, toQ, WALK_FOV, THREE.MathUtils.clamp(0.35 + Math.log10(dist + 1) * 0.4, 0.45, 1.9), null);
    this.turnV = this.tiltV = 0;
    this.ui.setWalk(true);
    return true;
  }

  exit() {
    if (!this.active) return;
    if (this.tween) { this.tween = null; } // leaving mid-entry: drop the entry glide
    // swap the lens shift for an equivalent real rotation (same view centre)
    this.env.camera.quaternion.setFromEuler(new THREE.Euler(this.pitch, this.yaw, 0, 'YXZ'));
    this.env.camera.clearViewOffset();
    this.active = false;
    this.dragLook = false;
    const fwd = new THREE.Vector3(-Math.sin(this.yaw), 0, -Math.cos(this.yaw));
    const target = this.feet.clone().addScaledVector(fwd, 18);
    const gy = this.floorAt(target.x, target.z, this.feet.y + 2);
    target.y = isFinite(gy) ? gy : this.feet.y;
    const d = 70;
    const phi = this.zoom.curve(d);
    const off = new THREE.Vector3().setFromSphericalCoords(d, phi, Math.atan2(-fwd.x, -fwd.z));
    const toPos = target.clone().add(off);
    const m = new THREE.Matrix4().lookAt(toPos, target, new THREE.Vector3(0, 1, 0));
    const toQ = new THREE.Quaternion().setFromRotationMatrix(m);
    this._startTween(toPos, toQ, 50, 1.1, () => {
      this.controls.target.copy(target);
      this.controls.enabled = true;
      this.controls.update();
      this.zoom.sync();
    });
    this.ui.setWalk(false);
  }

  toggle() { if (this.active) this.exit(); else this.enter(); }

  _startTween(toPos, toQ, toFov, dur, done) {
    const cam = this.env.camera;
    // arc slightly so long descents feel like a swoop rather than a straight cut
    const from = cam.position.clone();
    const lift = Math.min(60, from.distanceTo(toPos) * 0.08);
    this.tween = { t: 0, dur, fromP: from, toP: toPos, fromQ: cam.quaternion.clone(), toQ, fromF: cam.fov, toF: toFov, lift, done };
  }

  _updateTween(dt) {
    const T = this.tween;
    const cam = this.env.camera;
    T.t = Math.min(1, T.t + dt / T.dur);
    const e = easeInOut(T.t);
    if (this.active) {
      // keep the destination live (player may already be turning)
      T.toP.set(this.feet.x, this.eyeY, this.feet.z);
      T.toQ.setFromEuler(new THREE.Euler(this.pitch, this.yaw, 0, 'YXZ'));
    }
    cam.position.lerpVectors(T.fromP, T.toP, e);
    cam.position.y += Math.sin(Math.PI * e) * T.lift;
    cam.quaternion.slerpQuaternions(T.fromQ, T.toQ, easeInOut(Math.min(1, T.t * 1.15)));
    cam.fov = THREE.MathUtils.lerp(T.fromF, T.toF, e);
    cam.updateProjectionMatrix();
    if (T.t >= 1) {
      this.tween = null;
      T.done?.();
    }
  }

  // ------------------------------------------------------------ per frame
  update(dt) {
    dt = Math.min(dt, 0.05);
    if (this.active) this._simulate(dt);
    if (this.tween) { this._updateTween(dt); return; }
    if (!this.active) return;
    const cam = this.env.camera;
    const bobY = this.onGround ? Math.sin(this.bob) * 0.025 * Math.min(1, Math.hypot(this.vel.x, this.vel.z) / WALK) : 0;
    cam.position.set(this.feet.x, this.eyeY + bobY, this.feet.z);
    this._applyLook(cam);
  }

  _simulate(dt) {
    const K = this.editor.keys;
    const typing = isTyping();
    let ix = 0, iz = 0;
    if (!typing) {
      if (K.has('KeyW')) iz += 1;
      if (K.has('KeyS')) iz -= 1;
      if (K.has('KeyD')) ix += 1;
      if (K.has('KeyA')) ix -= 1;
    }
    // arrow keys (and Q/E) look around, with eased acceleration so turning is
    // smooth rather than twitchy: ~0.1 s to reach full speed, short glide to stop
    const turnIn = typing ? 0 : (K.has('ArrowLeft') || K.has('KeyQ') ? 1 : 0) - (K.has('ArrowRight') || K.has('KeyE') ? 1 : 0);
    const tiltIn = typing ? 0 : (K.has('ArrowUp') ? 1 : 0) - (K.has('ArrowDown') ? 1 : 0);
    const ease = 1 - Math.exp(-dt * 11);
    this.turnV += (turnIn * 1.9 - this.turnV) * ease;
    this.tiltV += (tiltIn * 1.2 - this.tiltV) * ease;
    this.yaw += this.turnV * dt;
    this.pitch = THREE.MathUtils.clamp(this.pitch + this.tiltV * dt, -PITCH_MAX, PITCH_MAX);
    const speed = (K.has('ShiftLeft') || K.has('ShiftRight') ? RUN : WALK) * (this.speedMul || 1);
    const fx = -Math.sin(this.yaw), fz = -Math.cos(this.yaw);
    const rx = Math.cos(this.yaw), rz = -Math.sin(this.yaw);
    let wx = fx * iz + rx * ix, wz = fz * iz + rz * ix;
    const l = Math.hypot(wx, wz);
    if (l > 0) { wx = (wx / l) * speed; wz = (wz / l) * speed; }
    const accel = this.onGround ? 14 : 2.5;
    const k = 1 - Math.exp(-accel * dt);
    this.vel.x += (wx - this.vel.x) * k;
    this.vel.z += (wz - this.vel.z) * k;
    if (this.onGround && K.has('Space') && !typing) { this.vel.y = JUMP; this.onGround = false; }


    // horizontal move in small substeps (no tunnelling through thin walls)
    const dist = Math.hypot(this.vel.x, this.vel.z) * dt;
    const steps = Math.max(1, Math.ceil(dist / 0.12));
    const pos = this.feet;
    for (let i = 0; i < steps; i++) {
      pos.x += (this.vel.x * dt) / steps;
      pos.z += (this.vel.z * dt) / steps;
      this._resolve(pos, pos.y);
    }
    if (this.onGround) this.bob += dist * 2.2;

    // vertical
    const ground = this.floorAt(pos.x, pos.z, pos.y + STEP);
    if (this.onGround && this.vel.y <= 0 && ground >= pos.y - SNAP_DOWN) {
      pos.y = ground; // step up curbs / follow ramps
      this.vel.y = 0;
    } else {
      this.onGround = false;
      this.vel.y -= GRAVITY * dt;
      pos.y += this.vel.y * dt;
      if (pos.y <= ground) { pos.y = ground; this.vel.y = 0; this.onGround = true; }
    }

    // eye smoothing (soft step-ups, direct while falling)
    const target = pos.y + EYE;
    this.eyeY = this.onGround ? THREE.MathUtils.lerp(this.eyeY, target, 1 - Math.exp(-dt * 16)) : target;
    if (Math.abs(this.eyeY - target) > 1.2) this.eyeY = target;

    // fell into the river -> back to the last safe spot
    if (pos.y < WATER_Y - 1.2) {
      pos.copy(this.lastSafe);
      this.vel.set(0, 0, 0);
      this.onGround = true;
      this.eyeY = pos.y + EYE;
      this.ui.toast('Splash! You fell into the river — back on solid ground', 'warn');
    }
    this.safeT += dt;
    if (this.onGround && this.safeT > 0.4) {
      this.safeT = 0;
      // only remember spots with floor all around (not teetering on an edge)
      let solid = true;
      for (const [ox, oz] of [[0.6, 0], [-0.6, 0], [0, 0.6], [0, -0.6]]) {
        if (this.floorAt(pos.x + ox, pos.z + oz, pos.y + STEP) < pos.y - 0.6) { solid = false; break; }
      }
      if (solid) this.lastSafe.copy(pos);
    }
  }

  invalidate() { this._colCache = new WeakMap(); }
}
