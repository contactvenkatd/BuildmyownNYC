// Piece definitions and their procedural decomposition into instanced
// primitives. A primitive = { g: geometryKey, m: materialKey, lod, mat: Matrix4 }
// expressed in the piece's local frame (origin at base centre, yaw = 0).
//
// LOD levels: 0 = always drawn, 1 = medium detail (< ~1km), 2 = fine detail (< ~400m)
import * as THREE from 'three';
import { MATERIAL_INFO } from './materials.js';
import { RIVERBED_Y } from './terrain.js';

export const TOOL_DEFS = {
  foundation: { label: 'Foundation', key: '1', w: 12, h: 1.2, d: 12, mat: 'concrete', water: true, hint: 'Concrete pad. Can be sunk into the river as a pier footing.' },
  slab: { label: 'Floor Slab', key: '2', w: 8, h: 0.3, d: 8, mat: 'concrete', hint: 'Horizontal slab. Rest it on walls, columns or beams.' },
  wall: { label: 'Wall', key: '3', w: 6, h: 3.5, d: 0.3, mat: 'brick', windows: true, hint: 'Vertical wall panel, optional punched windows.' },
  column: { label: 'Column', key: '4', w: 0.5, h: 4, d: 0.5, mat: 'steel', water: true, hint: 'Steel becomes a wide-flange H column. Can stand in the river.' },
  beam: { label: 'Beam', key: '5', w: 8, h: 0.6, d: 0.3, mat: 'steel', hint: 'Horizontal member. Span it across two supports.' },
  building: { label: 'Building', key: '6', w: 24, d: 20, floors: 12, floorH: 3.6, mat: 'glass', hint: 'Parametric building with floors, facade and window grid.' },
};

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _e = new THREE.Euler();
const UP = new THREE.Vector3(0, 1, 0);

function box(out, m, cx, y0, cz, sx, sy, sz, lod = 0, g = 'box', yaw = 0) {
  if (sx <= 0 || sy <= 0 || sz <= 0) return;
  _q.setFromAxisAngle(UP, yaw);
  out.push({ g, m, lod, mat: new THREE.Matrix4().compose(_p.set(cx, y0, cz), _q, _s.set(sx, sy, sz)) });
}

// cylinder/segment between two points
const _d = new THREE.Vector3();
function seg(out, m, a, b, dia, lod = 0, g = 'cyl') {
  _d.subVectors(b, a);
  const len = _d.length();
  if (len < 1e-4) return;
  _q.setFromUnitVectors(UP, _d.multiplyScalar(1 / len));
  out.push({ g, m, lod, mat: new THREE.Matrix4().compose(_p.copy(a), _q, _s.set(dia, len, dia)) });
}
const V = (x, y, z) => new THREE.Vector3(x, y, z);

