// Pre-placed real NYC street network (OpenStreetMap, built by
// tools/build-streets.mjs). Rendered with three levels of detail:
//   A. near  (< ~0.7–1.9 km): asphalt, curbs + sidewalks trimmed at
//      intersections, intersection pads, crosswalks, lane markings
//   B. mid   (< ~3–12 km):    plain asphalt ribbons in large merged chunks
//   C. far/map:               a baked street/park texture sampled by the terrain
// Chunks stream in and out around the camera with a per-frame build budget.
import * as THREE from 'three';
import { CITY_BOUNDS } from './geo.js';

const CA = 500;          // detail chunk size (m)
const CB = 4000;         // mid chunk size (m)
const CELL = 50;         // height-query grid
const SW = 3.2;          // sidewalk width
const CURB = 0.16;
const Y0 = 0.05;
const SIDEWALK_Y = Y0 + CURB;
const DISC_Y = 0.074;
const TEX = 4096;
const classY = (c) => Y0 + (c === 6 ? 0 : (5 - c) * 0.004);
const hasSidewalk = (c) => c >= 1 && c <= 5;
const key2 = (ix, iz) => (ix + 4096) * 8192 + (iz + 4096);

const WHITE = new THREE.Color(0xe9e9e4).convertSRGBToLinear().toArray();
const YELLOW = new THREE.Color(0xe2b12c).convertSRGBToLinear().toArray();

class GeoB {
  constructor(colors) { this.p = []; this.n = []; this.c = colors ? [] : null; this.i = []; }
  quad(a, b, c, d, n, col) {
    const k = this.p.length / 3;
    this.p.push(...a, ...b, ...c, ...d);
    for (let j = 0; j < 4; j++) { this.n.push(n[0], n[1], n[2]); if (this.c) this.c.push(col[0], col[1], col[2]); }
    this.i.push(k, k + 2, k + 1, k + 1, k + 2, k + 3);
  }
  build() {
    if (!this.p.length) return null;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.p, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.n, 3));
    if (this.c) g.setAttribute('color', new THREE.Float32BufferAttribute(this.c, 3));
    g.setIndex(this.p.length / 3 > 65535 ? new THREE.Uint32BufferAttribute(this.i, 1) : new THREE.Uint16BufferAttribute(this.i, 1));
    g.computeBoundingSphere();
    return g;
  }
}
const UP = [0, 1, 0];

export class StreetLayer {
  constructor(env, mats) {
    this.env = env;
    this.mats = mats;
    this.ready = false;
    this.group = new THREE.Group();
    this.group.name = 'streets';
    env.scene.add(this.group);
    this.chunksA = new Map();
    this.chunksB = new Map();
    this.uniforms = mats.terrain.userData.streetUniforms;
    this.RA = 0; this.RB = 0;
  }

  async load(onProgress) {
    const base = (import.meta.env?.BASE_URL || '/') + 'data/nyc-streets';
    const [hdr, buf] = await Promise.all([
      fetch(base + '.json').then((r) => r.json()),
      fetch(base + '.bin').then((r) => r.arrayBuffer()),
    ]);
    const S = {};
    for (const [k, s] of Object.entries(hdr.sections)) S[k] = new globalThis[s.type](buf, s.offset, s.length);
    this.hdr = hdr;
    this.S = S;
    onProgress?.('Indexing streets…');
    this._index();
    onProgress?.('Baking the street map…');
    this._bakeTexture();
    this.ready = true;
  }

