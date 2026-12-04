// Map labels as crisp DOM text: per-category typography, distance-based
// fade bands, rotation along rivers/streets, and greedy collision avoidance.
import * as THREE from 'three';
import { ll } from './geo.js';

// kind -> [min distance, max distance] (camera to label, metres), priority
// kind -> distance band [min, max] (camera to label), minimum camera altitude, priority
const KIND = {
  borough: { band: [4500, 1e9], alt: 3000, pri: 100 },
  ocean: { band: [9000, 1e9], alt: 6000, pri: 90 },
  water: { band: [1400, 1e9], alt: 600, pri: 80 },
  park: { band: [700, 14000], alt: 350, pri: 58 },
  hood: { band: [1300, 16000], alt: 500, pri: 60 },
  bridge: { band: [500, 9000], alt: 150, pri: 52 },
  street: { band: [90, 2600], alt: 0, pri: 40 },
};

const PLACES = [
  ['borough', 'Manhattan', 40.776, -73.968, 29],
  ['borough', 'Brooklyn', 40.645, -73.945],
  ['borough', 'Queens', 40.712, -73.815],
  ['borough', 'The Bronx', 40.85, -73.87],
  ['borough', 'Staten Island', 40.58, -74.145],
  ['water', 'Hudson River', 40.805, -73.996, 24],
  ['water', 'East River', 40.733, -73.9668, 18],
  ['water', 'Harlem River', 40.84, -73.9325, 68],
  ['water', 'Upper New York Bay', 40.668, -74.045],
  ['water', 'Jamaica Bay', 40.617, -73.835],
  ['water', 'Flushing Bay', 40.769, -73.858],
  ['water', 'Kill Van Kull', 40.6465, -74.11, 92],
  ['water', 'Arthur Kill', 40.56, -74.218, 15],
  ['water', 'Gravesend Bay', 40.592, -74.015],
  ['ocean', 'Lower New York Bay', 40.535, -74.03],
  ['ocean', 'Atlantic Ocean', 40.49, -73.86],
  ['ocean', 'Long Island Sound', 40.86, -73.74, 55],
  ['ocean', 'Raritan Bay', 40.495, -74.18],
  ['park', 'Central Park', 40.7812, -73.9665, 29],
  ['park', 'Prospect Park', 40.6602, -73.969],
  ['park', 'Flushing Meadows', 40.7400, -73.8407],
  ['park', 'Van Cortlandt Park', 40.8972, -73.8857],
  ['park', 'Pelham Bay Park', 40.8656, -73.8065],
  ['park', 'Forest Park', 40.7023, -73.8546],
  ['park', 'Greenbelt', 40.5880, -74.1340],
  ['hood', 'Financial District', 40.7075, -74.0090],
  ['hood', 'SoHo', 40.7233, -74.0030],
  ['hood', 'Chelsea', 40.7465, -74.0014],
  ['hood', 'Midtown', 40.7549, -73.9840],
  ['hood', 'Upper West Side', 40.7870, -73.9754],
  ['hood', 'Upper East Side', 40.7736, -73.9566],
  ['hood', 'Harlem', 40.8116, -73.9465],
  ['hood', 'Washington Heights', 40.8417, -73.9394],
  ['hood', 'Inwood', 40.8677, -73.9212],
  ['hood', 'Williamsburg', 40.7081, -73.9571],
  ['hood', 'DUMBO', 40.7033, -73.9881],
  ['hood', 'Park Slope', 40.6710, -73.9814],
  ['hood', 'Bushwick', 40.6944, -73.9213],
  ['hood', 'Bay Ridge', 40.6264, -74.0299],
  ['hood', 'Coney Island', 40.5775, -73.9707],
  ['hood', 'Flatbush', 40.6415, -73.9594],
  ['hood', 'Long Island City', 40.7447, -73.9485],
  ['hood', 'Astoria', 40.7644, -73.9235],
  ['hood', 'Flushing', 40.7575, -73.8331],
  ['hood', 'Jamaica', 40.7027, -73.7890],
  ['hood', 'Rockaway', 40.5860, -73.8110],
  ['hood', 'South Bronx', 40.8160, -73.9160],
  ['hood', 'Fordham', 40.8615, -73.8900],
  ['hood', 'Riverdale', 40.8990, -73.9070],
  ['hood', 'St. George', 40.6420, -74.0790],
  ['hood', 'Tottenville', 40.5120, -74.2400],
];

