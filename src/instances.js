// Chunked instanced renderer. Every (chunk, geometry, material, lod) tuple is a
// single InstancedMesh -> few draw calls, per-chunk frustum culling, and
// per-chunk LOD switching (fine detail is hidden at distance).
import * as THREE from 'three';

export const CHUNK = 384;
export const LOD_DIST = [Infinity, 1100, 420];
export const FAR_DIST = 2400; // beyond this, buildings swap to simple massing
const NO_SHADOW = new Set(['glass', 'paintWhite', 'paintYellow', 'lamp', 'frame']);

const _tmp = new THREE.Matrix4();

export class InstanceStore {
  constructor(scene, geoms, mats) {
    this.scene = scene;
    this.geoms = geoms;
    this.mats = mats;
    this.root = new THREE.Group();
    this.root.name = 'instances';
    scene.add(this.root);
    this.batches = new Map();
    this.pieceBatches = new Map(); // pieceId -> Set(batchKey)
    this.dirty = new Set();
    this.lodScale = 1;
  }

  add(pieceId, prims, worldMatrix, cx, cz) {
    const ck = `${Math.floor(cx / CHUNK)},${Math.floor(cz / CHUNK)}`;
    const groups = new Map();
    for (const pr of prims) {
      const key = `${ck}|${pr.g}|${pr.m}|${pr.lod}`;
      let arr = groups.get(key);
      if (!arr) groups.set(key, (arr = []));
      arr.push(pr);
    }
    const keys = new Set();
    for (const [key, list] of groups) {
      let b = this.batches.get(key);
      if (!b) {
        const [, g, m, lod] = key.split('|');
        const [cx, cz] = ck.split(',').map(Number);
        b = { key, g, m, lod: +lod, entries: new Map(), mesh: null, capacity: 0, count: 0, cx: (cx + 0.5) * CHUNK, cz: (cz + 0.5) * CHUNK };
        this.batches.set(key, b);
      }
      const data = new Float32Array(list.length * 16);
      list.forEach((pr, i) => {
        _tmp.multiplyMatrices(worldMatrix, pr.mat);
        _tmp.toArray(data, i * 16);
      });
      b.entries.set(pieceId, data);
      this.dirty.add(key);
      keys.add(key);
    }
    this.pieceBatches.set(pieceId, keys);
  }

  remove(pieceId) {
    const keys = this.pieceBatches.get(pieceId);
    if (!keys) return;
    for (const k of keys) {
      const b = this.batches.get(k);
      if (b && b.entries.delete(pieceId)) this.dirty.add(k);
    }
    this.pieceBatches.delete(pieceId);
  }

  clear() {
    for (const b of this.batches.values()) {
      if (b.mesh) { this.root.remove(b.mesh); b.mesh.dispose(); }
    }
    this.batches.clear();
    this.pieceBatches.clear();
    this.dirty.clear();
  }

  flush() {
    if (!this.dirty.size) return false;
    for (const key of this.dirty) {
      const b = this.batches.get(key);
      if (!b) continue;
      let n = 0;
      for (const d of b.entries.values()) n += d.length / 16;
      if (n === 0) {
        if (b.mesh) { this.root.remove(b.mesh); b.mesh.dispose(); }
        this.batches.delete(key);
        continue;
      }
      if (!b.mesh || n > b.capacity) {
        if (b.mesh) { this.root.remove(b.mesh); b.mesh.dispose(); }
        b.capacity = Math.max(16, 1 << Math.ceil(Math.log2(n * 1.25)));
        const mesh = new THREE.InstancedMesh(this.geoms[b.g], this.mats[b.m], b.capacity);
        mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
        mesh.castShadow = (b.lod === 0 || b.lod >= 3) && !NO_SHADOW.has(b.m);
        mesh.receiveShadow = true;
        mesh.matrixAutoUpdate = false;
        if (b.m === 'glass') mesh.renderOrder = 2;
        b.mesh = mesh;
        this.root.add(mesh);
      }
      const arr = b.mesh.instanceMatrix.array;
      let o = 0;
      for (const d of b.entries.values()) { arr.set(d, o); o += d.length; }
      b.mesh.count = n;
      b.mesh.instanceMatrix.clearUpdateRanges();
      b.mesh.instanceMatrix.addUpdateRange(0, n * 16);
      b.mesh.instanceMatrix.needsUpdate = true;
      b.mesh.computeBoundingSphere();
      b.mesh.computeBoundingBox();
    }
    this.dirty.clear();
    return true;
  }

  // per-frame: hide fine LOD batches whose bounds are far from the camera
  updateLOD(camPos) {
    const far = FAR_DIST * this.lodScale;
    // hard distance cull: from street/low altitude, chunks beyond the haze are skipped
    const cull = Math.max(16000, camPos.y * 4) * this.lodScale;
    for (const b of this.batches.values()) {
      if (!b.mesh) continue;
      const dcc = Math.hypot(b.cx - camPos.x, b.cz - camPos.z) - CHUNK * 0.7;
      if (dcc > cull) { b.mesh.visible = false; continue; }
      if (b.lod === 0) { b.mesh.visible = true; continue; }
      if (b.lod >= 3) {
        // chunk-centre distance so detail/massing swap exactly together
        const dc = Math.hypot(b.cx - camPos.x, b.cz - camPos.z, camPos.y) - CHUNK * 0.7;
        b.mesh.visible = b.lod === 3 ? dc < far : dc >= far;
        continue;
      }
      const s = b.mesh.boundingSphere;
      const dist = s ? s.center.distanceTo(camPos) - s.radius : 0;
      b.mesh.visible = dist < LOD_DIST[b.lod] * this.lodScale;
    }
  }

  stats() {
    let inst = 0, meshes = 0;
    for (const b of this.batches.values()) if (b.mesh) { meshes++; inst += b.mesh.count; }
    return { meshes, inst };
  }
}
