// Forgiving structural model:
//  * every piece must rest on the ground (or riverbed) or on other pieces
//  * loads flow top-down; a piece whose combined centre of mass falls well
//    outside its support contact hull is an "unsupported overhang"
//  * connected structures that are far too slender topple
// No stress or load-capacity maths.
import * as THREE from 'three';
import { pieceMass } from './pieces.js';
import { RIVERBED_Y, WATER_Y } from './terrain.js';

const EPS_Y = 0.06;
const HASH = 48;

// ---------------------------------------------------------- 2D geometry
export function footprint(p, pad = 0) {
  const c = Math.cos(p.yaw), s = Math.sin(p.yaw);
  const hw = p.w / 2 + pad, hd = p.d / 2 + pad;
  const pts = [];
  for (const [lx, lz] of [[-hw, -hd], [hw, -hd], [hw, hd], [-hw, hd]]) {
    pts.push([p.x + lx * c + lz * s, p.z - lx * s + lz * c]);
  }
  return pts;
}

function polyArea(poly) {
  let a = 0;
  for (let i = 0; i < poly.length; i++) {
    const [x1, z1] = poly[i], [x2, z2] = poly[(i + 1) % poly.length];
    a += x1 * z2 - x2 * z1;
  }
  return a / 2;
}

function polyCentroid(poly) {
  let cx = 0, cz = 0, a = 0;
  for (let i = 0; i < poly.length; i++) {
    const [x1, z1] = poly[i], [x2, z2] = poly[(i + 1) % poly.length];
    const f = x1 * z2 - x2 * z1;
    cx += (x1 + x2) * f; cz += (z1 + z2) * f; a += f;
  }
  if (Math.abs(a) < 1e-9) {
    const m = poly.reduce((s, q) => [s[0] + q[0], s[1] + q[1]], [0, 0]);
    return [m[0] / poly.length, m[1] / poly.length];
  }
  return [cx / (3 * a), cz / (3 * a)];
}

// Sutherland-Hodgman clip of convex polygon subj by convex polygon clip
export function clipPoly(subj, clip) {
  let out = subj;
  const ccw = polyArea(clip) > 0;
  for (let i = 0; i < clip.length && out.length; i++) {
    const A = clip[i], B = clip[(i + 1) % clip.length];
    const inside = (P) => {
      const cr = (B[0] - A[0]) * (P[1] - A[1]) - (B[1] - A[1]) * (P[0] - A[0]);
      return ccw ? cr >= -1e-9 : cr <= 1e-9;
    };
    const inter = (P, Q) => {
      const a1 = B[1] - A[1], b1 = A[0] - B[0], c1 = a1 * A[0] + b1 * A[1];
      const a2 = Q[1] - P[1], b2 = P[0] - Q[0], c2 = a2 * P[0] + b2 * P[1];
      const det = a1 * b2 - a2 * b1;
      if (Math.abs(det) < 1e-12) return P;
      return [(b2 * c1 - b1 * c2) / det, (a1 * c2 - a2 * c1) / det];
    };
    const inp = out;
    out = [];
    for (let j = 0; j < inp.length; j++) {
      const P = inp[j], Q = inp[(j + 1) % inp.length];
      const pin = inside(P), qin = inside(Q);
      if (pin) { out.push(P); if (!qin) out.push(inter(P, Q)); }
      else if (qin) out.push(inter(P, Q));
    }
  }
  return out;
}

export function convexHull(points) {
  if (points.length < 3) return points.slice();
  const pts = points.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower = [], upper = [];
  for (const p of pts) { while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop(); lower.push(p); }
  for (let i = pts.length - 1; i >= 0; i--) { const p = pts[i]; while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop(); upper.push(p); }
  upper.pop(); lower.pop();
  return lower.concat(upper);
}

// distance from point to convex polygon (0 if inside)
function distOutside(pt, hull) {
  if (hull.length === 0) return Infinity;
  if (hull.length === 1) return Math.hypot(pt[0] - hull[0][0], pt[1] - hull[0][1]);
  let inside = hull.length >= 3;
  let best = Infinity;
  const ccw = hull.length >= 3 ? polyArea(hull) > 0 : true;
  for (let i = 0; i < hull.length; i++) {
    const A = hull[i], B = hull[(i + 1) % hull.length];
    const cr = (B[0] - A[0]) * (pt[1] - A[1]) - (B[1] - A[1]) * (pt[0] - A[0]);
    if (ccw ? cr < 0 : cr > 0) inside = false;
    const dx = B[0] - A[0], dz = B[1] - A[1];
    const l2 = dx * dx + dz * dz || 1e-9;
    let t = ((pt[0] - A[0]) * dx + (pt[1] - A[1]) * dz) / l2;
    t = Math.max(0, Math.min(1, t));
    best = Math.min(best, Math.hypot(pt[0] - (A[0] + t * dx), pt[1] - (A[1] + t * dz)));
  }
  return inside ? 0 : best;
}

