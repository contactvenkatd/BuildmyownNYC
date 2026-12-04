// Continuous camera zoom rig. One smoothed log-distance value drives the whole
// range: at the near end the camera sits at human eye height looking along the
// street; as you zoom out it rises and pitches down, and at the far end it is a
// top-down, north-up map of the whole island. Orbit/pan still come from MapControls.
import * as THREE from 'three';
import { MAP_CENTER } from './terrain.js';

export const D_MIN = 2.2;
export const D_MAX = 55000; // all five boroughs in frame, top-down
export const HANDOFF_D = 3.2; // zooming in past this hands off to walk mode
const L_MIN = Math.log(D_MIN), L_MAX = Math.log(D_MAX);
const EYE = 1.6;
const DEG = Math.PI / 180;
const _sph = new THREE.Spherical();
const _off = new THREE.Vector3();

export class ZoomRig {
  constructor(ctx) {
    Object.assign(this, ctx); // camera, controls, canvas, editor, floorAt
    this.cur = Math.log(this.camera.position.distanceTo(this.controls.target));
    this.goal = this.cur;
    this.offset = 0; // user's manual pitch relative to the curve
    this.anchor = null;
    this.enabled = true;
    this.canvas.addEventListener('wheel', (e) => this._wheel(e), { passive: false });
    this.controls.enableZoom = false;
    this.controls.minDistance = D_MIN * 0.9;
    this.controls.maxDistance = D_MAX * 1.1;
    this.controls.minPolarAngle = 0;
    this.controls.maxPolarAngle = 89 * DEG;
  }

  // Pitch (polar angle from vertical) as a smooth function of distance
  curve(d) {
    const t = THREE.MathUtils.clamp((Math.log(d) - L_MIN) / (L_MAX - L_MIN), 0, 1);
    return Math.max(0.4 * DEG, 85 * DEG * (1 - Math.pow(t, 2.2)));
  }
  // allowed view angle (polar, from vertical) at distance d
  phiRange(d) {
    const base = this.curve(d);
    return [Math.max(0.3 * DEG, base - 45 * DEG), Math.min(89 * DEG, base + 22 * DEG)];
  }

  // 0 at street level .. 1 at full map view
  get t() { return THREE.MathUtils.clamp((this.cur - L_MIN) / (L_MAX - L_MIN), 0, 1); }
  get distance() { return Math.exp(this.cur); }

  _wheel(e) {
    e.preventDefault();
    if (!this.enabled) return;
    let dy = e.deltaY * (e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 400 : 1);
    if (e.ctrlKey) dy *= 3; // trackpad pinch
    dy = THREE.MathUtils.clamp(dy, -250, 250);
    if (this.walk?.busy) {
      // scrolling out of walk mode returns to the fly camera
      if (dy > 0 && this.walk.active && !this.walk.tween) this.walk.exit();
      return;
    }
    this.lastDir = Math.sign(dy);
    this.lastWheel = performance.now();
    this.goal = THREE.MathUtils.clamp(this.goal + dy * 0.0016, L_MIN, L_MAX);
    // zoom toward the point under the cursor
    const r = this.canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    const saved = this.editor.ndc.clone();
    this.editor.ndc.copy(ndc);
    const hit = this.editor.pick();
    this.editor.ndc.copy(saved);
    let pt = null;
    if (hit.piece && (!hit.ground || hit.piece.t < hit.ground.t)) pt = hit.piece.point;
    else if (hit.ground) pt = new THREE.Vector3(hit.ground.x, hit.ground.y, hit.ground.z);
    this.anchor = pt && pt.distanceTo(this.camera.position) < 60000 ? pt : null;
  }

  zoomBy(steps) {
    this.goal = THREE.MathUtils.clamp(this.goal + steps * 0.18, L_MIN, L_MAX);
    this.anchor = null;
    this.lastDir = Math.sign(steps); this.lastWheel = performance.now();
  }
  zoomToMap() { this.goal = L_MAX; this.anchor = null; }

  // call after anything else moved the camera (fly-to, walk exit)
  sync() {
    this.cur = this.goal = Math.log(Math.max(D_MIN, this.camera.position.distanceTo(this.controls.target)));
    _off.subVectors(this.camera.position, this.controls.target);
    _sph.setFromVector3(_off);
    this.offset = _sph.phi - this.curve(Math.exp(this.cur));
  }