  // ------------------------------------------------------------ indexing
  _index() {
    const { cls, width, start, pts, xPts, xR } = this.S;
    const W = this.hdr.W, N = this.hdr.N;
    const X = (this.X = new Float32Array(N)), Z = (this.Z = new Float32Array(N));
    for (let i = 0; i < N; i++) { X[i] = pts[2 * i] / 10; Z[i] = pts[2 * i + 1] / 10; }
    const wayOf = (this.wayOf = new Int32Array(N));
    const cum = (this.cum = new Float32Array(N));
    const NX = (this.NX = new Float32Array(N)), NZ = (this.NZ = new Float32Array(N));
    this.hw = new Float32Array(W);
    for (let w = 0; w < W; w++) {
      this.hw[w] = width[w] / 20;
      const a = start[w], b = start[w + 1];
      let s = 0;
      for (let i = a; i < b; i++) {
        wayOf[i] = w;
        if (i > a) s += Math.hypot(X[i] - X[i - 1], Z[i] - Z[i - 1]);
        cum[i] = s;
        // mitred normal
        let tx, tz;
        if (i === a) { tx = X[i + 1] - X[i]; tz = Z[i + 1] - Z[i]; }
        else if (i === b - 1) { tx = X[i] - X[i - 1]; tz = Z[i] - Z[i - 1]; }
        else {
          let ax = X[i] - X[i - 1], az = Z[i] - Z[i - 1]; const la = Math.hypot(ax, az) || 1; ax /= la; az /= la;
          let bx = X[i + 1] - X[i], bz = Z[i + 1] - Z[i]; const lb = Math.hypot(bx, bz) || 1; bx /= lb; bz /= lb;
          tx = ax + bx; tz = az + bz;
          const lt = Math.hypot(tx, tz) || 1; tx /= lt; tz /= lt;
          const m = 1 / Math.max(0.6, tx * ax + tz * az);
          NX[i] = -tz * m; NZ[i] = tx * m;
          continue;
        }
        const l = Math.hypot(tx, tz) || 1;
        NX[i] = -tz / l; NZ[i] = tx / l;
      }
    }
    // intersection radius per point
    const xmap = new Map();
    for (let k = 0; k < this.hdr.I; k++) xmap.set(xPts[2 * k] * 1e7 + xPts[2 * k + 1], xR[k] / 4);
    const rX = (this.rX = new Float32Array(N));
    for (let i = 0; i < N; i++) { const r = xmap.get(pts[2 * i] * 1e7 + pts[2 * i + 1]); if (r) rX[i] = r; }
    this.xs = [];
    for (let k = 0; k < this.hdr.I; k++) this.xs.push([xPts[2 * k] / 10, xPts[2 * k + 1] / 10, xR[k] / 4]);

    // segment buckets
    const A = new Map(), B = new Map(), C = new Map();
    const push = (m, k, v) => { let a = m.get(k); if (!a) m.set(k, (a = [])); a.push(v); };
    for (let w = 0; w < W; w++) {
      const r = this.hw[w] + (hasSidewalk(cls[w]) ? SW : 0) + 1;
      for (let i = start[w]; i < start[w + 1] - 1; i++) {
        const mx = (X[i] + X[i + 1]) / 2, mz = (Z[i] + Z[i + 1]) / 2;
        push(A, key2(Math.floor(mx / CA), Math.floor(mz / CA)), i);
        push(B, key2(Math.floor(mx / CB), Math.floor(mz / CB)), i);
        const len = Math.hypot(X[i + 1] - X[i], Z[i + 1] - Z[i]);
        const n = Math.max(1, Math.ceil(len / 20));
        const seen = new Set();
        for (let s = 0; s <= n; s++) {
          const px = X[i] + ((X[i + 1] - X[i]) * s) / n, pz = Z[i] + ((Z[i + 1] - Z[i]) * s) / n;
          for (const [ox, oz] of [[-r, -r], [r, -r], [-r, r], [r, r]]) {
            const k = key2(Math.floor((px + ox) / CELL), Math.floor((pz + oz) / CELL));
            if (!seen.has(k)) { seen.add(k); push(C, k, i); }
          }
        }
      }
    }
    this.xA = new Map(); this.xC = new Map();
    this.xs.forEach(([x, z, r], k) => {
      push(this.xA, key2(Math.floor(x / CA), Math.floor(z / CA)), k);
      push(this.xC, key2(Math.floor(x / CELL), Math.floor(z / CELL)), k);
    });
    this.segA = A; this.segB = B; this.segC = C;
  }