function minWidth(hull) {
  if (hull.length < 3) return 0.01;
  let best = Infinity;
  for (let k = 0; k < 36; k++) {
    const a = (k / 36) * Math.PI;
    const c = Math.cos(a), s = Math.sin(a);
    let lo = Infinity, hi = -Infinity;
    for (const [x, z] of hull) { const t = x * c + z * s; lo = Math.min(lo, t); hi = Math.max(hi, t); }
    best = Math.min(best, hi - lo);
  }
  return best;
}

// ---------------------------------------------------------- spatial index
export class SpatialIndex {
  constructor() { this.cells = new Map(); this.where = new Map(); }
  _cellsFor(p) {
    const fp = footprint(p, 0.5);
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    for (const [x, z] of fp) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); z0 = Math.min(z0, z); z1 = Math.max(z1, z); }
    const out = [];
    for (let i = Math.floor(x0 / HASH); i <= Math.floor(x1 / HASH); i++)
      for (let j = Math.floor(z0 / HASH); j <= Math.floor(z1 / HASH); j++) out.push(i + ',' + j);
    return out;
  }
  insert(p) {
    const cs = this._cellsFor(p);
    this.where.set(p.id, cs);
    for (const c of cs) { let s = this.cells.get(c); if (!s) this.cells.set(c, (s = new Set())); s.add(p); }
  }
  remove(p) {
    const cs = this.where.get(p.id);
    if (!cs) return;
    for (const c of cs) this.cells.get(c)?.delete(p);
    this.where.delete(p.id);
  }
  clear() { this.cells.clear(); this.where.clear(); }
  queryBox(x0, z0, x1, z1) {
    const out = new Set();
    for (let i = Math.floor(x0 / HASH); i <= Math.floor(x1 / HASH); i++)
      for (let j = Math.floor(z0 / HASH); j <= Math.floor(z1 / HASH); j++) {
        const s = this.cells.get(i + ',' + j);
        if (s) for (const p of s) out.add(p);
      }
    return out;
  }
  queryPiece(p, pad = 0.5) {
    const fp = footprint(p, pad);
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    for (const [x, z] of fp) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); z0 = Math.min(z0, z); z1 = Math.max(z1, z); }
    return this.queryBox(x0, z0, x1, z1);
  }
}

// ---------------------------------------------------------- supports
// Returns { ground: contact|null, pieces: [{q, poly, area, c}] }
export function findSupports(p, index, terrain, ignore) {
  const fp = footprint(p);
  const res = { ground: null, pieces: [] };
  // ground / riverbed
  if (Math.abs(p.y) < EPS_Y || Math.abs(p.y - RIVERBED_Y) < EPS_Y) {
    const onBed = p.y < -1;
    const pts = [];
    const n = 5;
    const c = Math.cos(p.yaw), s = Math.sin(p.yaw);
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
      const lx = (i / (n - 1) - 0.5) * p.w, lz = (j / (n - 1) - 0.5) * p.d;
      const x = p.x + lx * c + lz * s, z = p.z - lx * s + lz * c;
      const land = terrain.isLand(x, z);
      if (onBed ? !land : land) pts.push([x, z]);
      else if (onBed && land) pts.push([x, z]); // footing on bank also counts
    }
    if (pts.length >= 3) {
      const hull = convexHull(pts);
      res.ground = { poly: hull.length >= 3 ? hull : fp, area: Math.abs(polyArea(hull)) };
    }
  }
  for (const q of index.queryPiece(p)) {
    if (q === p || q.noStack || (ignore && ignore.has(q.id))) continue;
    if (Math.abs(q.y + q.h - p.y) > EPS_Y) continue;
    const poly = clipPoly(fp, footprint(q));
    if (poly.length < 3) continue;
    const area = Math.abs(polyArea(poly));
    if (area < 0.004) continue;
    res.pieces.push({ q, poly, area, c: polyCentroid(poly) });
  }
  return res;
}