// ---------------------------------------------------------------- elements
function rebarPrims(out, w, h, d) {
  const dia = 0.016, inset = 0.04;
  const colLike = h > 2.2 * Math.max(w, d);
  const beamLike = w > 3 * Math.max(h, d);
  const rod = (a, b) => seg(out, 'rebar', a, b, dia, 2);
  if (colLike) {
    const nx = Math.max(2, Math.ceil((w - 2 * inset) / 0.15) + 1);
    const nz = Math.max(2, Math.ceil((d - 2 * inset) / 0.15) + 1);
    const xs = (i) => -w / 2 + inset + ((w - 2 * inset) * i) / (nx - 1);
    const zs = (i) => -d / 2 + inset + ((d - 2 * inset) * i) / (nz - 1);
    for (let i = 0; i < nx; i++) for (let j = 0; j < nz; j++) {
      if (i > 0 && i < nx - 1 && j > 0 && j < nz - 1) continue;
      rod(V(xs(i), 0, zs(j)), V(xs(i), h, zs(j)));
    }
    const ns = Math.min(400, Math.floor(h / 0.2));
    const x0 = -w / 2 + inset, x1 = w / 2 - inset, z0 = -d / 2 + inset, z1 = d / 2 - inset;
    for (let k = 1; k <= ns; k++) {
      const y = (k * h) / (ns + 1);
      rod(V(x0, y, z0), V(x1, y, z0)); rod(V(x0, y, z1), V(x1, y, z1));
      rod(V(x0, y, z0), V(x0, y, z1)); rod(V(x1, y, z0), V(x1, y, z1));
    }
    return;
  }
  if (beamLike) {
    const y0 = inset, y1 = h - inset, z0 = -d / 2 + inset, z1 = d / 2 - inset;
    for (const y of [y0, y1]) for (const z of [z0, 0, z1]) rod(V(-w / 2, y, z), V(w / 2, y, z));
    const ns = Math.min(400, Math.floor(w / 0.2));
    for (let k = 1; k <= ns; k++) {
      const x = -w / 2 + (k * w) / (ns + 1);
      rod(V(x, y0, z0), V(x, y1, z0)); rod(V(x, y0, z1), V(x, y1, z1));
      rod(V(x, y0, z0), V(x, y0, z1)); rod(V(x, y1, z0), V(x, y1, z1));
    }
    return;
  }
  // mesh: two families of bars across the two large dimensions
  const dims = [w, h, d];
  const thin = dims.indexOf(Math.min(w, h, d));
  const [a, b] = [0, 1, 2].filter((i) => i !== thin);
  let s = 0.2;
  const est = (dims[a] / s) * (dims[b] / s) * 0;
  const count = () => (dims[a] / s + dims[b] / s) * (dims[thin] > 0.25 ? 2 : 1);
  while (count() > 1500) s *= 1.25;
  void est;
  const layers = dims[thin] > 0.25 ? [inset, dims[thin] - inset] : [dims[thin] / 2];
  const toLocal = (ca, cb, ct) => {
    const c = [0, 0, 0];
    c[a] = ca; c[b] = cb; c[thin] = ct;
    // convert from [0..dim] box space to local (x,z centred, y from 0)
    return V(c[0] - w / 2, c[1], c[2] - d / 2);
  };
  for (const t of layers) {
    for (let cb = inset; cb <= dims[b] - inset + 1e-6; cb += s) rod(toLocal(0, cb, t), toLocal(dims[a], cb, t));
    for (let ca = inset; ca <= dims[a] - inset + 1e-6; ca += s) rod(toLocal(ca, 0, t), toLocal(ca, dims[b], t));
  }
}

function glassPrims(out, w, h, d) {
  const dims = [w, h, d];
  const thin = dims.indexOf(Math.min(w, h, d));
  const [a, b] = [0, 1, 2].filter((i) => i !== thin);
  const bar = 0.07;
  // glass pane, slightly inset
  const gd = [w, h, d];
  gd[thin] = Math.max(0.02, dims[thin] * 0.35);
  box(out, 'glass', 0, thin === 1 ? (h - gd[1]) / 2 : 0, 0, gd[0], gd[1], gd[2], 0);
  // mullion grid
  const spacingFor = (axis) => (axis === 1 ? 3.5 : 1.5);
  const frame = (axisAlong, axisAcross, pos) => {
    const sz = [0, 0, 0];
    sz[axisAlong] = dims[axisAlong];
    sz[axisAcross] = bar;
    sz[thin] = dims[thin] + 0.04;
    const c = [0, 0, 0];
    c[axisAcross] = pos;
    // local centre: x,z centred; y from base
    const cx = axisAcross === 0 ? pos - w / 2 : 0;
    const cz = axisAcross === 2 ? pos - d / 2 : 0;
    let y0 = 0;
    if (axisAcross === 1) y0 = Math.min(Math.max(pos - bar / 2, 0), h - bar);
    if (thin === 1) y0 = -0.02;
    if (thin === 1 && axisAcross === 1) y0 = -0.02;
    box(out, 'frame', cx, y0, cz, sz[0], thin === 1 ? h + 0.04 : sz[1], sz[2], 1);
  };
  for (const [along, across] of [[a, b], [b, a]]) {
    const L = dims[across];
    const n = Math.max(1, Math.round(L / spacingFor(across)));
    for (let i = 0; i <= n; i++) {
      let pos = (L * i) / n;
      pos = Math.min(Math.max(pos, bar / 2), L - bar / 2);
      frame(along, across, pos);
    }
  }
}

