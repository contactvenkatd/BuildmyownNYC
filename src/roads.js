// Roads: smoothed paths turned into paved ribbons with curbs, sidewalks and
// lane markings. Each road is 3 meshes (asphalt, concrete, paint) built once.
import * as THREE from 'three';

export const LANE_W = 3.6;
export function roadWidth(r) { return r.lanes * LANE_W + 1.2; }

export function sampleRoad(pts, spacing = 2) {
  if (pts.length < 2) return [];
  let raw;
  if (pts.length >= 3) {
    const curve = new THREE.CatmullRomCurve3(pts.map(([x, z]) => new THREE.Vector3(x, 0, z)), false, 'centripetal');
    const len = curve.getLength();
    raw = curve.getSpacedPoints(Math.max(2, Math.ceil(len / spacing))).map((v) => [v.x, v.z]);
  } else {
    const [a, b] = pts;
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const n = Math.max(1, Math.ceil(len / spacing));
    raw = [];
    for (let i = 0; i <= n; i++) raw.push([a[0] + ((b[0] - a[0]) * i) / n, a[1] + ((b[1] - a[1]) * i) / n]);
  }
  // cumulative distance + normals
  const out = [];
  let s = 0;
  for (let i = 0; i < raw.length; i++) {
    if (i > 0) s += Math.hypot(raw[i][0] - raw[i - 1][0], raw[i][1] - raw[i - 1][1]);
    const a = raw[Math.max(0, i - 1)], b = raw[Math.min(raw.length - 1, i + 1)];
    let tx = b[0] - a[0], tz = b[1] - a[1];
    const l = Math.hypot(tx, tz) || 1;
    tx /= l; tz /= l;
    out.push({ x: raw[i][0], z: raw[i][1], s, nx: -tz, nz: tx });
  }
  return out;
}

class GeoBuilder {
  constructor(colors = false) { this.pos = []; this.nrm = []; this.col = colors ? [] : null; this.idx = []; }
  quad(a, b, c, d, n, color) {
    const base = this.pos.length / 3;
    for (const v of [a, b, c, d]) { this.pos.push(...v); this.nrm.push(...n); if (this.col) this.col.push(...color); }
    this.idx.push(base, base + 2, base + 1, base + 1, base + 2, base + 3);
  }
  build() {
    if (!this.pos.length) return null;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nrm, 3));
    if (this.col) g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    g.setIndex(this.idx);
    g.computeBoundingSphere();
    return g;
  }
}

const UPN = [0, 1, 0];
const WHITE = new THREE.Color(0xe8e8e2).convertSRGBToLinear().toArray();
const YELLOW = new THREE.Color(0xe0b12a).convertSRGBToLinear().toArray();

// ribbon between lateral offsets o0..o1 at height y
function ribbon(gb, S, o0, o1, y, filter, color) {
  for (let i = 0; i < S.length - 1; i++) {
    const A = S[i], B = S[i + 1];
    if (filter && !filter((A.s + B.s) / 2)) continue;
    // ensure the quad winds with +Y normal: left (o1) / right (o0)
    gb.quad(
      [A.x + A.nx * o1, y, A.z + A.nz * o1],
      [A.x + A.nx * o0, y, A.z + A.nz * o0],
      [B.x + B.nx * o1, y, B.z + B.nz * o1],
      [B.x + B.nx * o0, y, B.z + B.nz * o0],
      UPN, color
    );
  }
}

// vertical face along offset o from y0 to y1, facing direction sign
function wallStrip(gb, S, o, y0, y1, facing) {
  for (let i = 0; i < S.length - 1; i++) {
    const A = S[i], B = S[i + 1];
    const n = [A.nx * facing, 0, A.nz * facing];
    const a0 = [A.x + A.nx * o, y0, A.z + A.nz * o], a1 = [A.x + A.nx * o, y1, A.z + A.nz * o];
    const b0 = [B.x + B.nx * o, y0, B.z + B.nz * o], b1 = [B.x + B.nx * o, y1, B.z + B.nz * o];
    if (facing > 0) gb.quad(b1, b0, a1, a0, n);
    else gb.quad(a1, a0, b1, b0, n);
  }
}

export function buildRoadMeshes(road, mats) {
  const S = sampleRoad(road.pts, 2);
  const group = new THREE.Group();
  if (S.length < 2) return { group, samples: S };
  const W = roadWidth(road);
  const hw = W / 2;
  const y = 0.04 + (road.id % 7) * 0.004;

  const asphalt = new GeoBuilder();
  ribbon(asphalt, S, -hw, hw, y);

  const conc = new GeoBuilder();
  if (road.sidewalk) {
    const sw = 2.8, ch = 0.16;
    for (const side of [-1, 1]) {
      const a = side * hw, b = side * (hw + sw);
      ribbon(conc, S, Math.min(a, b), Math.max(a, b), y + ch);
      wallStrip(conc, S, a, 0, y + ch, -side);
      wallStrip(conc, S, b, -0.2, y + ch, side);
    }
  }

  const paint = new GeoBuilder(true);
  const my = y + 0.012;
  ribbon(paint, S, -0.23, -0.11, my, null, YELLOW);
  ribbon(paint, S, 0.11, 0.23, my, null, YELLOW);
  ribbon(paint, S, -hw + 0.3, -hw + 0.45, my, null, WHITE);
  ribbon(paint, S, hw - 0.45, hw - 0.3, my, null, WHITE);
  if (road.lanes >= 4) {
    const dash = (s) => s % 12 < 3;
    for (const sgn of [-1, 1]) {
      const o = sgn * LANE_W;
      ribbon(paint, S, o - 0.065, o + 0.065, my, dash, WHITE);
    }
  }

  const mk = (gb, mat, shadow) => {
    const g = gb.build();
    if (!g) return;
    const m = new THREE.Mesh(g, mat);
    m.receiveShadow = true;
    m.castShadow = shadow;
    m.matrixAutoUpdate = false;
    group.add(m);
  };
  mk(asphalt, mats.roadAsphalt, false);
  mk(conc, mats.concreteLight, false);
  mk(paint, mats.paint, false);
  return { group, samples: S };
}

export function roadValid(road, terrain) {
  const S = sampleRoad(road.pts, 4);
  if (S.length < 2) return false;
  const hw = roadWidth(road) / 2;
  for (const s of S) {
    if (!terrain.isLand(s.x, s.z)) return false;
    if (!terrain.isLand(s.x + s.nx * hw, s.z + s.nz * hw)) return false;
    if (!terrain.isLand(s.x - s.nx * hw, s.z - s.nz * hw)) return false;
  }
  return true;
}

export function distToRoad(samples, x, z) {
  let best = Infinity;
  for (let i = 0; i < samples.length - 1; i++) {
    const A = samples[i], B = samples[i + 1];
    const dx = B.x - A.x, dz = B.z - A.z;
    const l2 = dx * dx + dz * dz || 1e-9;
    let t = ((x - A.x) * dx + (z - A.z) * dz) / l2;
    t = Math.max(0, Math.min(1, t));
    best = Math.min(best, Math.hypot(x - (A.x + t * dx), z - (A.z + t * dz)));
  }
  return best;
}
