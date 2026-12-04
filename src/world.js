// World state: pieces (structural), roads, undo history, persistence, and
// collapse orchestration.
import * as THREE from 'three';
import { generatePrims, pieceMatrix } from './pieces.js';
import { SpatialIndex, analyze, Debris } from './physics.js';
import { InstanceStore } from './instances.js';
import { buildRoadMeshes } from './roads.js';
import { RIVERBED_Y } from './terrain.js';

const SAVE_KEY = 'nyc-sandbox-world-v1';
const PIECE_FIELDS = ['id', 'type', 'mat', 'x', 'y', 'z', 'yaw', 'w', 'h', 'd', 'windows', 'floors', 'floorH', 'lanes', 'deckW', 'deckTop', 'landA', 'landB', 'anchored', 'noStack', 'bridge', 'mainFrac'];

export class World {
  constructor(scene, geoms, mats, terrain) {
    this.scene = scene; this.geoms = geoms; this.mats = mats; this.terrain = terrain;
    this.pieces = new Map();
    this.roads = new Map();
    this.prims = new Map();
    this.index = new SpatialIndex();
    this.store = new InstanceStore(scene, geoms, mats);
    this.debris = new Debris(scene, geoms, mats, terrain);
    this.roadGroup = new THREE.Group();
    scene.add(this.roadGroup);
    this.nextId = 1;
    this.undoStack = [];
    this.redoStack = [];
    this.onChange = null;
    this.onCollapse = null;
    this._m = new THREE.Matrix4();
    this.baseSpecs = [];
  }

  // Base-map structures (real bridges): negative ids, protected, never saved.
  setBase(specs) {
    this.baseSpecs = specs;
    this._addBase();
  }
  _addBase() {
    this.baseSpecs.forEach((s, i) => this.addPiece({ ...s, id: -(i + 1), base: true }));
    this.store.flush();
  }

  // ---------------------------------------------------- pieces
  addPiece(p) {
    if (!p.id) p.id = this.nextId++;
    else if (p.id > 0) this.nextId = Math.max(this.nextId, p.id + 1);
    this.pieces.set(p.id, p);
    const prims = generatePrims(p);
    this.prims.set(p.id, prims);
    this.store.add(p.id, prims, pieceMatrix(p, this._m), p.x, p.z);
    this.index.insert(p);
    return p;
  }

  removePiece(id) {
    const p = this.pieces.get(id);
    if (!p) return null;
    this.store.remove(id);
    this.index.remove(p);
    this.pieces.delete(id);
    this.prims.delete(id);
    return p;
  }

  // re-generate after edits (size/material/etc)
  refreshPiece(p) {
    this.store.remove(p.id);
    this.index.remove(p);
    const prims = generatePrims(p);
    this.prims.set(p.id, prims);
    this.store.add(p.id, prims, pieceMatrix(p, this._m), p.x, p.z);
    this.index.insert(p);
  }

  // pieces resting (transitively) on p
  dependents(p) {
    const out = new Set();
    const stack = [p];
    while (stack.length) {
      const q = stack.pop();
      for (const r of this.index.queryPiece(q)) {
        if (r === q || out.has(r.id) || r === p) continue;
        if (Math.abs(r.y - (q.y + q.h)) < 0.06) {
          out.add(r.id);
          stack.push(r);
        }
      }
    }
    return [...out].map((id) => this.pieces.get(id));
  }

  // ---------------------------------------------------- roads
  addRoad(r) {
    if (!r.id) r.id = this.nextId++;
    else this.nextId = Math.max(this.nextId, r.id + 1);
    const built = buildRoadMeshes(r, this.mats);
    r._group = built.group;
    r._samples = built.samples;
    this.roadGroup.add(built.group);
    this.roads.set(r.id, r);
    return r;
  }
  removeRoad(id) {
    const r = this.roads.get(id);
    if (!r) return null;
    this.roadGroup.remove(r._group);
    r._group.traverse((o) => o.geometry?.dispose());
    this.roads.delete(id);
    return r;
  }

  // ---------------------------------------------------- stability
  // Runs the structural analysis repeatedly until stable; collapsing pieces
  // become animated debris with a cascading delay.
  settle() {
    let wave = 0;
    const reasons = {};
    let total = 0;
    for (let iter = 0; iter < 40; iter++) {
      const failed = analyze(this.pieces, this.index, this.terrain);
      if (!failed.length) break;
      for (const f of failed) {
        const p = f.piece;
        if (!this.pieces.has(p.id)) continue;
        const prims = this.prims.get(p.id);
        this.removePiece(p.id);
        reasons[f.reason] = (reasons[f.reason] || 0) + 1;
        total++;
        if (this.debris.items.length < 400) {
          this.debris.spawn(p, prims, wave * 0.12, f.dir, f.reason === 'slender' ? f.pivot : null, f.base ?? 0);
        }
      }
      wave++;
    }
    this.store.flush();
    if (total) this.onPiecesChanged?.();
    if (total && this.onCollapse) this.onCollapse(total, reasons);
    return total;
  }