export class LabelLayer {
  constructor(camera, root) {
    this.camera = camera;
    this.root = root;
    this.items = [];
    this.pool = [];
    this.hidden = false;
    for (const [kind, text, la, lo, bearing] of PLACES) {
      const [x, z] = ll(la, lo);
      const it = { kind, text, x, z, pri: KIND[kind].pri };
      if (bearing !== undefined) { const b = THREE.MathUtils.degToRad(bearing); it.dx = Math.sin(b); it.dz = -Math.cos(b); }
      this.items.push(it);
    }
    this._v = new THREE.Vector3();
    this._w = new THREE.Vector3();
  }

  addBridges(bridges) {
    for (const b of bridges) {
      if (!b.ends) continue;
      const [A, B] = b.ends;
      const dx = B[0] - A[0], dz = B[1] - A[1], l = Math.hypot(dx, dz);
      this.items.push({ kind: 'bridge', text: b.name, x: (A[0] + B[0]) / 2, z: (A[1] + B[1]) / 2, dx: dx / l, dz: dz / l, pri: KIND.bridge.pri, y: b.deck });
    }
  }

  addStreets(anchors) {
    for (const a of anchors) this.items.push({ kind: 'street', text: a.text, x: a.x, z: a.z, dx: a.dx, dz: a.dz, pri: KIND.street.pri + (4 - a.cls) * 3, y: 0.3 });
  }

  _el(i) {
    let e = this.pool[i];
    if (!e) {
      e = document.createElement('div');
      e.className = 'lbl';
      this.root.appendChild(e);
      this.pool[i] = e;
    }
    return e;
  }

  update(mapT, hide) {
    const root = this.root;
    root.classList.toggle('map-style', mapT > 0.45);
    if (hide) { if (!this.hidden) { for (const e of this.pool) e.style.opacity = 0; this.hidden = true; } return; }
    this.hidden = false;
    const cam = this.camera;
    const W = window.innerWidth, H = window.innerHeight;
    const cands = [];
    const cp = cam.position;
    for (const it of this.items) {
      const d = Math.hypot(it.x - cp.x, (it.y || 0) - cp.y, it.z - cp.z);
      const [d0, d1] = KIND[it.kind].band;
      if (d < d0 * 0.8 || d > d1 * 1.25) continue;
      const alt = KIND[it.kind].alt;
      const a = Math.min(THREE.MathUtils.smoothstep(d, d0 * 0.8, d0), 1 - THREE.MathUtils.smoothstep(d, d1, d1 * 1.25),
        alt ? THREE.MathUtils.smoothstep(cp.y, alt * 0.7, alt) : 1);
      if (a <= 0.02) continue;
      const v = this._v.set(it.x, it.y || 0, it.z).project(cam);
      if (v.z > 1 || v.x < -1.1 || v.x > 1.1 || v.y < -1.1 || v.y > 1.1) continue;
      const sx = (v.x * 0.5 + 0.5) * W, sy = (-v.y * 0.5 + 0.5) * H;
      let ang = 0;
      if (it.dx !== undefined) {
        const w = this._w.set(it.x + it.dx * 60, it.y || 0, it.z + it.dz * 60).project(cam);
        ang = Math.atan2(-(w.y - v.y) * H, (w.x - v.x) * W);
        if (ang > Math.PI / 2) ang -= Math.PI;
        if (ang < -Math.PI / 2) ang += Math.PI;
      }
      cands.push({ it, sx, sy, a, ang });
    }
    cands.sort((p, q) => q.it.pri - p.it.pri);
    const boxes = [];
    let n = 0;
    for (const c of cands) {
      const fs = { borough: 17, ocean: 15, water: 13, park: 12, hood: 11, bridge: 11, street: 11 }[c.it.kind];
      const wpx = c.it.text.length * fs * (c.it.kind === 'borough' ? 0.95 : 0.68) + 12;
      const hpx = fs * 1.6;
      const cs = Math.abs(Math.cos(c.ang)), sn = Math.abs(Math.sin(c.ang));
      const bw = wpx * cs + hpx * sn, bh = wpx * sn + hpx * cs;
      const box = [c.sx - bw / 2, c.sy - bh / 2, c.sx + bw / 2, c.sy + bh / 2];
      if (boxes.some((b) => box[0] < b[2] && box[2] > b[0] && box[1] < b[3] && box[3] > b[1])) continue;
      boxes.push(box);
      const e = this._el(n++);
      if (e.dataset.k !== c.it.kind || e.textContent !== c.it.text) {
        e.textContent = c.it.text;
        e.className = 'lbl ' + c.it.kind;
        e.dataset.k = c.it.kind;
      }
      e.style.transform = `translate(${c.sx.toFixed(1)}px, ${c.sy.toFixed(1)}px) translate(-50%, -50%) rotate(${c.ang.toFixed(3)}rad)`;
      e.style.opacity = c.a.toFixed(2);
    }
    for (let i = n; i < this.pool.length; i++) this.pool[i].style.opacity = 0;
  }
}