// punched windows on a face. face: +1/-1 normal along local Z (for walls), width along X
function windowRow(out, cx, cz, yaw, faceLen, y0, ww, wh, n, detail = true) {
  // positions along the face (local X of the face), face plane at given centre
  const cs = Math.cos(yaw), sn = Math.sin(yaw);
  const spacing = faceLen / n;
  for (let i = 0; i < n; i++) {
    const t = -faceLen / 2 + spacing * (i + 0.5);
    const x = cx + t * cs, z = cz - t * sn;
    // glass (slightly proud), frame bars (fine LOD), sill
    const nx = sn, nz = cs; // outward normal for this face orientation
    box(out, 'windowGlass', x + nx * 0.015, y0, z + nz * 0.015, ww, wh, 0.05, 1, 'box', yaw);
    if (detail) {
      const fb = 0.07;
      const ox = nx * 0.045, oz = nz * 0.045;
      box(out, 'frame', x + ox, y0 - fb, z + oz, ww + 2 * fb, fb, 0.06, 2, 'box', yaw);
      box(out, 'frame', x + ox, y0 + wh, z + oz, ww + 2 * fb, fb, 0.06, 2, 'box', yaw);
      const sx = (ww / 2 + fb / 2);
      box(out, 'frame', x + ox - sx * cs, y0, z + oz + sx * sn, fb, wh, 0.06, 2, 'box', yaw);
      box(out, 'frame', x + ox + sx * cs, y0, z + oz - sx * sn, fb, wh, 0.06, 2, 'box', yaw);
      box(out, 'frame', x + ox, y0, z + oz, 0.035, wh, 0.05, 2, 'box', yaw); // centre mullion
      box(out, 'concreteLight', x + nx * 0.06, y0 - fb - 0.08, z + nz * 0.06, ww + 0.3, 0.08, 0.14, 2, 'box', yaw);
    }
  }
}

function elementPrims(out, p) {
  const { w, h, d } = p;
  const mat = p.mat;
  const colLike = h > 2.2 * Math.max(w, d);
  const beamLike = w > 3 * Math.max(h, d);
  if (mat === 'rebar') return rebarPrims(out, w, h, d);
  if (mat === 'glass') return glassPrims(out, w, h, d);
  if (mat === 'steel' && colLike) {
    box(out, 'steel', 0, 0, 0, w, h, d, 0, 'ibeamY');
    box(out, 'steelDark', 0, 0, 0, w * 1.5, 0.04, d * 1.5, 2);
    return;
  }
  if (mat === 'steel' && beamLike) {
    box(out, 'steel', 0, 0, 0, w, h, d, 0, 'ibeamX');
    return;
  }
  box(out, mat, 0, 0, 0, w, h, d, 0);
  if (p.type === 'wall' && p.windows && mat !== 'asphalt' && h >= 2.4 && w >= 1.6 && d < Math.min(w, h)) {
    const storeys = Math.max(1, Math.floor(h / 3.0));
    const sh = h / storeys;
    const n = Math.floor((w - 0.4) / 2.2);
    if (n >= 1) {
      const ww = Math.min(1.4, w / n - 0.7);
      const wh = Math.min(1.9, sh - 1.1);
      for (let s = 0; s < storeys; s++) {
        const y0 = s * sh + sh * 0.3;
        windowRow(out, 0, d / 2, 0, w, y0, ww, wh, n);
        windowRow(out, 0, -d / 2, Math.PI, w, y0, ww, wh, n);
      }
    }
  }
  if (mat === 'asphalt' && h <= 0.8 && w >= 5 && d >= 8) {
    // parking stall striping
    const n = Math.floor(w / 2.7);
    for (let i = 0; i <= n; i++) {
      const x = -w / 2 + (w - n * 2.7) / 2 + i * 2.7;
      box(out, 'paintWhite', x, h, -d / 2 + 0.3 + 2.5, 0.12, 0.012, 5, 2);
      if (d >= 16) box(out, 'paintWhite', x, h, d / 2 - 0.3 - 2.5, 0.12, 0.012, 5, 2);
    }
  }
}

// ---------------------------------------------------------------- building
function buildingPrims(all, p) {
  const out = [];
  buildingDetail(out, p);
  for (const pr of out) if (pr.lod === 0) pr.lod = 3;
  all.push(...out);
  // map-scale massing: one box + light roof cap
  const H = p.floors * p.floorH;
  const mass = p.mat === 'glass' || p.mat === 'steel' ? 'massGlass' : ['brick', 'concrete', 'wood'].includes(p.mat) ? p.mat : 'concrete';
  box(all, mass, 0, 0, 0, p.w, H, p.d, 4);
  box(all, 'concreteLight', 0, H, 0, p.w, 1.0, p.d, 4);
}