// 3D overlap test between a candidate and existing pieces (oriented boxes)
export function intersects(p, index, ignore) {
  const fp = footprint(p, -0.015);
  for (const q of index.queryPiece(p)) {
    if (q === p || (ignore && ignore.has(q.id))) continue;
    const yo = Math.min(p.y + p.h, q.y + q.h) - Math.max(p.y, q.y);
    if (yo <= 0.02) continue;
    const poly = clipPoly(fp, footprint(q, -0.015));
    if (poly.length >= 3 && Math.abs(polyArea(poly)) > 0.01) return q;
  }
  return null;
}

// Single-piece check used for the placement ghost
export function quickStability(p, index, terrain) {
  const s = findSupports(p, index, terrain);
  if (!s.ground && !s.pieces.length) return { ok: false, reason: 'unsupported' };
  if (s.ground) return { ok: true };
  const pts = [];
  for (const c of s.pieces) pts.push(...c.poly);
  const hull = convexHull(pts);
  const tol = 0.25 + 0.06 * Math.max(p.w, p.d);
  if (distOutside([p.x, p.z], hull) > tol) return { ok: false, reason: 'overhang' };
  return { ok: true };
}

// Full stability pass. Returns array of { piece, reason, dir:[x,z] } that must collapse.
export function analyze(pieces, index, terrain) {
  const list = [...pieces.values()].filter((p) => !p.road);
  list.sort((a, b) => b.y - a.y);
  const load = new Map();
  for (const p of list) load.set(p.id, { m: pieceMass(p), mx: p.x * pieceMass(p), mz: p.z * pieceMass(p) });
  const failed = [];
  const failedSet = new Set();
  const edges = new Map(); // id -> [supporter ids]
  const groundContacts = new Map();

  for (const p of list) {
    if (p.anchored) { groundContacts.set(p.id, footprint(p)); continue; }
    const s = findSupports(p, index, terrain, failedSet);
    const L = load.get(p.id);
    const com = [L.mx / L.m, L.mz / L.m];
    if (!s.ground && !s.pieces.length) {
      failed.push({ piece: p, reason: 'unsupported', dir: [0, 0] });
      failedSet.add(p.id);
      continue;
    }
    if (s.ground) groundContacts.set(p.id, s.ground.poly);
    edges.set(p.id, s.pieces.map((c) => c.q.id));
    if (!s.ground) {
      const pts = [];
      for (const c of s.pieces) pts.push(...c.poly);
      const hull = convexHull(pts);
      const tol = 0.25 + 0.06 * Math.max(p.w, p.d);
      const out = distOutside(com, hull);
      if (out > tol) {
        const hc = polyCentroid(hull.length >= 3 ? hull : pts);
        failed.push({ piece: p, reason: 'overhang', dir: [com[0] - hc[0], com[1] - hc[1]] });
        failedSet.add(p.id);
        continue;
      }
    }
    // pass load down
    let total = s.pieces.reduce((a, c) => a + c.area, 0) + (s.ground ? s.ground.area : 0);
    if (total <= 0) total = 1;
    for (const c of s.pieces) {
      const share = (L.m * c.area) / total;
      const Q = load.get(c.q.id);
      if (!Q) continue;
      Q.m += share; Q.mx += share * c.c[0]; Q.mz += share * c.c[1];
    }
  }
  if (failed.length) return failed;

  // slenderness: union-find connected structures
  const parent = new Map(list.map((p) => [p.id, p.id]));
  const find = (a) => { while (parent.get(a) !== a) { parent.set(a, parent.get(parent.get(a))); a = parent.get(a); } return a; };
  for (const [a, bs] of edges) for (const b of bs) if (parent.has(b)) parent.set(find(a), find(b));
  const comps = new Map();
  for (const p of list) {
    const r = find(p.id);
    let c = comps.get(r);
    if (!c) comps.set(r, (c = { pieces: [], top: -Infinity, base: Infinity, pts: [], anchored: false, mx: 0, mz: 0, m: 0 }));
    c.pieces.push(p);
    c.top = Math.max(c.top, p.y + p.h);
    if (p.anchored || p.bridge) c.anchored = true;
    const gc = groundContacts.get(p.id);
    if (gc) { c.pts.push(...gc); c.base = Math.min(c.base, p.y); }
    const m = pieceMass(p);
    c.m += m; c.mx += p.x * m; c.mz += p.z * m;
  }
  for (const c of comps.values()) {
    if (c.anchored || !c.pts.length) continue;
    const H = c.top - Math.max(c.base, 0);
    const hull = convexHull(c.pts);
    const W = minWidth(hull);
    const limit = c.pieces.length === 1 && c.pieces[0].type === 'building' ? 14 : 10;
    if (H > 14 && H / Math.max(W, 0.05) > limit) {
      const hc = polyCentroid(hull);
      // topple across the narrowest direction
      let dir = [c.mx / c.m - hc[0], c.mz / c.m - hc[1]];
      if (Math.hypot(dir[0], dir[1]) < 0.01) { const a = Math.random() * Math.PI * 2; dir = [Math.cos(a), Math.sin(a)]; }
      for (const p of c.pieces) failed.push({ piece: p, reason: 'slender', dir, pivot: hc, base: c.base });
    }
  }
  return failed;
}