  // ------------------------------------------------------------ walking surface
  heightAt(x, z) {
    if (!this.ready) return -Infinity;
    const k = key2(Math.floor(x / CELL), Math.floor(z / CELL));
    let best = -Infinity;
    const xs = this.xC.get(k);
    if (xs) for (const j of xs) { const [ix, iz, r] = this.xs[j]; if (Math.hypot(x - ix, z - iz) < r) best = DISC_Y; }
    const segs = this.segC.get(k);
    if (!segs) return best;
    const { X, Z, wayOf, rX } = this;
    const cls = this.S.cls;
    for (const i of segs) {
      const w = wayOf[i];
      const dx = X[i + 1] - X[i], dz = Z[i + 1] - Z[i];
      const L2 = dx * dx + dz * dz || 1e-9;
      const t = Math.max(0, Math.min(1, ((x - X[i]) * dx + (z - Z[i]) * dz) / L2));
      const d = Math.hypot(x - (X[i] + t * dx), z - (Z[i] + t * dz));
      const hw = this.hw[w];
      if (d <= hw) { best = Math.max(best, classY(cls[w]) + 0.012); continue; }
      if (hasSidewalk(cls[w]) && d <= hw + SW) {
        const len = Math.sqrt(L2), along = t * len;
        const trimmed = (rX[i] > 0 && along < rX[i]) || (rX[i + 1] > 0 && len - along < rX[i + 1]);
        if (!trimmed) best = Math.max(best, SIDEWALK_Y);
      }
    }
    return best;
  }

  // Direction (world yaw, radians) of the nearest street within maxDist, or null.
  nearestStreetYaw(x, z, maxDist = 45) {
    if (!this.ready) return null;
    let best = maxDist, yaw = null;
    const { X, Z, wayOf } = this;
    const cx = Math.floor(x / CELL), cz = Math.floor(z / CELL);
    for (let ix = cx - 1; ix <= cx + 1; ix++) for (let iz = cz - 1; iz <= cz + 1; iz++) {
      const segs = this.segC.get(key2(ix, iz));
      if (!segs) continue;
      for (const i of segs) {
        if (wayOf[i] !== wayOf[i + 1]) continue;
        const dx = X[i + 1] - X[i], dz = Z[i + 1] - Z[i], L2 = dx * dx + dz * dz;
        if (L2 < 1) continue;
        const t = Math.max(0, Math.min(1, ((x - X[i]) * dx + (z - Z[i]) * dz) / L2));
        const d = Math.hypot(x - X[i] - t * dx, z - Z[i] - t * dz);
        if (d < best) { best = d; yaw = Math.atan2(-dz, dx); }
      }
    }
    return yaw;
  }

