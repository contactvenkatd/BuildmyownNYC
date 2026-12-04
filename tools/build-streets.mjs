// Builds the pre-placed street network (and park outlines) from an
// OpenStreetMap extract of New York City.
//
//   node --max-old-space-size=8192 tools/build-streets.mjs <NewYork.osm.pbf> [outDir]
//
// Source extract: https://download.bbbike.org/osm/bbbike/NewYork/
// Data © OpenStreetMap contributors, ODbL 1.0.
//
// Output: public/data/nyc-streets.bin (+ .json header). Coordinates are world
// metres (see src/geo.js) stored as Int32 decimetres.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { ll, isLand } from '../src/geo.js';

const require = createRequire(import.meta.url);
const parseOSM = require('osm-pbf-parser');
const through = require('through2');

const [, , pbf, outDirArg] = process.argv;
if (!pbf) { console.error('usage: build-streets.mjs <file.osm.pbf> [outDir]'); process.exit(1); }
const outDir = outDirArg || path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'public', 'data');

// class ids: 0 motorway, 1 trunk, 2 primary, 3 secondary, 4 tertiary, 5 local street, 6 ramp/link
const CLASS = {
  motorway: 0, trunk: 1, primary: 2, secondary: 3, tertiary: 4,
  residential: 5, unclassified: 5, living_street: 5,
  motorway_link: 6, trunk_link: 6, primary_link: 6, secondary_link: 6, tertiary_link: 6,
};
const DEFAULT_W = [22, 18, 18, 14, 12, 9, 7];

function scan(onItem) {
  return new Promise((resolve, reject) => {
    fs.createReadStream(pbf)
      .pipe(parseOSM())
      .pipe(through.obj((items, enc, next) => { for (const it of items) onItem(it); next(); }))
      .on('finish', resolve)
      .on('error', reject);
  });
}

const yes = (v) => v !== undefined && v !== 'no' && v !== '0';
const t0 = Date.now();
const log = (...a) => console.log(`[${((Date.now() - t0) / 1000).toFixed(0)}s]`, ...a);

// ---- pass 1: park multipolygon relations -> outer way ids
const parkRelWays = new Map(); // wayId -> relId
const parkRels = new Map(); // relId -> [wayIds]
await scan((it) => {
  if (it.type !== 'relation') return;
  const t = it.tags || {};
  if (t.type === 'multipolygon' && (t.leisure === 'park' || t.leisure === 'nature_reserve')) {
    const outers = it.members.filter((m) => m.type === 'way' && (m.role === 'outer' || m.role === '')).map((m) => m.ref);
    parkRels.set(it.id, outers);
    for (const w of outers) parkRelWays.set(w, it.id);
  }
});
log('park relations', parkRels.size);

// ---- pass 2: ways
const roads = [];
const parkWays = new Map(); // wayId -> refs
const needed = new Set();
await scan((it) => {
  if (it.type !== 'way') return;
  const t = it.tags || {};
  if (parkRelWays.has(it.id) || ((t.leisure === 'park' || t.leisure === 'nature_reserve') && it.refs[0] === it.refs[it.refs.length - 1])) {
    parkWays.set(it.id, it.refs);
    for (const r of it.refs) needed.add(r);
  }
  const cls = CLASS[t.highway];
  if (cls === undefined) return;
  if (yes(t.tunnel) || t.area === 'yes' || yes(t.covered)) return;
  if (yes(t.bridge) && (cls <= 1 || cls === 6)) return; // elevated expressways/ramps
  const lanes = parseInt(t.lanes, 10);
  let width = DEFAULT_W[cls];
  if (lanes > 0 && cls !== 6) width = Math.min(30, Math.max(6.5, lanes * 3.3 + 1.5));
  const oneway = t.oneway === 'yes' || t.oneway === '-1' || t.oneway === 'true' || t.junction === 'roundabout';
  roads.push({ cls, width, oneway, name: cls <= 4 ? t.name || null : null, refs: it.refs });
  for (const r of it.refs) needed.add(r);
});
log('roads', roads.length, 'park ways', parkWays.size, 'nodes needed', needed.size);

// ---- pass 3: node coordinates
const nodeX = new Map();
await scan((it) => {
  if (it.type !== 'node' || !needed.has(it.id)) return;
  nodeX.set(it.id, ll(it.lat, it.lon));
});
log('nodes resolved', nodeX.size);

// ---- roads: split at water, count intersections, simplify
const usage = new Map();
const runs = [];
for (const r of roads) {
  let cur = [];
  const flush = () => { if (cur.length >= 2) runs.push({ ...r, ids: cur }); cur = []; };
  for (let i = 0; i < r.refs.length; i++) {
    const id = r.refs[i];
    const p = nodeX.get(id);
    if (!p) { flush(); continue; }
    if (cur.length) {
      const q = nodeX.get(cur[cur.length - 1]);
      if (!isLand((p[0] + q[0]) / 2, (p[1] + q[1]) / 2) || !isLand(p[0], p[1])) { flush(); if (!isLand(p[0], p[1])) continue; }
    } else if (!isLand(p[0], p[1])) continue;
    cur.push(id);
  }
  flush();
}
for (const r of runs) {
  r.ids.forEach((id, i) => {
    const interior = i > 0 && i < r.ids.length - 1;
    usage.set(id, (usage.get(id) || 0) + (interior ? 2 : 1));
  });
}
const isX = (id) => (usage.get(id) || 0) >= 3; // a node shared by 2+ streets (or a T)