// ---------------------------------------------------------- debris
const _v = new THREE.Vector3();
export class Debris {
  constructor(scene, geoms, mats, terrain) {
    this.scene = scene; this.geoms = geoms; this.mats = mats; this.terrain = terrain;
    this.items = [];
    this.dust = [];
    this.dustTex = this._dustTexture();
  }
  _dustTexture() {
    const c = document.createElement('canvas'); c.width = c.height = 64;
    const g = c.getContext('2d');
    const gr = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    gr.addColorStop(0, 'rgba(200,190,175,0.9)'); gr.addColorStop(1, 'rgba(200,190,175,0)');
    g.fillStyle = gr; g.fillRect(0, 0, 64, 64);
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
  }
  get active() { return this.items.length > 0 || this.dust.length > 0; }

  spawn(p, prims, delay, dir, pivot, baseY) {
    // build a group with per-(geom,mat) instanced meshes (local space)
    const group = new THREE.Group();
    const inner = new THREE.Group();
    group.add(inner);
    const by = new Map();
    for (const pr of prims) {
      const k = pr.g + '|' + pr.m;
      if ((pr.lod === 2 && prims.length > 600) || pr.lod === 4) continue;
      let a = by.get(k); if (!a) by.set(k, (a = [])); a.push(pr);
    }
    for (const [k, arr] of by) {
      const [g, m] = k.split('|');
      const im = new THREE.InstancedMesh(this.geoms[g], this.mats[m], arr.length);
      arr.forEach((pr, i) => im.setMatrixAt(i, pr.mat));
      im.castShadow = m !== 'glass';
      im.computeBoundingSphere();
      im.frustumCulled = false;
      inner.add(im);
    }
    // rotate about the pivot: COM for falling pieces, the base edge for toppling towers
    const dl = Math.hypot(dir[0], dir[1]) || 1;
    const dx = dir[0] / dl, dz = dir[1] / dl;
    let piv;
    if (pivot) {
      // edge of base in the topple direction
      piv = new THREE.Vector3(pivot[0], baseY, pivot[1]);
    } else {
      piv = new THREE.Vector3(p.x, p.y + p.h / 2, p.z);
    }
    group.position.copy(piv);
    group.rotation.set(0, 0, 0);
    // inner holds the piece transform relative to pivot
    inner.position.set(p.x - piv.x, p.y - piv.y, p.z - piv.z);
    inner.rotation.y = p.yaw;
    group.visible = delay <= 0;
    this.scene.add(group);
    const axis = new THREE.Vector3(dz, 0, -dx); // horizontal axis perpendicular to fall direction
    if (axis.lengthSq() < 1e-6) axis.set(Math.random() - 0.5, 0, Math.random() - 0.5);
    axis.normalize();
    this.items.push({
      group, p, delay, t: 0,
      vel: new THREE.Vector3(dx * 0.6, 0, dz * 0.6),
      axis,
      w: pivot ? 0.02 : 0.4 + Math.random() * 0.6,
      topple: !!pivot,
      settled: 0,
      sink: 0,
      hitDust: false,
      corners: this._corners(p),
    });
  }

  _corners(p) {
    const pts = [];
    for (const sx of [-0.5, 0.5]) for (const sy of [0, 1]) for (const sz of [-0.5, 0.5])
      pts.push(new THREE.Vector3(sx * p.w, sy * p.h, sz * p.d));
    return pts;
  }