function buildingDetail(out, p) {
  const { w, d } = p;
  const F = p.floors, fh = p.floorH;
  const H = F * fh;
  const facade = p.mat;
  box(out, 'concrete', 0, 0, 0, w + 0.6, 0.45, d + 0.6, 0);
  if (facade === 'glass' || facade === 'steel') {
    box(out, 'glass', 0, 0.45, 0, w - 0.1, H - 0.45, d - 0.1, 0);
    box(out, 'concrete', 0, 0.45, 0, w * 0.38, H - 0.45, d * 0.38, 0);
    for (let i = 1; i < F; i++) {
      box(out, facade === 'steel' ? 'steelDark' : 'concreteLight', 0, i * fh - 0.45, 0, w + 0.08, 0.45, d + 0.08, 0);
    }
    if (facade === 'steel') {
      const cols = (len) => Math.max(1, Math.round(len / 6));
      for (const [len, fixed, alongX] of [[w, d / 2, true], [w, -d / 2, true], [d, w / 2, false], [d, -w / 2, false]]) {
        const n = cols(len);
        for (let i = 0; i <= n; i++) {
          const t = -len / 2 + (len * i) / n;
          const x = alongX ? t : fixed, z = alongX ? fixed : t;
          box(out, 'steel', x, 0.45, z, 0.7, H - 0.45, 0.7, 0, 'ibeamY', alongX ? 0 : Math.PI / 2);
        }
      }
    }
    // vertical mullions
    const mull = (len, fixed, alongX) => {
      const n = Math.max(1, Math.round(len / 1.5));
      for (let i = 1; i < n; i++) {
        const t = -len / 2 + (len * i) / n;
        if (alongX) box(out, 'frame', t, 0.45, fixed, 0.07, H - 0.45, 0.16, 1);
        else box(out, 'frame', fixed, 0.45, t, 0.16, H - 0.45, 0.07, 1);
      }
    };
    mull(w, d / 2, true); mull(w, -d / 2, true); mull(d, w / 2, false); mull(d, -w / 2, false);
  } else {
    // Punched-window facade built from a few large elements instead of
    // per-window geometry: dark glazing core + wall piers + spandrel bands.
    const wallMat = ['brick', 'concrete', 'wood'].includes(facade) ? facade : 'concrete';
    const rec = 0.3; // window recess depth
    box(out, 'windowGlass', 0, 0.45, 0, w - 2 * rec + 0.04, H - 0.45, d - 2 * rec + 0.04, 0);
    const wh = Math.min(2.1, fh - 1.3), sill = 0.95;
    const gH = Math.min(fh - 0.7, fh * 0.72); // tall ground-floor storefront
    // spandrels: solid bands between window heads and the next sill
    box(out, wallMat, 0, 0.45, 0, w, 0.55 - 0.45 + 0.05, d, 0);
    box(out, wallMat, 0, 0.6 + gH, 0, w, fh + sill - (0.6 + gH), d, 0);
    for (let f = 1; f < F; f++) {
      const y0 = f * fh + sill + wh;
      const y1 = Math.min(H, (f + 1) * fh + sill);
      if (y1 > y0) box(out, wallMat, 0, y0, 0, w, y1 - y0, d, 0);
      box(out, 'concreteLight', 0, f * fh + sill - 0.1, 0, w + 0.12, 0.1, d + 0.12, 1); // sill band
    }
    // piers + mullions on each face
    const pw = wallMat === 'brick' ? 0.95 : 0.75;
    for (const [len, sx, sz] of [[w, 0, 1], [w, 0, -1], [d, 1, 0], [d, -1, 0]]) {
      let n = Math.max(1, Math.round((len - pw) / 2.7));
      const pitch = (len - pw) / n;
      for (let k = 0; k <= n; k++) {
        const t = -len / 2 + pw / 2 + k * pitch;
        if (sz) box(out, wallMat, t, 0.45, sz * (d / 2 - rec / 2), pw, H - 0.45, rec, 0);
        else box(out, wallMat, sx * (w / 2 - rec / 2), 0.45, t, rec, H - 0.45, pw, 0);
        if (k < n) {
          const m = t + pitch / 2;
          if (sz) box(out, 'frame', m, 0.45, sz * (d / 2 - rec + 0.03), 0.07, H - 0.45, 0.06, 2);
          else box(out, 'frame', sx * (w / 2 - rec + 0.03), 0.45, m, 0.06, H - 0.45, 0.07, 2);
        }
      }
    }
  }
  // roof: parapet, penthouse, plant
  const pt = 0.3, ph = 1.1;
  box(out, 'concreteLight', 0, H, d / 2 - pt / 2, w, ph, pt, 0);
  box(out, 'concreteLight', 0, H, -d / 2 + pt / 2, w, ph, pt, 0);
  box(out, 'concreteLight', w / 2 - pt / 2, H, 0, pt, ph, d - 2 * pt, 0);
  box(out, 'concreteLight', -w / 2 + pt / 2, H, 0, pt, ph, d - 2 * pt, 0);
  box(out, 'concrete', w * 0.08, H, -d * 0.05, w * 0.34, Math.min(5, 2 + F * 0.1), d * 0.34, 0);
  box(out, 'steelDark', -w * 0.25, H, d * 0.22, Math.min(3, w * 0.12), 1.6, Math.min(4, d * 0.15), 2);
  box(out, 'steelDark', -w * 0.25, H, -d * 0.2, Math.min(3, w * 0.12), 1.6, Math.min(4, d * 0.15), 2);
  if (F >= 30) box(out, 'steel', w * 0.08, H, -d * 0.05, 0.6, Math.min(40, F * 0.6), 0.6, 1, 'cylHi');
}