  update(dt) {
    const cam = this.camera, tg = this.controls.target;
    _off.subVectors(cam.position, tg);
    _sph.setFromVector3(_off);
    const prevD = Math.exp(this.cur);
    // keep in sync with external changes (e.g. fly-to animations)
    if (Math.abs(Math.log(Math.max(_sph.radius, 1e-3)) - this.cur) > 0.02) this.sync();

    const k = 1 - Math.exp(-dt * 9);
    const dL = (this.goal - this.cur) * k;
    const zooming = Math.abs(this.goal - this.cur) > 1e-4;
    this.cur += dL;
    const d = Math.exp(this.cur);

    // manual pitch offset fades while zooming so extremes always look right
    const curPhi = _sph.phi;
    this.offset = curPhi - this.curve(prevD);
    if (zooming) this.offset *= Math.exp(-Math.abs(dL) * 1.8);
    const base = this.curve(d);
    const hi = Math.min(89 * DEG, base + 22 * DEG), lo = Math.max(0.3 * DEG, base - 45 * DEG);
    const phi = THREE.MathUtils.clamp(base + this.offset, lo, hi);

    // zoom toward the cursor anchor (horizontal only)
    if (zooming && this.anchor) {
      const f = 1 - d / prevD;
      tg.x += (this.anchor.x - tg.x) * f;
      tg.z += (this.anchor.z - tg.z) * f;
    }
    const mapT = THREE.MathUtils.smoothstep(d, 7000, D_MAX * 0.9);
    // at map scale drift to the island centre and rotate north-up
    let theta = _sph.theta;
    if (mapT > 0 && zooming && dL > 0) {
      const pull = Math.min(1, mapT * Math.abs(dL) * 3);
      tg.x += (MAP_CENTER[0] - tg.x) * pull;
      tg.z += (MAP_CENTER[1] - tg.z) * pull;
      theta = theta + Math.atan2(Math.sin(-theta), Math.cos(-theta)) * pull;
    }
    tg.x = THREE.MathUtils.clamp(tg.x, -70000, 70000);
    tg.z = THREE.MathUtils.clamp(tg.z, -70000, 70000);

    // target height: eye level at street scale, ground level further out
    const ground = this.floorAt(tg.x, tg.z);
    // ignore curb-scale steps (asphalt 0.06 m / sidewalk 0.21 m) so the camera
    // doesn't shake as the look point slides across streets; roofs/decks count
    const g = isFinite(ground) ? (ground < 0.3 ? 0 : ground) : -3;
    // Over open water with nowhere to stand nearby, the camera stops at 25 m
    // instead of sinking to the surface (it can never be "floating" at eye level).
    if (!isFinite(ground) && d < 40 && this.walk) {
      const key = Math.round(tg.x / 20) + ',' + Math.round(tg.z / 20);
      if (key !== this._wk) { this._wk = key; this._wOK = !!this.walk.findStandable(tg.x, tg.z, 2); }
      const minL = Math.log(25);
      if (!this._wOK && this.goal < minL) {
        this.goal = minL;
        if (this.cur < minL) this.cur = Math.min(minL, this.cur + (minL - this.cur) * 0.2);
        const now = performance.now();
        if (now - (this._wToast || 0) > 4000) {
          this._wToast = now;
          this.walk.ui.toast('Open water — nowhere to stand. Zoom in over land, a roof or a bridge to walk', 'warn');
        }
      }
    }
    const eyeBlend = 1 - THREE.MathUtils.smoothstep(d, 5, 80);
    const wantY = g + EYE * eyeBlend;
    tg.y += (wantY - tg.y) * (1 - Math.exp(-dt * 8));

    _sph.set(d, phi, theta);
    _off.setFromSpherical(_sph);
    cam.position.copy(tg).add(_off);
    // never dip under the ground or into the river
    // (ground/streets only: passing over a building must not bounce the camera onto its roof)
    const cg = this.groundAt ? this.groundAt(cam.position.x, cam.position.z) : this.floorAt(cam.position.x, cam.position.z);
    const minY = (isFinite(cg) ? cg : -3) + 0.6;
    if (cam.position.y < minY) {
      // keep the distance (so the zoom state is not disturbed) and lift the
      // view angle instead; only push straight up if that's impossible
      const c = (minY - tg.y) / d;
      if (c > -1 && c < 1) {
        _sph.set(d, Math.min(_sph.phi, Math.acos(c)), _sph.theta);
        _off.setFromSpherical(_sph);
        cam.position.copy(tg).add(_off);
      }
      if (cam.position.y < minY) cam.position.y = minY;
    }
    cam.lookAt(tg);

    // Street-level handoff: zooming in past the threshold puts you on your
    // feet, grounded on the real surface below the zoom point.
    const recent = performance.now() - (this.lastWheel || 0) < 700;
    if (this.walk && !this.walk.busy && d <= HANDOFF_D && this.lastDir < 0 && recent) {
      this.lastDir = 0;
      const ok = this.walk.enter({ at: tg.clone() });
      if (!ok) { this.goal = Math.log(60); this.anchor = null; } // nowhere to stand: back out to a clear aerial view
    }
  }
}