  // ---------------------------------------------------- bridges
  // Girder bridge = individual piers + deck segments that take part in the
  // physics (remove a pier and the spans collapse). Suspension = one anchored piece.
  buildBridgeSpec(A, B, opt) {
    const dx = B[0] - A[0], dz = B[1] - A[1];
    const L = Math.hypot(dx, dz);
    const yaw = Math.atan2(-dz, dx); // local +X points from A to B
    const ux = dx / L, uz = dz / L;
    const lanes = opt.lanes;
    const deckTop = Math.max(3.5, opt.elevation);
    const deckW = lanes * 3.6 + 3.2;
    const landA = this.terrain.isLand(A[0], A[1]);
    const landB = this.terrain.isLand(B[0], B[1]);
    const pieces = [];
    const errors = [];
    if (L < 20) errors.push('Bridge too short');

    if (opt.style === 'suspension') {
      if (L < 240) errors.push('Suspension bridges need at least 240 m');
      if (L > 2600 && !opt.base) errors.push('Max suspension length is 2.6 km');
      pieces.push({
        type: 'suspension', mat: opt.mat === 'steel' ? 'steel' : 'concrete', anchored: true, noStack: true, bridge: true,
        x: (A[0] + B[0]) / 2, z: (A[1] + B[1]) / 2, y: RIVERBED_Y, yaw,
        w: L, d: deckW + 8, h: deckTop - RIVERBED_Y + Math.max(30, L * (opt.mainFrac ?? 0.6) * 0.11),
        deckW, deckTop, lanes, landA, landB, mainFrac: opt.mainFrac ?? 0.6,
      });
    } else {
      const maxSpan = opt.spacing;
      const N = Math.max(1, Math.ceil(L / maxSpan));
      const span = L / N;
      const depth = Math.min(2.4, Math.max(1.2, span / 22));
      const pierT = 2.4;
      const deckBase = deckTop - depth;
      for (let i = 0; i <= N; i++) {
        const t = i * span;
        const x = A[0] + ux * t, z = A[1] + uz * t;
        const onLand = this.terrain.isLand(x, z);
        const base = onLand ? 0 : RIVERBED_Y;
        const h = deckBase - base;
        if (h < 0.3) continue; // deck sits directly on the ground here
        pieces.push({ type: 'pier', mat: opt.mat === 'steel' ? 'steel' : 'concrete', x, z, y: base, yaw, w: pierT, d: deckW - 1, h, bridge: true });
      }
      for (let i = 0; i < N; i++) {
        const t = (i + 0.5) * span;
        pieces.push({
          type: 'deck', mat: opt.mat === 'concrete' ? 'concrete' : 'steel', lanes,
          x: A[0] + ux * t, z: A[1] + uz * t, y: deckBase, yaw, w: span, d: deckW, h: depth, bridge: true,
        });
      }
    }
    {
      // approach ramps where an end is on land; the high end meets the deck
      // end exactly so the walkway is continuous
      const rampLen = deckTop / (opt.grade ?? 0.06);
      if (deckTop > 1.0) {
        for (const [P, sgn, land] of [[A, -1, landA], [B, 1, landB]]) {
          if (!land) continue;
          const c = rampLen / 2;
          pieces.push({
            type: 'abutment', mat: 'concrete', noStack: true, bridge: true,
            x: P[0] + ux * sgn * c, z: P[1] + uz * sgn * c, y: 0, yaw: sgn < 0 ? yaw : yaw + Math.PI,
            w: rampLen, d: deckW, h: deckTop,
          });
        }
      }
    }
    return { pieces, errors, L };
  }

  // ---------------------------------------------------- persistence / undo
  serialize() {
    const pieces = [...this.pieces.values()].filter((p) => !p.base).map((p) => {
      const o = {};
      for (const f of PIECE_FIELDS) if (p[f] !== undefined) o[f] = p[f];
      return o;
    });
    const roads = [...this.roads.values()].map((r) => ({ id: r.id, pts: r.pts, lanes: r.lanes, sidewalk: r.sidewalk }));
    return { v: 1, pieces, roads };
  }

  load(data) {
    this.clear();
    for (const p of data.pieces || []) if (!(p.id < 0)) this.addPiece({ ...p });
    for (const r of data.roads || []) this.addRoad({ ...r });
    this.store.flush();
  }

  clear() {
    this.store.clear();
    this.index.clear();
    this.pieces.clear();
    this.prims.clear();
    for (const id of [...this.roads.keys()]) this.removeRoad(id);
    this._addBase();
  }

  snapshot() {
    this.undoStack.push(JSON.stringify(this.serialize()));
    if (this.undoStack.length > 60) this.undoStack.shift();
    this.redoStack.length = 0;
  }
  undo() {
    if (!this.undoStack.length) return false;
    this.redoStack.push(JSON.stringify(this.serialize()));
    this.load(JSON.parse(this.undoStack.pop()));
    return true;
  }
  redo() {
    if (!this.redoStack.length) return false;
    this.undoStack.push(JSON.stringify(this.serialize()));
    this.load(JSON.parse(this.redoStack.pop()));
    return true;
  }

  save() {
    try { localStorage.setItem(SAVE_KEY, JSON.stringify(this.serialize())); } catch { /* quota or privacy mode */ }
  }
  restore() {
    try {
      const s = localStorage.getItem(SAVE_KEY);
      if (s) { this.load(JSON.parse(s)); return true; }
    } catch { /* ignore */ }
    return false;
  }
}