// ---------------------------------------------------------------- bridges
function deckPrims(out, L, d, depth, y0, mat, lanes, x0 = 0) {
  const top = y0 + depth;
  if (mat === 'concrete') {
    box(out, 'concrete', x0, y0, 0, L, depth - 0.3, d * 0.62, 0);
  } else {
    const n = d > 14 ? 4 : 3;
    for (let i = 0; i < n; i++) {
      const z = -d * 0.36 + (d * 0.72 * i) / (n - 1);
      box(out, 'steel', x0, y0, z, L, depth - 0.3, 0.7, 0, 'ibeamX');
    }
  }
  box(out, 'concrete', x0, top - 0.3, 0, L, 0.3, d, 0);
  box(out, 'asphalt', x0, top, 0, L, 0.04, d - 1.0, 0);
  box(out, 'concreteLight', x0, top, d / 2 - 0.2, L, 0.9, 0.4, 0);
  box(out, 'concreteLight', x0, top, -d / 2 + 0.2, L, 0.9, 0.4, 0);
  // markings
  const my = top + 0.04;
  box(out, 'paintYellow', x0, my, 0.17, L, 0.01, 0.12, 1);
  box(out, 'paintYellow', x0, my, -0.17, L, 0.01, 0.12, 1);
  box(out, 'paintWhite', x0, my, d / 2 - 0.85, L, 0.01, 0.15, 1);
  box(out, 'paintWhite', x0, my, -d / 2 + 0.85, L, 0.01, 0.15, 1);
  if (lanes >= 4) {
    for (let x = -L / 2 + 2; x < L / 2 - 3; x += 12) {
      box(out, 'paintWhite', x0 + x + 1.5, my, 3.6, 3, 0.01, 0.13, 2);
      box(out, 'paintWhite', x0 + x + 1.5, my, -3.6, 3, 0.01, 0.13, 2);
    }
  }
  // street lights
  let side = 1;
  for (let x = -L / 2 + 10; x < L / 2 - 5; x += 32) {
    const z = side * (d / 2 - 0.2);
    box(out, 'steelDark', x0 + x, top + 0.9, z, 0.18, 8.5, 0.18, 1, 'cyl');
    box(out, 'steelDark', x0 + x, top + 9.2, z - side * 1.0, 0.12, 0.12, 2.0, 2);
    box(out, 'lamp', x0 + x, top + 9.05, z - side * 1.8, 0.35, 0.15, 0.7, 2);
    side = -side;
  }
}

function pierPrims(out, p) {
  const { w, h, d } = p;
  const capH = Math.min(1.4, h * 0.3);
  box(out, p.mat === 'steel' ? 'steel' : 'concrete', 0, 0, 0, w * 0.8, h - capH, d * 0.72, 0);
  box(out, 'concrete', 0, h - capH, 0, w, capH, d, 0);
}

function abutmentPrims(out, p) {
  const { w, h, d } = p;
  box(out, 'concrete', 0, 0, 0, w, h, d, 0, 'wedge');
  box(out, 'asphalt', 0, 0, 0, w, h + 0.04, d - 1.0, 0, 'wedge');
  box(out, 'concreteLight', 0, 0, d / 2 - 0.2, w, h + 0.9, 0.4, 0, 'wedge');
  box(out, 'concreteLight', 0, 0, -d / 2 + 0.2, w, h + 0.9, 0.4, 0, 'wedge');
}

