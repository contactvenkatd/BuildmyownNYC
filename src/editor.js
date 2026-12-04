// Interaction: tools, placement ghost, snapping, selection, roads, bridges.
import * as THREE from 'three';
import { TOOL_DEFS, generatePrims, pieceMatrix, waterCapable } from './pieces.js';
import { footprint, clipPoly, intersects, quickStability, convexHull } from './physics.js';
import { RIVERBED_Y, WATER_Y } from './terrain.js';
import { buildRoadMeshes, roadValid, distToRoad, roadWidth, sampleRoad } from './roads.js';
import { MATERIAL_INFO } from './materials.js';

// Only real text entry keeps the keyboard. Sliders, dropdowns, checkboxes and
// buttons never swallow game keys (arrows / WASD / Q E / F ...).
export function isTyping(el = document.activeElement) {
  if (!el) return false;
  if (el.isContentEditable || el.tagName === 'TEXTAREA') return true;
  return el.tagName === 'INPUT' && /^(text|number|search|email|password|url|tel)$/i.test(el.type);
}
const GAME_KEY = /^(Arrow|Key[WASDQEFRGVX]$|Digit[1-8]$|Space$|Bracket|Equal$|Minus$|Escape$|Delete$|Backspace$)/;

const HALF_PI = Math.PI / 2;
const STATE_COLORS = {
  ok: [0x5fd4ff, 0x1c6f8f],
  warn: [0xffb547, 0x8a5200],
  bad: [0xff5a5a, 0x8f1c1c],
  sel: [0x8cf5c0, 0x1d7a50],
};

// ------------------------------------------------------------- ghost view
class Ghost {
  constructor(scene, geoms, baseMat) {
    this.geoms = geoms;
    this.mat = baseMat.clone();
    this.group = new THREE.Group();
    this.group.visible = false;
    this.group.renderOrder = 5;
    scene.add(this.group);
    this.key = '';
  }
  setPrims(list, key) {
    if (key && key === this.key) return;
    this.key = key || '';
    for (const c of this.group.children) c.dispose();
    this.group.clear();
    const by = new Map();
    for (const { prims, matrix } of list) {
      for (const pr of prims) {
        if ((pr.lod === 2 && prims.length > 800) || pr.lod === 4) continue;
        let a = by.get(pr.g); if (!a) by.set(pr.g, (a = [])); a.push([pr, matrix]);
      }
    }
    const m = new THREE.Matrix4();
    for (const [g, arr] of by) {
      const im = new THREE.InstancedMesh(this.geoms[g], this.mat, arr.length);
      arr.forEach(([pr, mx], i) => { if (mx) m.multiplyMatrices(mx, pr.mat); else m.copy(pr.mat); im.setMatrixAt(i, m); });
      im.frustumCulled = false;
      im.renderOrder = 5;
      this.group.add(im);
    }
  }
  setState(s) {
    const [c, e] = STATE_COLORS[s];
    this.mat.color.setHex(c); this.mat.emissive.setHex(e);
  }
  place(x, y, z, yaw) {
    this.group.position.set(x, y, z);
    this.group.rotation.set(0, yaw, 0);
  }
  show(v) { this.group.visible = v; if (!v) this.onHide?.(); }
}

// ------------------------------------------------------------- ray helpers
const _inv = new THREE.Matrix4();
const _ro = new THREE.Vector3();
const _rd = new THREE.Vector3();
function rayOBB(ray, p) {
  // transform ray into piece local frame
  const c = Math.cos(-p.yaw), s = Math.sin(-p.yaw);
  const ox = ray.origin.x - p.x, oy = ray.origin.y - p.y, oz = ray.origin.z - p.z;
  // rotation about Y by -yaw
  _ro.set(ox * c + oz * s, oy, -ox * s + oz * c);
  const dx = ray.direction.x, dy = ray.direction.y, dz = ray.direction.z;
  _rd.set(dx * c + dz * s, dy, -dx * s + dz * c);
  const mn = [-p.w / 2, 0, -p.d / 2], mx = [p.w / 2, p.h, p.d / 2];
  const o = [_ro.x, _ro.y, _ro.z], d = [_rd.x, _rd.y, _rd.z];
  let t0 = 0, t1 = Infinity, axis = -1, sign = 1;
  for (let i = 0; i < 3; i++) {
    if (Math.abs(d[i]) < 1e-9) { if (o[i] < mn[i] || o[i] > mx[i]) return null; continue; }
    let a = (mn[i] - o[i]) / d[i], b = (mx[i] - o[i]) / d[i];
    let sg = -1;
    if (a > b) { const t = a; a = b; b = t; sg = 1; }
    if (a > t0) { t0 = a; axis = i; sign = sg; }
    if (b < t1) t1 = b;
    if (t0 > t1) return null;
  }
  if (axis < 0) return null;
  const nl = [0, 0, 0]; nl[axis] = sign;
  // local normal -> world (rotate by +yaw)
  const cy = Math.cos(p.yaw), sy = Math.sin(p.yaw);
  const normal = new THREE.Vector3(nl[0] * cy + nl[2] * sy, nl[1], -nl[0] * sy + nl[2] * cy);
  return { t: t0, normal };
}

function toLocal(q, x, z) {
  const c = Math.cos(q.yaw), s = Math.sin(q.yaw);
  const dx = x - q.x, dz = z - q.z;
  return [dx * c - dz * s, dx * s + dz * c];
}
function toWorld(q, lx, lz) {
  const c = Math.cos(q.yaw), s = Math.sin(q.yaw);
  return [q.x + lx * c + lz * s, q.z - lx * s + lz * c];
}
const wrapAngle = (a) => Math.atan2(Math.sin(a), Math.cos(a));