  // ------------------------------------------------------------ geometry
  _buildA(k) {
    const segs = this.segA.get(k) || [];
    const { X, Z, NX, NZ, cum, wayOf, rX } = this;
    const { cls, flags } = this.S;
    const A = new GeoB(), Cc = new GeoB(), P = new GeoB(true);
    const pt = (i, j, t, o) => [
      X[i] + NX[i] * o + (X[j] + NX[j] * o - X[i] - NX[i] * o) * t,
      Z[i] + NZ[i] * o + (Z[j] + NZ[j] * o - Z[i] - NZ[i] * o) * t,
    ];
    const strip = (gb, i, j, t0, t1, o0, o1, y, col) => {
      const a0 = pt(i, j, t0, o0), a1 = pt(i, j, t0, o1), b0 = pt(i, j, t1, o0), b1 = pt(i, j, t1, o1);
      gb.quad([a1[0], y, a1[1]], [a0[0], y, a0[1]], [b1[0], y, b1[1]], [b0[0], y, b0[1]], UP, col);
    };
    for (const i of segs) {
      const j = i + 1, w = wayOf[i], c = cls[w], hw = this.hw[w];
      const len = cum[j] - cum[i];
      if (len < 0.05) continue;
      const y = classY(c);
      strip(A, i, j, 0, 1, -hw, hw, y);
      const dx = (X[j] - X[i]) / len, dz = (Z[j] - Z[i]) / len;
      const rA = rX[i], rB = rX[j];
      // sidewalks with curbs, trimmed where crossing streets cut through
      if (hasSidewalk(c)) {
        const t0 = rA > 0 ? Math.min(1, rA / len) : 0, t1 = rB > 0 ? 1 - Math.min(1, rB / len) : 1;
        if (t1 > t0 + 0.01) {
          for (const side of [-1, 1]) {
            const oIn = side * hw, oOut = side * (hw + SW);
            strip(Cc, i, j, t0, t1, Math.min(oIn, oOut), Math.max(oIn, oOut), SIDEWALK_Y);
            // curb face (toward road) and outer face
            for (const [o, face, yb] of [[oIn, -side, 0], [oOut, side, -0.1]]) {
              const p0 = pt(i, j, t0, o), p1 = pt(i, j, t1, o);
              const n = [-dz * face, 0, dx * face];
              if (face > 0) Cc.quad([p1[0], SIDEWALK_Y, p1[1]], [p1[0], yb, p1[1]], [p0[0], SIDEWALK_Y, p0[1]], [p0[0], yb, p0[1]], n);
              else Cc.quad([p0[0], SIDEWALK_Y, p0[1]], [p0[0], yb, p0[1]], [p1[0], SIDEWALK_Y, p1[1]], [p1[0], yb, p1[1]], n);
            }
            // end caps at trimmed corners
            for (const [t, f] of [[t0, -1], [t1, 1]]) {
              if ((f < 0 && rA <= 0) || (f > 0 && rB <= 0)) continue;
              const q0 = pt(i, j, t, oIn), q1 = pt(i, j, t, oOut);
              const n = [dx * f, 0, dz * f];
              const s = f * side;
              if (s > 0) Cc.quad([q0[0], SIDEWALK_Y, q0[1]], [q0[0], 0, q0[1]], [q1[0], SIDEWALK_Y, q1[1]], [q1[0], 0, q1[1]], n);
              else Cc.quad([q1[0], SIDEWALK_Y, q1[1]], [q1[0], 0, q1[1]], [q0[0], SIDEWALK_Y, q0[1]], [q0[0], 0, q0[1]], n);
            }
          }
        }
      }
      const my = y + 0.012;
      // crosswalks (zebra) just outside each intersection
      if (c >= 2 && c <= 5) {
        for (const [r, fromStart] of [[rA, true], [rB, false]]) {
          if (r <= 0 || len < r + 6) continue;
          const d0 = r + 0.6, d1 = d0 + 3;
          const ta = (fromStart ? d0 : len - d1) / len, tb = (fromStart ? d1 : len - d0) / len;
          const nb = Math.max(2, Math.floor((2 * hw - 0.6) / 1.2));
          const step = (2 * hw - 0.6) / nb;
          for (let b = 0; b < nb; b++) {
            const o = -hw + 0.3 + step * (b + 0.5);
            strip(P, i, j, ta, tb, o - 0.3, o + 0.3, my, WHITE);
          }
        }
      }
      // lane markings, kept clear of intersections
      const ta = rA > 0 ? Math.min(1, (rA + 4.2) / len) : 0, tb = rB > 0 ? 1 - Math.min(1, (rB + 4.2) / len) : 1;
      if (tb <= ta || c === 5 || c === 6) continue;
      const oneway = flags[w] & 1;
      const dash = (o) => {
        const s0 = cum[i] + ta * len, s1 = cum[i] + tb * len;
        let s = Math.ceil(s0 / 12) * 12;
        if (s - 12 + 3 > s0) s -= 12;
        for (; s < s1; s += 12) {
          const a = Math.max(s, s0), b = Math.min(s + 3, s1);
          if (b > a) strip(P, i, j, (a - cum[i]) / len, (b - cum[i]) / len, o - 0.07, o + 0.07, my, WHITE);
        }
      };
      const lanes = Math.max(1, Math.round((2 * hw) / 3.4));
      if (c === 0) {
        for (let l = 1; l < lanes; l++) dash(-hw + (2 * hw * l) / lanes);
        strip(P, i, j, ta, tb, -hw + 0.35, -hw + 0.5, my, WHITE);
        strip(P, i, j, ta, tb, hw - 0.5, hw - 0.35, my, WHITE);
      } else if (oneway) {
        for (let l = 1; l < lanes; l++) dash(-hw + (2 * hw * l) / lanes);
      } else {
        strip(P, i, j, ta, tb, -0.24, -0.12, my, YELLOW);
        strip(P, i, j, ta, tb, 0.12, 0.24, my, YELLOW);
        const per = Math.max(1, Math.floor(lanes / 2));
        for (let l = 1; l < per; l++) { dash((hw * l) / per); dash((-hw * l) / per); }
      }
    }
    // intersection pads
    for (const xi of this.xA.get(k) || []) {
      const [x, z, r] = this.xs[xi];
      const n = 16;
      for (let s = 0; s < n; s++) {
        const a0 = (s / n) * Math.PI * 2, a1 = ((s + 1) / n) * Math.PI * 2;
        A.quad([x, DISC_Y, z], [x, DISC_Y, z], [x + Math.cos(a1) * r, DISC_Y, z + Math.sin(a1) * r], [x + Math.cos(a0) * r, DISC_Y, z + Math.sin(a0) * r], UP);
      }
    }
    const g = new THREE.Group();
    const mk = (gb, mat) => {
      const geo = gb.build();
      if (!geo) return null;
      const m = new THREE.Mesh(geo, mat);
      m.receiveShadow = true;
      m.matrixAutoUpdate = false;
      g.add(m);
      return m;
    };
    mk(A, this.mats.roadAsphalt);
    mk(Cc, this.mats.concreteLight);
    g.userData.paint = mk(P, this.mats.paint);
    return g;
  }