function dp(pts, eps) {
  if (pts.length <= 2) return pts;
  const keep = new Uint8Array(pts.length); keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    const [ax, az] = pts[a], [bx, bz] = pts[b];
    const dx = bx - ax, dz = bz - az, L2 = dx * dx + dz * dz || 1e-9;
    let best = -1, bd = 0;
    for (let i = a + 1; i < b; i++) {
      const t = Math.max(0, Math.min(1, ((pts[i][0] - ax) * dx + (pts[i][1] - az) * dz) / L2));
      const d = Math.hypot(pts[i][0] - (ax + t * dx), pts[i][1] - (az + t * dz));
      if (d > bd) { bd = d; best = i; }
    }
    if (bd > eps) { keep[best] = 1; stack.push([a, best], [best, b]); }
  }
  return pts.filter((_, i) => keep[i]);
}

const xRadius = new Map(); // intersection node -> max half width of roads meeting
const outWays = [];
for (const r of runs) {
  // simplify between intersection nodes so junctions stay exact
  const pts = [];
  let seg = [];
  r.ids.forEach((id, i) => {
    seg.push(nodeX.get(id));
    if (isX(id)) xRadius.set(id, Math.max(xRadius.get(id) || 0, r.width / 2));
    if ((isX(id) && seg.length > 1) || i === r.ids.length - 1) {
      const s = dp(seg, 0.7);
      for (let k = pts.length ? 1 : 0; k < s.length; k++) pts.push(s[k]);
      seg = [nodeX.get(id)];
    }
  });
  if (pts.length >= 2) outWays.push({ ...r, pts });
}
log('road runs', outWays.length, 'intersections', xRadius.size);

// ---- parks: assemble rings, keep sizeable ones
const area = (ring) => { let a = 0; for (let i = 0; i < ring.length; i++) { const [x1, z1] = ring[i], [x2, z2] = ring[(i + 1) % ring.length]; a += x1 * z2 - x2 * z1; } return Math.abs(a / 2); };
const parkRings = [];
const usedInRel = new Set();
for (const [, wayIds] of parkRels) {
  const segs = wayIds.map((w) => parkWays.get(w)).filter(Boolean).map((refs) => refs.slice());
  wayIds.forEach((w) => usedInRel.add(w));
  while (segs.length) {
    let ring = segs.shift();
    let guard = 0;
    while (ring[0] !== ring[ring.length - 1] && guard++ < 500) {
      const end = ring[ring.length - 1];
      const i = segs.findIndex((s) => s[0] === end || s[s.length - 1] === end);
      if (i < 0) break;
      const s = segs.splice(i, 1)[0];
      ring = ring.concat((s[0] === end ? s : s.reverse()).slice(1));
    }
    if (ring[0] === ring[ring.length - 1]) parkRings.push(ring);
  }
}
for (const [w, refs] of parkWays) if (!usedInRel.has(w) && refs[0] === refs[refs.length - 1]) parkRings.push(refs);
const parks = parkRings
  .map((refs) => refs.map((id) => nodeX.get(id)).filter(Boolean))
  .filter((pts) => pts.length >= 4 && area(pts) > 15000)
  .map((pts) => dp(pts, 3));
log('parks', parks.length);

// ---- write binary
const names = [];
const nameIdx = new Map();
const W = outWays.length;
const N = outWays.reduce((a, w) => a + w.pts.length, 0);
const I = xRadius.size;
const P = parks.length;
const M = parks.reduce((a, p) => a + p.length, 0);
const cls = new Uint8Array(W), flags = new Uint8Array(W), width = new Uint16Array(W), name = new Int32Array(W), start = new Uint32Array(W + 1), pts = new Int32Array(2 * N);
let o = 0;
outWays.forEach((w, i) => {
  cls[i] = w.cls; flags[i] = w.oneway ? 1 : 0; width[i] = Math.round(w.width * 10);
  if (w.name) { if (!nameIdx.has(w.name)) { nameIdx.set(w.name, names.length); names.push(w.name); } name[i] = nameIdx.get(w.name); } else name[i] = -1;
  start[i] = o / 2;
  for (const [x, z] of w.pts) { pts[o++] = Math.round(x * 10); pts[o++] = Math.round(z * 10); }
});
start[W] = o / 2;
const xPts = new Int32Array(2 * I), xR = new Uint8Array(I);
let k = 0;
for (const [id, r] of xRadius) {
  const [x, z] = nodeX.get(id);
  xPts[2 * k] = Math.round(x * 10); xPts[2 * k + 1] = Math.round(z * 10);
  xR[k] = Math.min(255, Math.round(r * 4)); k++;
}
const pStart = new Uint32Array(P + 1), pPts = new Int32Array(2 * M);
o = 0;
parks.forEach((ring, i) => { pStart[i] = o / 2; for (const [x, z] of ring) { pPts[o++] = Math.round(x * 10); pPts[o++] = Math.round(z * 10); } });
pStart[P] = o / 2;

const sections = { cls, flags, width, name, start, pts, xPts, xR, pStart, pPts };
const header = { version: 1, W, N, I, P, M, names, sections: {}, attribution: '© OpenStreetMap contributors (ODbL)' };
const chunks = [];
let off = 0;
for (const [key, arr] of Object.entries(sections)) {
  const pad = (4 - (off % 4)) % 4;
  if (pad) { chunks.push(Buffer.alloc(pad)); off += pad; }
  header.sections[key] = { offset: off, length: arr.length, type: arr.constructor.name };
  const b = Buffer.from(arr.buffer, arr.byteOffset, arr.byteLength);
  chunks.push(b); off += b.length;
}
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, 'nyc-streets.bin'), Buffer.concat(chunks));
fs.writeFileSync(path.join(outDir, 'nyc-streets.json'), JSON.stringify(header));
log(`wrote ${(off / 1e6).toFixed(1)} MB: ${W} streets, ${N} points, ${I} intersections, ${P} parks, ${names.length} names`);