function suspensionPrims(out, p) {
  const L = p.w, d = p.deckW, depth = 2.6;
  const deckTop = p.deckTop - p.y; // local (piece base is the riverbed)
  deckPrims(out, L, d, depth, deckTop - depth, 'steel', p.lanes);
  const M = L * (p.mainFrac ?? 0.6);
  const towerH = deckTop + Math.max(30, M * 0.11);
  const legZ = d / 2 + 1.8;
  const legMat = p.mat === 'steel' ? 'steel' : 'concrete';
  const waterLocal = -3 - p.y;
  for (const tx of [-M / 2, M / 2]) {
    box(out, 'concrete', tx, 0, 0, 14, waterLocal + 2.5, 2 * legZ + 10, 0);
    for (const z of [-legZ, legZ]) box(out, legMat, tx, waterLocal + 2.5, z, 4, towerH - waterLocal - 2.5, 4, 0);
    for (const y of [deckTop - depth - 2.5, deckTop + (towerH - deckTop) * 0.55, towerH - 4]) {
      box(out, legMat, tx, y, 0, 3.2, 3, 2 * legZ + 4, 0);
    }
  }
  // cables
  const sag = M / 10;
  const cableY = (x) => {
    const ax = Math.abs(x);
    if (ax <= M / 2) return towerH - 1 - sag * (1 - (2 * x / M) ** 2);
    const t = (ax - M / 2) / (L / 2 - M / 2); // 0 at tower -> 1 at anchorage
    const yA = deckTop + 1.5;
    return (towerH - 1) * (1 - t) + yA * t - Math.sin(t * Math.PI) * sag * 0.08;
  };
  for (const z of [-legZ, legZ]) {
    const N = 80;
    let prev = V(-L / 2, cableY(-L / 2), z);
    for (let i = 1; i <= N; i++) {
      const x = -L / 2 + (L * i) / N;
      const cur = V(x, cableY(x), z);
      seg(out, 'cable', prev, cur, 0.9, 0);
      prev = cur;
    }
    for (let x = -L / 2 + 12; x < L / 2 - 6; x += 12) {
      if (Math.abs(Math.abs(x) - M / 2) < 4) continue;
      const yc = cableY(x);
      if (yc - deckTop < 1.5) continue;
      seg(out, 'cable', V(x, deckTop + 0.9, z), V(x, yc, z), 0.12, 1);
    }
  }
  // barrier walls where the deck ends over open water
  if (!p.landA) box(out, 'concreteLight', -L / 2 + 0.3, deckTop, 0, 0.6, 1.3, d, 0);
  if (!p.landB) box(out, 'concreteLight', L / 2 - 0.3, deckTop, 0, 0.6, 1.3, d, 0);
  // anchorages
  for (const [sx, onLand] of [[-1, p.landA], [1, p.landB]]) {
    const base = onLand ? -p.y : 0;
    box(out, 'concrete', sx * (L / 2 - 9), base, 0, 18, deckTop - depth - base, d + 10, 0);
  }
}

// ---------------------------------------------------------------- public
export function generatePrims(p) {
  const out = [];
  switch (p.type) {
    case 'building': buildingPrims(out, p); break;
    case 'pier': pierPrims(out, p); break;
    case 'deck': deckPrims(out, p.w, p.d, p.h, 0, p.mat, p.lanes); break;
    case 'abutment': abutmentPrims(out, p); break;
    case 'suspension': suspensionPrims(out, p); break;
    default: elementPrims(out, p);
  }
  return out;
}

const FILL = { rebar: 0.06, glass: 0.35 };
export function pieceMass(p) {
  const dens = MATERIAL_INFO[p.mat]?.density ?? 2;
  let fill = FILL[p.mat] ?? 1;
  if (p.type === 'building') fill = 0.22;
  if (p.mat === 'steel' && p.type !== 'building') fill = 0.3;
  return p.w * p.h * p.d * dens * fill + 0.01;
}

export function pieceMatrix(p, target = new THREE.Matrix4()) {
  _q.setFromEuler(_e.set(0, p.yaw, 0));
  return target.compose(_p.set(p.x, p.y, p.z), _q, _s.set(1, 1, 1));
}

export function waterCapable(p) {
  return TOOL_DEFS[p.type]?.water || p.type === 'pier';
}

export { RIVERBED_Y };