  _buildB(k) {
    const segs = this.segB.get(k) || [];
    const { X, Z, NX, NZ, wayOf } = this;
    const A = new GeoB();
    const y = 0.02;
    for (const i of segs) {
      const j = i + 1, hw = Math.max(3, this.hw[wayOf[i]]);
      A.quad(
        [X[i] + NX[i] * hw, y, Z[i] + NZ[i] * hw], [X[i] - NX[i] * hw, y, Z[i] - NZ[i] * hw],
        [X[j] + NX[j] * hw, y, Z[j] + NZ[j] * hw], [X[j] - NX[j] * hw, y, Z[j] - NZ[j] * hw], UP
      );
    }
    const geo = A.build();
    const g = new THREE.Group();
    if (geo) {
      const m = new THREE.Mesh(geo, this.mats.roadAsphalt);
      m.receiveShadow = true;
      m.matrixAutoUpdate = false;
      g.add(m);
    }
    return g;
  }

  // ------------------------------------------------------------ baked map texture
  _bakeTexture() {
    const r = this.env.renderer;
    const { x0, z0, size } = CITY_BOUNDS;
    const texel = size / TEX;
    const rt = new THREE.WebGLRenderTarget(TEX, TEX, {
      generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter, depthBuffer: false,
    });
    rt.texture.anisotropy = 8;
    const scene = new THREE.Scene();
    const cam = new THREE.OrthographicCamera(x0, x0 + size, -z0, -(z0 + size), 0.1, 100);
    // ortho frame in (x, -z): look straight down with north (-z) up
    cam.position.set(0, 50, 0);
    cam.up.set(0, 0, -1);
    cam.lookAt(0, 0, 0);
    const maxBlend = (color) => new THREE.MeshBasicMaterial({
      color, side: THREE.DoubleSide, blending: THREE.CustomBlending, blendEquation: THREE.MaxEquation,
      blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor, depthTest: false, depthWrite: false, toneMapped: false,
    });
    // parks (blue channel)
    const { pStart, pPts, cls, start } = this.S;
    const pos = [];
    for (let p = 0; p < this.hdr.P; p++) {
      const ring = [];
      for (let i = pStart[p]; i < pStart[p + 1]; i++) ring.push(new THREE.Vector2(pPts[2 * i] / 10, pPts[2 * i + 1] / 10));
      if (ring.length > 3 && ring[0].equals(ring[ring.length - 1])) ring.pop();
      if (ring.length < 3) continue;
      const tris = THREE.ShapeUtils.triangulateShape(ring, []);
      for (const t of tris) for (const v of t) pos.push(ring[v].x, 0, ring[v].y);
    }
    const pg = new THREE.BufferGeometry();
    pg.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    scene.add(new THREE.Mesh(pg, maxBlend(new THREE.Color(0, 0, 1))));
    // streets (red) and major streets (red+green, drawn wider for map legibility)
    const quads = (filter, widthFn) => {
      const P = [], I = [];
      const { X, Z, wayOf } = this;
      for (let w = 0; w < this.hdr.W; w++) {
        if (!filter(cls[w])) continue;
        const hw = widthFn(cls[w], this.hw[w]);
        for (let i = start[w]; i < start[w + 1] - 1; i++) {
          const dx = X[i + 1] - X[i], dz = Z[i + 1] - Z[i], l = Math.hypot(dx, dz) || 1;
          const nx = (-dz / l) * hw, nz = (dx / l) * hw, ex = (dx / l) * hw * 0.5, ez = (dz / l) * hw * 0.5;
          const k = P.length / 3;
          P.push(X[i] - nx - ex, 0, Z[i] - nz - ez, X[i] + nx - ex, 0, Z[i] + nz - ez, X[i + 1] - nx + ex, 0, Z[i + 1] - nz + ez, X[i + 1] + nx + ex, 0, Z[i + 1] + nz + ez);
          I.push(k, k + 1, k + 2, k + 1, k + 3, k + 2);
        }
        void wayOf;
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
      g.setIndex(new THREE.Uint32BufferAttribute(I, 1));
      return g;
    };
    const sg = quads(() => true, (c, hw) => Math.max(hw, texel * 0.9));
    scene.add(new THREE.Mesh(sg, maxBlend(new THREE.Color(1, 0, 0))));
    const mg = quads((c) => c <= 3, (c, hw) => Math.max(hw * 1.5, texel * (c <= 1 ? 2.2 : 1.6)));
    scene.add(new THREE.Mesh(mg, maxBlend(new THREE.Color(1, 1, 0))));
    const prevRT = r.getRenderTarget();
    const prevClear = r.getClearColor(new THREE.Color()), prevAlpha = r.getClearAlpha();
    r.setRenderTarget(rt);
    r.setClearColor(0x000000, 0);
    r.clear();
    r.render(scene, cam);
    r.setRenderTarget(prevRT);
    r.setClearColor(prevClear, prevAlpha);
    pg.dispose(); sg.dispose(); mg.dispose();
    this.tex = rt.texture;
    this.uniforms.uStreetTex.value = rt.texture;
    this.uniforms.uStreetBounds.value.set(x0, z0, size, 1);
  }

  // ------------------------------------------------------------ streaming
  update(camera) {
    if (!this.ready) return;
    const h = Math.max(1, camera.position.y);
    const cx = camera.position.x, cz = camera.position.z;
    const RA = h < 1900 ? THREE.MathUtils.clamp(500 + h * 1.2, 700, 1900) : 0;
    const RB = h < 3800 ? THREE.MathUtils.clamp(2600 + h * 2.2, 3200, 9000) : 0; // map style takes over above this
    this.RA = RA; this.RB = RB;
    this.uniforms.uCamPos.value.set(cx, camera.position.y, cz);
    this.uniforms.uNearR.value = RB;
    this._stream(this.chunksA, this.segA, CA, RA, 3, (k) => this._buildA(k), cx, cz, this.xA);
    this._stream(this.chunksB, this.segB, CB, RB, 1, (k) => this._buildB(k), cx, cz);
    // markings only up close (they would shimmer further out)
    for (const [k, g] of this.chunksA) {
      const p = g.userData.paint;
      if (p) p.visible = g.userData.dist < 650;
      void k;
    }
  }

  _stream(map, index, size, R, budget, build, cx, cz, extra) {
    const keep = R > 0 ? R * 1.2 + size : -1; // R = 0: this tier is off, drop everything
    for (const [k, g] of map) {
      const d = this._chunkDist(k, size, cx, cz);
      g.userData.dist = d;
      if (d > keep) { this.group.remove(g); g.traverse((o) => o.geometry?.dispose()); map.delete(k); }
    }
    if (R <= 0) return;
    const ix0 = Math.floor((cx - R) / size), ix1 = Math.floor((cx + R) / size);
    const iz0 = Math.floor((cz - R) / size), iz1 = Math.floor((cz + R) / size);
    const todo = [];
    for (let ix = ix0; ix <= ix1; ix++) for (let iz = iz0; iz <= iz1; iz++) {
      const k = key2(ix, iz);
      if (map.has(k) || (!index.has(k) && !(extra && extra.has(k)))) continue;
      const d = this._chunkDist(k, size, cx, cz);
      if (d < R) todo.push([d, k]);
    }
    todo.sort((a, b) => a[0] - b[0]);
    for (let n = 0; n < Math.min(budget, todo.length); n++) {
      const k = todo[n][1];
      const g = build(k);
      g.userData.dist = todo[n][0];
      map.set(k, g);
      this.group.add(g);
    }
    this.pending = todo.length > budget;
  }

  _chunkDist(k, size, cx, cz) {
    const ix = Math.floor(k / 8192) - 4096, iz = (k % 8192) - 4096;
    const dx = Math.max(ix * size - cx, 0, cx - (ix + 1) * size);
    const dz = Math.max(iz * size - cz, 0, cz - (iz + 1) * size);
    return Math.hypot(dx, dz);
  }

  // label anchors for major named streets: a few points along each name
  streetLabelAnchors() {
    const { cls, name, start } = this.S;
    const names = this.hdr.names;
    const byName = new Map();
    for (let w = 0; w < this.hdr.W; w++) {
      if (name[w] < 0 || cls[w] > 3) continue;
      const len = this.cum[start[w + 1] - 1];
      if (len < 120) continue;
      let a = byName.get(name[w]);
      if (!a) byName.set(name[w], (a = []));
      a.push(w);
    }
    const out = [];
    for (const [ni, ways] of byName) {
      const placed = [];
      for (const w of ways.sort((a, b) => this.cum[start[b + 1] - 1] - this.cum[start[a + 1] - 1])) {
        const a = start[w], b = start[w + 1] - 1;
        const len = this.cum[b];
        for (let s = len / 2 % 900 + 60; s < len - 60; s += 900) {
          let i = a; while (i < b - 1 && this.cum[i + 1] < s) i++;
          const t = (s - this.cum[i]) / Math.max(0.01, this.cum[i + 1] - this.cum[i]);
          const x = this.X[i] + (this.X[i + 1] - this.X[i]) * t, z = this.Z[i] + (this.Z[i + 1] - this.Z[i]) * t;
          if (placed.some(([px, pz]) => Math.hypot(px - x, pz - z) < 700)) continue;
          placed.push([x, z]);
          const dx = this.X[i + 1] - this.X[i], dz = this.Z[i + 1] - this.Z[i], l = Math.hypot(dx, dz) || 1;
          out.push({ text: prettyStreet(names[ni]), x, z, dx: dx / l, dz: dz / l, cls: cls[w] });
        }
      }
    }
    return out;
  }
}

function prettyStreet(s) {
  return s.replace(/\bAvenue\b/, 'Ave').replace(/\bStreet\b/, 'St').replace(/\bBoulevard\b/, 'Blvd').replace(/\bParkway\b/, 'Pkwy')
    .replace(/\bExpressway\b/, 'Expy').replace(/\bRoad\b/, 'Rd').replace(/\bPlace\b/, 'Pl').replace(/\bDrive\b/, 'Dr')
    .replace(/\bEast\b/, 'E').replace(/\bWest\b/, 'W').replace(/\bNorth\b/, 'N').replace(/\bSouth\b/, 'S');
}