// ------------------------------------------------------------- editor
export class Editor {
  constructor(ctx) {
    Object.assign(this, ctx); // env, world, terrain, controls, mats, geoms, canvas, ui
    this.tool = 'select';
    this.params = {};
    for (const [k, d] of Object.entries(TOOL_DEFS)) this.params[k] = { ...d };
    this.params.road = { lanes: 2, sidewalk: true };
    this.params.bridge = { style: 'girder', lanes: 2, elevation: 10, spacing: 50, mat: 'steel' };
    this.yaw = 0;
    this.snap = true;
    this.lastBuildTool = 'wall';
    this.selected = null; // {kind:'piece'|'road', id}
    this.hover = null;
    this.ghost = new Ghost(this.env.scene, this.geoms, this.mats.ghost);
    this.ghost.onHide = () => { this.shownCand = null; };
    this.bridgeGhost = new Ghost(this.env.scene, this.geoms, this.mats.ghost);
    this.raycaster = new THREE.Raycaster();
    this.ndc = new THREE.Vector2();
    this.pointerIn = false;
    this.cand = null;
    this.drag = null;
    this.roadDraft = null;
    this.bridgeA = null;
    this.keys = new Set();
    this.spaceDown = false;

    // selection / hover outline
    const eg = new THREE.EdgesGeometry(new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0));
    this.selBox = new THREE.LineSegments(eg, new THREE.LineBasicMaterial({ color: 0x8cf5c0, depthTest: false, transparent: true, opacity: 0.95 }));
    this.selBox.renderOrder = 10; this.selBox.visible = false; this.selBox.matrixAutoUpdate = false;
    this.hovBox = new THREE.LineSegments(eg, new THREE.LineBasicMaterial({ color: 0xffffff, depthTest: false, transparent: true, opacity: 0.45 }));
    this.hovBox.renderOrder = 10; this.hovBox.visible = false; this.hovBox.matrixAutoUpdate = false;
    this.hovFill = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0), new THREE.MeshBasicMaterial({ color: 0x5fd4ff, transparent: true, opacity: 0.12, depthWrite: false }));
    this.hovFill.renderOrder = 9; this.hovFill.visible = false; this.hovFill.matrixAutoUpdate = false;
    this.env.scene.add(this.selBox, this.hovBox, this.hovFill);
    this.roadLine = new THREE.Line(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: 0x8cf5c0, depthTest: false }));
    this.roadLine.renderOrder = 10; this.roadLine.visible = false;
    this.env.scene.add(this.roadLine);
    this.roadPreview = null;

    this.label = document.getElementById('ghost-label');
    this._bind();
  }

  // ---------------------------------------------------------- state
  setTool(t) {
    if (this.drag) return;
    this.tool = t;
    if (TOOL_DEFS[t]) this.lastBuildTool = t;
    this.cancelDrafts();
    if (t !== 'select') this.select(null);
    this.ghost.show(false);
    this.hovBox.visible = this.hovFill.visible = false;
    this.ui.refresh();
  }
  get current() { return this.params[this.tool]; }

  setMaterial(m) {
    // a selected (player-built) piece: recolour it
    if (this.tool === 'select' && this.selected?.kind === 'piece') {
      const p = this.world.pieces.get(this.selected.id);
      if (p && !p.bridge) { this.editSelected({ mat: m }); return; }
    }
    if (TOOL_DEFS[this.tool]) { this.params[this.tool].mat = m; this.ui.refresh(); return; }
    if (this.tool === 'bridge' && (m === 'steel' || m === 'concrete')) { this.params.bridge.mat = m; this.ui.refresh(); return; }
    // nothing that uses a material is active (Select, walking, Road, Demolish):
    // picking a material means "I want to build with this" -> last build tool
    const t = this.lastBuildTool || 'wall';
    this.params[t].mat = m;
    this.setTool(t);
    this.ui.toast(`${TOOL_DEFS[t].label} · ${MATERIAL_INFO[m].label} — click to place`);
  }

  cancelDrafts() {
    this.bridgeA = null;
    this.bridgeGhost.show(false);
    this.roadDraft = null;
    this._clearRoadPreview();
  }

  // ---------------------------------------------------------- input
  _bind() {
    const c = this.canvas;
    c.addEventListener('pointermove', (e) => this._onMove(e));
    c.addEventListener('pointerleave', () => { this.pointerIn = false; this.ghost.show(false); this.label.style.display = 'none'; this.hovBox.visible = this.hovFill.visible = false; });
    c.addEventListener('pointerenter', () => { this.pointerIn = true; });
    // capture listener: decide whether left-drag goes to the camera before OrbitControls sees it
    window.addEventListener('pointerdown', (e) => this._preDown(e), true);
    c.addEventListener('pointerdown', (e) => this._onDown(e));
    window.addEventListener('pointerup', (e) => this._onUp(e));
    c.addEventListener('contextmenu', (e) => e.preventDefault());
    window.addEventListener('keydown', (e) => this._onKey(e));
    window.addEventListener('keyup', (e) => { this.keys.delete(e.code); if (e.code === 'Space') this.spaceDown = false; });
    window.addEventListener('blur', () => { this.keys.clear(); this.spaceDown = false; });
  }

  _setNdc(e) {
    // The cursor is always free: every raycast comes from its actual position.
    const r = this.canvas.getBoundingClientRect();
    this.ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    this.mouse = { x: e.clientX, y: e.clientY };
  }

  pick() {
    this.raycaster.setFromCamera(this.ndc, this.env.camera);
    const ray = this.raycaster.ray;
    const res = { ray, ground: null, piece: null };
    // ground (land at y=0, otherwise the water surface)
    if (ray.direction.y < -1e-4) {
      let t = -ray.origin.y / ray.direction.y;
      const x = ray.origin.x + ray.direction.x * t, z = ray.origin.z + ray.direction.z * t;
      if (this.terrain.isLand(x, z)) res.ground = { t, x, z, y: 0, water: false };
      else {
        t = (WATER_Y - ray.origin.y) / ray.direction.y;
        res.ground = { t, x: ray.origin.x + ray.direction.x * t, z: ray.origin.z + ray.direction.z * t, y: WATER_Y, water: true };
      }
    }
    let best = Infinity;
    for (const p of this.world.pieces.values()) {
      const h = rayOBB(ray, p);
      if (h && h.t < best) { best = h.t; res.piece = { p, t: h.t, normal: h.normal, point: ray.at(h.t, new THREE.Vector3()) }; }
    }
    if (res.piece && res.ground && res.ground.t < res.piece.t - 0.01 && !res.ground.water) res.piece = null;
    return res;
  }

  pickRoad(hit) {
    if (!hit.ground) return null;
    let best = null, bd = Infinity;
    for (const r of this.world.roads.values()) {
      const d = distToRoad(r._samples, hit.ground.x, hit.ground.z);
      if (d < roadWidth(r) / 2 + (r.sidewalk ? 2.8 : 0) && d < bd) { bd = d; best = r; }
    }
    return best;
  }

  _preDown(e) {
    if (e.target !== this.canvas) return;
    const C = this.controls;
    if (e.button === 2) {
      this._rightDown = { x: e.clientX, y: e.clientY, t: performance.now() };
      this.canvas.style.cursor = 'grabbing'; // orbit / look (cursor stays visible)
    }
    // Control+click / Control+drag is the Mac trackpad's secondary click: treat it
    // exactly like the right button (drag = orbit / look, tap = cancel)
    const secondary = e.button === 0 && e.ctrlKey && !e.metaKey;
    if (secondary) { this._rightDown = { x: e.clientX, y: e.clientY, t: performance.now(), ctrl: true }; this.canvas.style.cursor = 'grabbing'; }
    if (this.walk?.busy) { C.mouseButtons.LEFT = null; this._camDrag = false; return; }
    if (e.button !== 0) { C.mouseButtons.LEFT = null; return; }
    if (secondary) {
      C.mouseButtons.LEFT = THREE.MOUSE.PAN; // OrbitControls turns PAN+Ctrl into rotate
      this._camDrag = true;
      return;
    }
    this._setNdc(e);
    // The left button is the pointer: hover, select, place. It only drives the
    // camera with an explicit modifier (Space = pan, Alt/Option = orbit).
    let camLeft = null;
    if (this.spaceDown) camLeft = THREE.MOUSE.PAN;
    else if (e.altKey) camLeft = THREE.MOUSE.ROTATE;
    C.mouseButtons.LEFT = camLeft;
    this._camDrag = camLeft !== null;
    if (this._camDrag) this.canvas.style.cursor = 'grabbing';
  }

  // Right-click without dragging: step back toward the plain pointer
  // (cancel a road/bridge in progress, else leave the build tool, else deselect).
  _rightTap() {
    if (this.walk?.busy) return;
    if (this.drag) { this._cancelDrag(); return; }
    if (this.roadDraft || this.bridgeA) { this.cancelDrafts(); this.label.style.display = 'none'; return; }
    if (this.tool !== 'select') { this.setTool('select'); return; }
    this.select(null);
  }

  _onMove(e) {
    this._setNdc(e);
    this.pointerIn = true;
    this._dirtyMove = true;
  }

  // ghost/hover updates are done once per frame (not per pointer event)
  frame() {
    this._frame();
    // while the right button is held (orbit / look) show a grab hand — still a
    // normal, visible cursor
    if (this._rightDown) this.canvas.style.cursor = 'grabbing';
  }

  _frame() {
    if (!this._dirtyMove && !this._forceGhost) return;
    this._dirtyMove = false;
    this._forceGhost = false;
    if (!this.pointerIn || this._camDrag) return;
    const t = this.tool;
    if (this.drag) return this._updateDrag();
    if (TOOL_DEFS[t] || t === 'road' || t === 'bridge') this.canvas.style.cursor = 'crosshair';
    if (TOOL_DEFS[t]) return this._updatePlacement();
    if (t === 'select' || t === 'demolish') return this._updateHover();
    if (t === 'road') return this._updateRoad();
    if (t === 'bridge') return this._updateBridge();
  }
  refreshGhost() { this._forceGhost = true; }

  _onDown(e) {
    if (e.button !== 0 || this._camDrag || (e.ctrlKey && !e.metaKey)) return;
    this._setNdc(e);
    this.downAt = { x: e.clientX, y: e.clientY };
    const t = this.tool;
    if (t === 'select') {
      const hit = this.pick();
      if (hit.piece) {
        const p = hit.piece.p;
        if (this.selected?.kind === 'piece' && this.selected.id === p.id && !p.bridge) {
          this.drag = { p, started: false, orig: { ...p } };
        } else this.select({ kind: 'piece', id: p.id });
      } else {
        const r = this.pickRoad(hit);
        this.select(r ? { kind: 'road', id: r.id } : null);
      }
    } else if (t === 'road') {
      const hit = this.pick();
      if (hit.ground && !hit.ground.water) {
        const p = this._snapRoadPoint([hit.ground.x, hit.ground.z]);
        this.roadDraft = { pts: [p], straight: e.shiftKey };
      }
    }
  }

  _onUp(e) {
    if (e.button === 2) {
      const R = this._rightDown;
      this._rightDown = null;
      if (R && e.target === this.canvas && Math.hypot(e.clientX - R.x, e.clientY - R.y) < 6 && performance.now() - R.t < 450) this._rightTap();
      this._dirtyMove = true;
      return;
    }
    if (e.button !== 0) return;
    if (this._rightDown?.ctrl) {
      const R = this._rightDown;
      this._rightDown = null;
      this._camDrag = false;
      this.controls.mouseButtons.LEFT = null;
      if (Math.hypot(e.clientX - R.x, e.clientY - R.y) < 6 && performance.now() - R.t < 450) this._rightTap();
      this._dirtyMove = true;
      return;
    }
    const wasCam = this._camDrag;
    this._camDrag = false;
    this.controls.mouseButtons.LEFT = null;
    if (wasCam) return;
    const moved = this.downAt ? Math.hypot(e.clientX - this.downAt.x, e.clientY - this.downAt.y) : 99;
    const t = this.tool;
    if (this.drag) { this._endDrag(); return; }
    if (e.target !== this.canvas && !this.roadDraft) return;
    if (TOOL_DEFS[t] && moved < 6) this._commitPlacement();
    else if (t === 'demolish' && moved < 6) this._demolish();
    else if (t === 'road' && this.roadDraft) this._commitRoad();
    else if (t === 'bridge' && moved < 6) this._bridgeClick();
  }

  _onKey(e) {
    if (isTyping(e.target)) return;
    const ctl = e.target.closest?.('input, select, button');
    if (ctl && GAME_KEY.test(e.code)) {
      // a slider / dropdown / button still had focus: take the key back for the game
      e.preventDefault();
      ctl.blur();
    }
    const k = e.key.toLowerCase();
    const mod = e.metaKey || e.ctrlKey;
    if (mod && k === 'z') { e.preventDefault(); e.shiftKey ? this.redo() : this.undo(); return; }
    if (mod && k === 'y') { e.preventDefault(); this.redo(); return; }
    if (mod && k === 'd') { e.preventDefault(); this.duplicate(); return; }
    if (mod) return;
    if (e.code.startsWith('Arrow')) e.preventDefault(); // arrows move the camera, never scroll the UI
    this.keys.add(e.code);
    if (e.code === 'Space') { this.spaceDown = true; e.preventDefault(); return; }
    if (k === 'escape') { if (this.drag) this._cancelDrag(); this.cancelDrafts(); this.select(null); if (this.tool !== 'select') this.setTool('select'); return; }
    if (k === 'delete' || k === 'backspace') { this.deleteSelected(); e.preventDefault(); return; }
    if (k === 'r') { this.rotate(e.shiftKey ? -1 : 1); return; }
    if (k === 'g') { this.snap = !this.snap; this.ui.refresh(); this.ui.toast(`Snapping ${this.snap ? 'on' : 'off'}`); this.refreshGhost(); return; }
    if (k === 'f') { this.walk?.toggle(); return; }
    if (k === 'v') return this.setTool('select');
    if (k === 'x') return this.setTool('demolish');
    if (k === '7') return this.setTool('road');
    if (k === '8') return this.setTool('bridge');
    for (const [id, d] of Object.entries(TOOL_DEFS)) if (d.key === k) return this.setTool(id);
    if (k === '[' || k === ']') {
      const P = this.current;
      if (P && 'h' in P && this.tool !== 'building') { P.h = Math.max(0.1, +(P.h + (k === ']' ? 0.5 : -0.5)).toFixed(2)); this.ui.refresh(); this.refreshGhost(); }
      if (this.tool === 'building') { P.floors = Math.max(1, Math.min(80, P.floors + (k === ']' ? 1 : -1))); this.ui.refresh(); this.refreshGhost(); }
    }
  }

  rotate(dir) {
    const step = this.snap ? HALF_PI / 6 : HALF_PI / 18;
    if (this.tool === 'select' && this.selected?.kind === 'piece' && !this.drag) {
      const p = this.world.pieces.get(this.selected.id);
      if (p && !p.bridge) this.editSelected({ yaw: wrapAngle(p.yaw + dir * step) });
      return;
    }
    if (this.drag) { this.drag.p.yaw = wrapAngle(this.drag.p.yaw + dir * step); this.refreshGhost(); return; }
    this.yaw = wrapAngle(this.yaw + dir * step);
    this.refreshGhost();
  }

  // ---------------------------------------------------------- placement
  _candidateFromHit(hit, def, ignore) {
    const t = this.tool === 'select' ? (this.drag ? this.drag.p.type : null) : this.tool;
    const type = t;
    const w = def.w, d = def.d;
    const h = type === 'building' ? def.floors * def.floorH : def.h;
    const yaw = this.drag ? this.drag.p.yaw : this.yaw;
    let x, z, base, water = false;
    const hp = hit.piece && !(ignore && ignore.has(hit.piece.p.id)) ? hit.piece : null;
    if (hp && hp.normal.y > 0.7 && !hp.p.noStack) {
      x = hp.point.x; z = hp.point.z; base = hp.p.y + hp.p.h;
    } else if (hp && Math.abs(hp.normal.y) < 0.3) {
      const n = hp.normal;
      const c = Math.cos(yaw), s = Math.sin(yaw);
      const ext = Math.abs(n.x * c - n.z * s) * w / 2 + Math.abs(n.x * s + n.z * c) * d / 2;
      x = hp.point.x + n.x * (ext + 0.001); z = hp.point.z + n.z * (ext + 0.001);
      base = Math.max(hp.p.y, hp.p.y < -1 ? 0 : hp.p.y);
    } else if (hit.ground) {
      x = hit.ground.x; z = hit.ground.z; base = 0; water = hit.ground.water;
    } else return null;
    const cand = { type, mat: def.mat, x, z, y: base, yaw, w, h, d, windows: def.windows, floors: def.floors, floorH: def.floorH };
    if (this.snap) this._applySnap(cand, ignore);
    else cand.yaw = yaw;
    return this._resolveBase(cand, ignore, h);
  }

  _applySnap(c, ignore) {
    const R = Math.max(c.w, c.d) / 2 + 6;
    let best = null, bd = Infinity;
    for (const q of this.world.index.queryBox(c.x - R, c.z - R, c.x + R, c.z + R)) {
      if (ignore && ignore.has(q.id)) continue;
      if (q.noStack || q.type === 'suspension') continue;
      const [lx, lz] = toLocal(q, c.x, c.z);
      const dx = Math.max(0, Math.abs(lx) - q.w / 2), dz = Math.max(0, Math.abs(lz) - q.d / 2);
      const dist = Math.hypot(dx, dz);
      if (dist < bd) { bd = dist; best = q; }
    }
    if (best && bd < 2.5 + Math.max(c.w, c.d) / 2) {
      const q = best;
      const k = Math.round(wrapAngle(c.yaw - q.yaw) / HALF_PI);
      c.yaw = wrapAngle(q.yaw + k * HALF_PI);
      const odd = Math.abs(k) % 2 === 1;
      const hx = (odd ? c.d : c.w) / 2, hz = (odd ? c.w : c.d) / 2;
      let [lx, lz] = toLocal(q, c.x, c.z);
      const thr = 1.0 + 0.05 * Math.max(c.w, c.d);
      const snapAxis = (l, h, qh) => {
        let bestT = l, bestD = thr;
        for (const t of [qh + h, -qh - h, qh - h, -qh + h, 0]) {
          const dd = Math.abs(t - l);
          if (dd < bestD) { bestD = dd; bestT = t; }
        }
        return bestT;
      };
      lx = snapAxis(lx, hx, q.w / 2);
      lz = snapAxis(lz, hz, q.d / 2);
      [c.x, c.z] = toWorld(q, lx, lz);
      c.snappedTo = q.id;
      if (Math.abs(c.y - q.y) < 0.6) c.y = q.y;
    } else {
      // No piece to snap to: line up with the nearest street (the real grid
      // runs ~29° off east-west in Manhattan); the chosen rotation is added
      // on top in 15° steps, so 0° means "parallel to the street".
      const sy = this.walk?.streets?.nearestStreetYaw(c.x, c.z);
      if (sy !== null && sy !== undefined) {
        const rel = Math.round(wrapAngle(c.yaw) / (HALF_PI / 6)) * (HALF_PI / 6);
        c.yaw = wrapAngle(sy + rel);
        c.alignedToStreet = true;
        // snap position on a 0.5 m grid in the street's frame
        const cs = Math.cos(sy), sn = Math.sin(sy);
        const lx = Math.round((c.x * cs - c.z * sn) * 2) / 2, lz = Math.round((c.x * sn + c.z * cs) * 2) / 2;
        c.x = lx * cs + lz * sn; c.z = -lx * sn + lz * cs;
      } else {
        c.x = Math.round(c.x * 2) / 2;
        c.z = Math.round(c.z * 2) / 2;
        c.yaw = Math.round(c.yaw / (HALF_PI / 6)) * (HALF_PI / 6);
      }
    }
  }

  _resolveBase(c, ignore, userH) {
    const overWater = !this.terrain.isLand(c.x, c.z);
    const wc = waterCapable(c);
    let best = overWater ? (wc ? RIVERBED_Y : -Infinity) : 0;
    const fp = footprint(c);
    for (const q of this.world.index.queryPiece(c)) {
      if (q.noStack || (ignore && ignore.has(q.id))) continue;
      const top = q.y + q.h;
      if (top > c.y + 0.3) continue;
      if (top <= best) continue;
      const poly = clipPoly(fp, footprint(q));
      if (poly.length >= 3) best = top;
    }
    c.status = 'ok';
    c.msg = '';
    if (best === -Infinity) {
      c.y = WATER_Y;
      c.status = 'bad';
      c.msg = c.type === 'building' ? 'Buildings need a foundation in the river' : "Can't build on water — add a foundation or column first";
      return c;
    }
    c.y = best;
    c.h = userH;
    if (overWater && best === RIVERBED_Y) c.h = userH - RIVERBED_Y; // extend down to riverbed
    const hitQ = intersects(c, this.world.index, ignore);
    if (hitQ) { c.status = 'bad'; c.msg = 'Overlaps an existing piece'; return c; }
    // walking: never build a piece through your own body
    if (this.walk?.active) {
      const f = this.walk.feet;
      const cs = Math.cos(c.yaw), sn = Math.sin(c.yaw);
      const dx = f.x - c.x, dz = f.z - c.z;
      const lx = dx * cs - dz * sn, lz = dx * sn + dz * cs;
      const ox = Math.max(0, Math.abs(lx) - c.w / 2), oz = Math.max(0, Math.abs(lz) - c.d / 2);
      const vertical = c.y < f.y + 1.8 && c.y + c.h > f.y + 0.45;
      if (vertical && Math.hypot(ox, oz) < 0.4) { c.status = 'bad'; c.msg = "You're standing there — aim a little further away"; return c; }
    }
    // temporarily ignore during stability
    const st = quickStability(c, this.world.index, this.terrain);
    if (!st.ok) {
      c.status = 'warn';
      c.msg = st.reason === 'overhang' ? 'Unsupported overhang — this will collapse' : 'Nothing underneath — will fall';
    } else if (c.type !== 'building') {
      // simple slenderness preview for free-standing columns
      if (c.y === 0 || c.y === RIVERBED_Y) {
        const W = Math.min(c.w, c.d);
        if (c.h > 14 && c.h / W > 10) { c.status = 'warn'; c.msg = 'Too tall and thin — will topple'; }
      }
    } else if (c.h > 14 && c.h / Math.min(c.w, c.d) > 14 && c.y === 0) {
      c.status = 'warn'; c.msg = 'Too slender — will topple';
    }
    return c;
  }

  _primKey(c) {
    return [c.type, c.mat, c.w, c.h, c.d, c.windows, c.floors, c.floorH].join('|');
  }

  _showGhostFor(c) {
    this.shownCand = this.drag ? null : c;
    this.ghost.setPrims([{ prims: generatePrims(c), matrix: null }], this._primKey(c));
    this.ghost.place(c.x, c.y, c.z, c.yaw);
    this.ghost.setState(c.status);
    // up close (walking) the preview fades so it never fills the screen
    {
      const cam = this.env.camera.position;
      const cs = Math.cos(c.yaw), sn = Math.sin(c.yaw);
      const dx = cam.x - c.x, dz = cam.z - c.z;
      const lx = dx * cs - dz * sn, lz = dx * sn + dz * cs;
      const ox = Math.max(0, Math.abs(lx) - c.w / 2), oz = Math.max(0, Math.abs(lz) - c.d / 2);
      const oy = Math.max(0, c.y - cam.y, cam.y - (c.y + c.h));
      const d = Math.hypot(ox, oy, oz);
      this.ghost.mat.opacity = 0.45 * THREE.MathUtils.smoothstep(d, 0.8, 4) + 0.08;
    }
    this.ghost.show(true);
    const ro = document.querySelector('#props .seg .ro');
    if (ro) ro.textContent = c.alignedToStreet ? `${Math.round((wrapAngle(this.yaw) * 180) / Math.PI)}° · street` : `${Math.round((c.yaw * 180) / Math.PI)}°`;
    // label
    const P = new THREE.Vector3(c.x, c.y + c.h, c.z).project(this.env.camera);
    const sx = (P.x * 0.5 + 0.5) * window.innerWidth, sy = (-P.y * 0.5 + 0.5) * window.innerHeight;
    const dims = c.type === 'building'
      ? `${c.floors} floors · ${c.w.toFixed(1)} × ${c.d.toFixed(1)} m · ${c.h.toFixed(0)} m tall`
      : `L ${c.w.toFixed(2)} · H ${c.h.toFixed(2)} · D ${c.d.toFixed(2)} m`;
    this.label.innerHTML = `<b>${dims}</b>${c.msg ? `<span class="${c.status}">${c.msg}</span>` : ''}${c.y > 0.05 ? `<i>elev ${c.y.toFixed(2)} m</i>` : ''}`;
    this.label.style.display = P.z < 1 ? 'block' : 'none';
    this.label.style.transform = `translate(${Math.round(sx + 14)}px, ${Math.round(sy - 10)}px)`;
  }

  _updatePlacement() {
    const hit = this.pick();
    const c = this._candidateFromHit(hit, this.current);
    this.cand = c;
    if (!c) { this.ghost.show(false); this.label.style.display = 'none'; return; }
    this._showGhostFor(c);
  }

  // The preview IS the placement: a click commits exactly the candidate that
  // is on screen (no new raycast / snap at click time). Only if nothing has
  // been previewed yet (e.g. a click without moving) is it computed once here.
  _commitPlacement() {
    let c = this.ghost.group.visible ? this.shownCand : null;
    if (!c) { this._updatePlacement(); c = this.shownCand; }
    if (!c || c.status === 'bad') { if (c?.msg) this.ui.toast(c.msg, 'bad'); return; }
    this.world.snapshot();
    const p = { type: c.type, mat: c.mat, x: c.x, y: c.y, z: c.z, yaw: c.yaw, w: c.w, h: c.h, d: c.d };
    if (c.type === 'wall') p.windows = !!c.windows;
    if (c.type === 'building') { p.floors = c.floors; p.floorH = c.floorH; }
    this.world.addPiece(p);
    this.world.store.flush();
    this.afterChange(true);
    this._updatePlacement(); // re-preview immediately (the spot is now occupied)
  }

  afterChange(runPhysics) {
    if (runPhysics) this.world.settle();
    this.walk?.invalidate();
    this.world.store.flush();
    this.env.shadowDirty = true;
    if (this.selected && !(this.selected.kind === 'piece' ? this.world.pieces.has(this.selected.id) : this.world.roads.has(this.selected.id))) this.selected = null;
    this._updateSelBox();
    this.ui.refresh();
    this.ui.scheduleSave();
  }

  // ---------------------------------------------------------- select / move
  select(s) {
    this.selected = s;
    this._updateSelBox();
    this.ui.refresh();
  }

  _boxMatrix(p, pad = 0.04) {
    const m = pieceMatrix(p, new THREE.Matrix4());
    m.multiply(new THREE.Matrix4().makeScale(p.w + pad, p.h + pad, p.d + pad));
    return m;
  }

  _updateSelBox() {
    this.selBox.visible = false;
    this.roadLine.visible = false;
    const s = this.selected;
    if (!s) return;
    if (s.kind === 'piece') {
      const p = this.world.pieces.get(s.id);
      if (!p) return;
      this.selBox.matrix.copy(this._boxMatrix(p));
      this.selBox.visible = true;
    } else {
      const r = this.world.roads.get(s.id);
      if (!r) return;
      const pts = r._samples.map((q) => new THREE.Vector3(q.x, 0.3, q.z));
      this.roadLine.geometry.dispose();
      this.roadLine.geometry = new THREE.BufferGeometry().setFromPoints(pts);
      this.roadLine.visible = true;
    }
  }

  _updateHover() {
    const hit = this.pick();
    const p = hit.piece?.p;
    const hc = this.tool === 'demolish' ? 0xff5a5a : 0x5fd4ff;
    this.hovBox.material.color.setHex(hc);
    this.hovBox.material.opacity = 0.95;
    this.hovFill.material.color.setHex(hc);
    if (p && !(this.selected?.kind === 'piece' && this.selected.id === p.id && this.tool === 'select')) {
      this.hovBox.matrix.copy(this._boxMatrix(p, 0.08));
      this.hovFill.matrix.copy(this.hovBox.matrix);
      this.hovBox.visible = this.hovFill.visible = true;
      this.canvas.style.cursor = this.tool === 'demolish' ? 'crosshair' : 'pointer';
    } else {
      this.hovBox.visible = this.hovFill.visible = false;
      const r = this.tool === 'demolish' ? this.pickRoad(hit) : null;
      this.canvas.style.cursor = r ? 'crosshair' : (this.selected?.kind === 'piece' && p ? 'move' : 'default');
    }
    this.label.style.display = 'none';
  }

  _updateDrag() {
    const D = this.drag;
    if (!D.started) {
      if (Math.hypot(this.mouse.x - this.downAt.x, this.mouse.y - this.downAt.y) < 5) return;
      D.started = true;
      // lift the piece out of the world while moving
      this.world.store.remove(D.p.id);
      this.world.index.remove(D.p);
      this.world.store.flush();
      this.selBox.visible = false;
      D.ignore = new Set([D.p.id]);
    }
    const hit = this.pick();
    const def = { ...D.p, h: D.orig.h };
    if (D.orig.y < -1) def.h = D.orig.h + RIVERBED_Y; // unextend riverbed columns
    const c = this._candidateFromHit(hit, def, D.ignore);
    this.cand = c;
    if (!c) { this.ghost.show(false); return; }
    this._showGhostFor(c);
  }

  _endDrag() {
    const D = this.drag;
    this.drag = null;
    this.ghost.show(false);
    this.label.style.display = 'none';
    if (!D.started) return;
    const c = this.cand;
    const p = D.p;
    if (c && c.status !== 'bad') {
      // undo snapshot must reflect the pre-move state
      Object.assign(p, D.orig);
      this.world.index.insert(p);
      this.world.snapshot();
      this.world.index.remove(p);
      Object.assign(p, { x: c.x, y: c.y, z: c.z, yaw: c.yaw, h: c.h });
      this.world.refreshPiece(p);
      this.afterChange(true);
    } else {
      Object.assign(p, D.orig);
      this.world.refreshPiece(p);
      this.world.store.flush();
      if (c?.msg) this.ui.toast(c.msg, 'bad');
      this._updateSelBox();
    }
  }
  _cancelDrag() {
    const D = this.drag; this.drag = null;
    if (D?.started) { Object.assign(D.p, D.orig); this.world.refreshPiece(D.p); this.world.store.flush(); }
    this.ghost.show(false);
  }

  editSelected(changes) {
    const p = this.world.pieces.get(this.selected?.id);
    if (!p) return;
    const before = { ...p };
    const deps = 'h' in changes || 'floors' in changes || 'floorH' in changes ? this.world.dependents(p) : [];
    const oldTop = p.y + p.h;
    this.world.snapshot();
    Object.assign(p, changes);
    if (p.type === 'building') p.h = p.floors * p.floorH;
    const dh = p.y + p.h - oldTop;
    // test for overlaps with neighbours (ignoring the stack riding on top)
    const ignore = new Set([p.id, ...deps.map((d) => d.id)]);
    this.world.index.remove(p);
    const clash = intersects(p, this.world.index, ignore);
    this.world.index.insert(p);
    if (clash) this.ui.toast('Heads up — it now overlaps a neighbouring piece', 'warn');
    this.world.refreshPiece(p);
    if (dh) for (const q of deps) { q.y += dh; this.world.refreshPiece(q); }
    this.afterChange(true);
  }

  deleteSelected() {
    const s = this.selected;
    if (!s) return;
    if (s.kind === 'piece' && this.world.pieces.get(s.id)?.base) { this.ui.toast('That bridge is part of the base map', 'bad'); return; }
    this.world.snapshot();
    if (s.kind === 'piece') this.world.removePiece(s.id);
    else this.world.removeRoad(s.id);
    this.selected = null;
    this.afterChange(true);
  }

  duplicate() {
    const p = this.selected?.kind === 'piece' && this.world.pieces.get(this.selected.id);
    if (!p || !TOOL_DEFS[p.type]) return;
    const P = this.params[p.type];
    P.mat = p.mat; P.w = p.w; P.d = p.d;
    if (p.type === 'building') { P.floors = p.floors; P.floorH = p.floorH; }
    else P.h = p.y < -1 ? p.h + RIVERBED_Y : p.h;
    if (p.type === 'wall') P.windows = p.windows;
    this.yaw = p.yaw;
    this.setTool(p.type);
    this.ui.toast('Duplicating — click to place copies');
  }

  _demolish() {
    const hit = this.pick();
    if (hit.piece?.p.base) { this.ui.toast('That bridge is part of the base map', 'bad'); return; }
    if (hit.piece) {
      this.world.snapshot();
      this.world.removePiece(hit.piece.p.id);
      this.afterChange(true);
      this.hovBox.visible = this.hovFill.visible = false;
      return;
    }
    const r = this.pickRoad(hit);
    if (r) { this.world.snapshot(); this.world.removeRoad(r.id); this.afterChange(false); }
  }

  undo() { if (this.world.undo()) { this.selected = null; this.afterChange(false); this.ui.toast('Undo'); } }
  redo() { if (this.world.redo()) { this.selected = null; this.afterChange(false); this.ui.toast('Redo'); } }

  // ---------------------------------------------------------- roads
  _snapRoadPoint(p) {
    let best = null, bd = 12;
    for (const r of this.world.roads.values()) {
      for (const e of [r.pts[0], r.pts[r.pts.length - 1]]) {
        const d = Math.hypot(e[0] - p[0], e[1] - p[1]);
        if (d < bd) { bd = d; best = e; }
      }
    }
    // bridge deck ends
    for (const q of this.world.pieces.values()) {
      if (q.type !== 'abutment') continue;
      const [ex, ez] = toWorld(q, -q.w / 2, 0);
      const d = Math.hypot(ex - p[0], ez - p[1]);
      if (d < bd) { bd = d; best = [ex, ez]; }
    }
    return best ? [best[0], best[1]] : p;
  }

  _clearRoadPreview() {
    if (this.roadPreview) {
      this.env.scene.remove(this.roadPreview);
      this.roadPreview.traverse((o) => o.geometry?.dispose());
      this.roadPreview = null;
    }
  }

  _updateRoad() {
    const hit = this.pick();
    this.ghost.show(false);
    if (!hit.ground) return;
    let p = [hit.ground.x, hit.ground.z];
    const D = this.roadDraft;
    if (!D) {
      // hover marker
      this.label.style.display = 'block';
      this.label.innerHTML = `<b>Drag to draw a road</b>${hit.ground.water ? '<span class="bad">Roads need land — use the Bridge tool over water</span>' : ''}`;
      this.label.style.transform = `translate(${this.mouse.x + 14}px, ${this.mouse.y - 10}px)`;
      return;
    }
    const last = D.pts[D.pts.length - 1];
    const snapped = this._snapRoadPoint(p);
    if (D.straight || this.keys.has('ShiftLeft') || this.keys.has('ShiftRight')) {
      D.pts = [D.pts[0]];
      D.tail = snapped;
    } else {
      if (Math.hypot(p[0] - last[0], p[1] - last[1]) > 8) D.pts.push(p);
      D.tail = snapped;
    }
    const pts = [...D.pts];
    const lastP = pts[pts.length - 1];
    if (Math.hypot(D.tail[0] - lastP[0], D.tail[1] - lastP[1]) > 0.5) pts.push(D.tail);
    const road = { id: 0, pts, lanes: this.params.road.lanes, sidewalk: this.params.road.sidewalk };
    this._clearRoadPreview();
    if (pts.length >= 2) {
      const built = buildRoadMeshes(road, this.mats);
      const ok = roadValid(road, this.terrain);
      built.group.traverse((o) => { if (o.isMesh) o.material = this.ghost.mat; });
      this.ghost.setState(ok ? 'ok' : 'bad');
      this.roadPreview = built.group;
      this.env.scene.add(built.group);
      const len = built.samples.length ? built.samples[built.samples.length - 1].s : 0;
      this.label.style.display = 'block';
      this.label.innerHTML = `<b>${len.toFixed(0)} m road · ${road.lanes} lanes</b>${ok ? '' : '<span class="bad">Crosses water — use a bridge</span>'}<i>hold Shift for a straight road</i>`;
      this.label.style.transform = `translate(${this.mouse.x + 14}px, ${this.mouse.y - 10}px)`;
      D.road = road; D.ok = ok;
    }
  }

  _commitRoad() {
    const D = this.roadDraft;
    this.roadDraft = null;
    this._clearRoadPreview();
    this.label.style.display = 'none';
    if (!D || !D.road) return;
    const S = sampleRoad(D.road.pts, 2);
    const len = S.length ? S[S.length - 1].s : 0;
    if (len < 8) return;
    if (!D.ok) { this.ui.toast('Roads cannot cross water — build a bridge', 'bad'); return; }
    this.world.snapshot();
    this.world.addRoad({ pts: D.road.pts.map((q) => [+q[0].toFixed(2), +q[1].toFixed(2)]), lanes: D.road.lanes, sidewalk: D.road.sidewalk });
    this.afterChange(false);
  }

  // ---------------------------------------------------------- bridges
  _bridgePoint(hit) {
    if (!hit.ground) return null;
    return this._snapRoadPoint([hit.ground.x, hit.ground.z]);
  }

  _updateBridge() {
    const hit = this.pick();
    const p = this._bridgePoint(hit);
    if (!p) return;
    if (!this.bridgeA) {
      this.bridgeGhost.show(false);
      this.label.style.display = 'block';
      this.label.innerHTML = `<b>Click the first bank</b><i>${hit.ground.water ? 'over water' : 'on land'}</i>`;
      this.label.style.transform = `translate(${this.mouse.x + 14}px, ${this.mouse.y - 10}px)`;
      return;
    }
    const spec = this.world.buildBridgeSpec(this.bridgeA, p, this.params.bridge);
    const clash = spec.pieces.some((q) => intersects(q, this.world.index));
    const ok = !spec.errors.length && !clash;
    this.bridgeSpec = { spec, ok, clash };
    const list = spec.pieces.map((q) => ({ prims: generatePrims(q), matrix: pieceMatrix(q, new THREE.Matrix4()) }));
    this.bridgeGhost.setPrims(list, null);
    this.bridgeGhost.setState(ok ? 'ok' : 'bad');
    this.bridgeGhost.show(true);
    const nPiers = spec.pieces.filter((q) => q.type === 'pier').length;
    const info = this.params.bridge.style === 'suspension' ? '2 towers + cables' : `${nPiers} supports · ${spec.pieces.filter((q) => q.type === 'deck').length} spans`;
    this.label.style.display = 'block';
    this.label.innerHTML = `<b>${spec.L.toFixed(0)} m bridge · ${info}</b>${spec.errors.map((e) => `<span class="bad">${e}</span>`).join('')}${clash ? '<span class="bad">Blocked by an existing structure</span>' : ''}<i>click to finish · Esc to cancel</i>`;
    this.label.style.transform = `translate(${this.mouse.x + 14}px, ${this.mouse.y - 10}px)`;
  }

  _bridgeClick() {
    const hit = this.pick();
    const p = this._bridgePoint(hit);
    if (!p) return;
    if (!this.bridgeA) { this.bridgeA = p; this.bridgeSpec = null; this.refreshGhost(); return; }
    // commit the bridge exactly as previewed
    if (!this.bridgeGhost.group.visible || !this.bridgeSpec) this._updateBridge();
    const B = this.bridgeSpec;
    if (!B || !B.ok) { this.ui.toast(B?.spec.errors[0] || 'Bridge is blocked', 'bad'); return; }
    this.world.snapshot();
    for (const q of B.spec.pieces) this.world.addPiece(q);
    this.bridgeA = null;
    this.bridgeGhost.show(false);
    this.label.style.display = 'none';
    this.afterChange(true);
    this.ui.toast(`Bridge built — ${B.spec.L.toFixed(0)} m`);
  }
}

export { convexHull };