  puff(x, y, z, size) {
    const n = 24;
    const geo = new THREE.BufferGeometry();
    const pos = new Float32Array(n * 3), vel = [];
    for (let i = 0; i < n; i++) {
      pos[i * 3] = x + (Math.random() - 0.5) * size; pos[i * 3 + 1] = y + Math.random() * 1.5; pos[i * 3 + 2] = z + (Math.random() - 0.5) * size;
      vel.push([(Math.random() - 0.5) * 4, Math.random() * 2 + 0.5, (Math.random() - 0.5) * 4]);
    }
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    const mat = new THREE.PointsMaterial({ map: this.dustTex, size: Math.max(4, size * 0.7), transparent: true, depthWrite: false, opacity: 0.8, sizeAttenuation: true });
    const pts = new THREE.Points(geo, mat);
    this.scene.add(pts);
    this.dust.push({ pts, vel, t: 0 });
  }

  update(dt) {
    dt = Math.min(dt, 1 / 30);
    for (let i = this.items.length - 1; i >= 0; i--) {
      const it = this.items[i];
      if (it.delay > 0) { it.delay -= dt; if (it.delay <= 0) it.group.visible = true; else continue; }
      it.t += dt;
      const g = it.group;
      if (it.sink > 0) {
        it.sink += dt;
        g.position.y -= dt * (2 + it.p.h * 0.6);
        if (it.sink > 2.5) { this._dispose(it); this.items.splice(i, 1); }
        continue;
      }
      // integrate
      if (it.topple) {
        it.w += dt * (0.6 + it.w * 1.6); // accelerating rotation about base edge
        g.rotateOnWorldAxis(it.axis, it.w * dt);
        it.ang = (it.ang || 0) + it.w * dt;
        g.updateMatrixWorld(true);
      } else {
        it.vel.y -= 9.81 * dt;
        g.position.addScaledVector(it.vel, dt);
        g.rotateOnWorldAxis(it.axis, it.w * dt);
        g.updateMatrixWorld(true);
      }
      // lowest corner
      let minY = Infinity, mx = 0, mz = 0;
      const inner = g.children[0];
      for (const c of it.corners) {
        _v.copy(c).applyMatrix4(inner.matrixWorld);
        if (_v.y < minY) { minY = _v.y; mx = _v.x; mz = _v.z; }
      }
      const floor = this.terrain.isLand(mx, mz) ? 0 : RIVERBED_Y;
      if (!this.terrain.isLand(g.position.x, g.position.z) && g.position.y < WATER_Y) {
        it.vel.multiplyScalar(0.92); it.w *= 0.95;
      }
      if (minY < floor) {
        if (!it.hitDust && (!it.topple || it.ang > 1.0)) {
          it.hitDust = true;
          if (floor === 0) this.puff(mx, 0, mz, Math.min(30, Math.max(3, (it.p.w + it.p.d) * 0.5)));
        }
        if (it.topple && it.ang > 1.3) {
          // switch to free body once it hits the ground
          it.topple = false; it.w *= 0.25; it.vel.set(0, 0, 0);
        }
        g.position.y += floor - minY;
        if (it.vel.y < 0) it.vel.y *= -0.15;
        it.vel.x *= 0.8; it.vel.z *= 0.8;
        it.w *= 0.85;
        if (!it.topple && Math.abs(it.vel.y) < 0.6 && it.w < 0.08) it.settled += dt;
      }
      if (it.settled > 0.8 || it.t > 12) it.sink = 0.0001;
    }
    for (let i = this.dust.length - 1; i >= 0; i--) {
      const d = this.dust[i];
      d.t += dt;
      const a = d.pts.geometry.attributes.position;
      for (let k = 0; k < d.vel.length; k++) {
        a.array[k * 3] += d.vel[k][0] * dt; a.array[k * 3 + 1] += d.vel[k][1] * dt; a.array[k * 3 + 2] += d.vel[k][2] * dt;
        d.vel[k][1] *= 0.98;
      }
      a.needsUpdate = true;
      d.pts.material.opacity = Math.max(0, 0.8 * (1 - d.t / 3));
      d.pts.material.size *= 1 + dt * 0.4;
      if (d.t > 3) { this.scene.remove(d.pts); d.pts.geometry.dispose(); d.pts.material.dispose(); this.dust.splice(i, 1); }
    }
  }

  _dispose(it) {
    this.scene.remove(it.group);
    it.group.traverse((o) => { if (o.isInstancedMesh) o.dispose(); });
  }
}
