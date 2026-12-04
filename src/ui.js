// DOM UI: toolbar, material palette, contextual properties, settings, toasts.
import { TOOL_DEFS } from './pieces.js';
import { PALETTE, MATERIAL_INFO, swatchFor } from './materials.js';
import { QUALITY } from './env.js';
import { LOCATIONS } from './terrain.js';

const ICONS = {
  select: '<path d="M5 3l12 8-5 1.3 3 6.2-2.4 1.1-3-6.2L5 17z"/>',
  foundation: '<path d="M3 14h18v4H3z"/><path d="M5 11h14v3H5z" opacity=".55"/>',
  slab: '<path d="M2 12l10-5 10 5-10 5z"/><path d="M2 12v2l10 5 10-5v-2l-10 5z" opacity=".55"/>',
  wall: '<path d="M4 4h16v16H4z" opacity=".35"/><path d="M4 4h16v16H4zM4 9h16M4 14h16M10 4v5M15 9v5M8 14v6M14 14v6" fill="none" stroke="currentColor" stroke-width="1.6"/>',
  column: '<path d="M8 3h8v2h-2.5v14H16v2H8v-2h2.5V5H8z"/>',
  beam: '<path d="M2 8h20v2H13v4h9v2H2v-2h9v-4H2z"/>',
  building: '<path d="M5 21V5l7-3 7 3v16z" opacity=".35"/><path d="M5 21V5l7-3 7 3v16zM8 8h2M14 8h2M8 12h2M14 12h2M8 16h2M14 16h2" fill="none" stroke="currentColor" stroke-width="1.6"/>',
  road: '<path d="M7 21L10 3h4l3 18z" opacity=".4"/><path d="M12 5v3M12 11v3M12 17v3" stroke="currentColor" stroke-width="1.6"/>',
  bridge: '<path d="M2 14h20v2H2z"/><path d="M5 16v5M19 16v5M12 16v5" stroke="currentColor" stroke-width="2"/><path d="M2 13c5-7 15-7 20 0" fill="none" stroke="currentColor" stroke-width="1.6"/>',
  demolish: '<path d="M6 7h12l-1 14H7zM9 7V4h6v3M4 7h16" fill="none" stroke="currentColor" stroke-width="1.8"/>',
};

const TOOLS = [
  ['select', 'Select / Move', 'V'],
  ...Object.entries(TOOL_DEFS).map(([k, d]) => [k, d.label, d.key]),
  ['road', 'Road', '7'],
  ['bridge', 'Bridge', '8'],
  ['demolish', 'Demolish', 'X'],
];

const $ = (s) => document.querySelector(s);
const fmt = (v) => (Math.abs(v) >= 10 ? v.toFixed(1) : v.toFixed(2));

export class UI {
  constructor(ctx) {
    Object.assign(this, ctx); // editor, world, env, tex, flyTo, governor
    this._saveTimer = null;
    this.buildToolbar();
    this.buildPalette();
    this.buildSettings();
    // clicking UI must never steal the keyboard from the camera (arrows/WASD)
    document.addEventListener('click', (e) => { const b = e.target.closest?.('button'); if (b) b.blur(); });
    document.addEventListener('change', (e) => { if (e.target.matches?.('select, input[type=checkbox], input[type=range]')) e.target.blur(); });
    this.refresh();
  }

  buildToolbar() {
    const tb = $('#toolbar');
    tb.innerHTML = TOOLS.map(([id, label, key]) =>
      `<button data-tool="${id}" title="${label} (${key})"><svg viewBox="0 0 24 24" fill="currentColor">${ICONS[id]}</svg><span>${label.split(' ')[0]}</span><kbd>${key}</kbd></button>`
    ).join('');
    tb.querySelectorAll('button').forEach((b) => b.addEventListener('click', () => this.editor.setTool(b.dataset.tool)));
    const wb = document.createElement('button');
    wb.id = 'walk-btn';
    wb.title = 'Walk mode (F)';
    wb.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="13" cy="4" r="2" fill="currentColor"/><path d="M10 21l2-6 3 3v5M8 12l3-4 4 1 2 4M12 15l-1-6"/></svg><span>Walk</span><kbd>F</kbd>';
    wb.addEventListener('click', () => this.walk?.toggle());
    tb.appendChild(wb);
  }

  buildPalette() {
    const pal = $('#palette');
    pal.innerHTML = '';
    for (const m of PALETTE) {
      const b = document.createElement('button');
      b.dataset.mat = m;
      b.title = MATERIAL_INFO[m].label;
      const cv = swatchFor(m, this.tex);
      cv.className = 'sw';
      b.appendChild(cv);
      const s = document.createElement('span');
      s.textContent = MATERIAL_INFO[m].label;
      b.appendChild(s);
      b.addEventListener('click', () => this.editor.setMaterial(m));
      pal.appendChild(b);
    }
  }

  buildSettings() {
    const q = $('#quality');
    q.innerHTML = `<option value="auto">Auto</option>` + Object.entries(QUALITY).map(([k, v]) => `<option value="${k}">${v.label}</option>`).join('');
    q.value = 'auto';
    q.addEventListener('change', () => {
      this.governor.enabled = q.value === 'auto';
      this.env.setQuality(q.value === 'auto' ? 'medium' : q.value);
      this.toast(`Quality: ${q.options[q.selectedIndex].text}`);
    });
    const tod = $('#tod');
    let todTimer = null;
    tod.addEventListener('input', () => {
      $('#tod-val').textContent = this.fmtTime(+tod.value);
      clearTimeout(todTimer);
      todTimer = setTimeout(() => this.env.setTimeOfDay(+tod.value), 30);
    });
    $('#tod-val').textContent = this.fmtTime(+tod.value);
    const loc = $('#locations');
    const boroughs = [...new Set(LOCATIONS.map((l) => l.borough))];
    loc.innerHTML = `<button class="map-btn" data-map="1">Whole city (map)</button>` + boroughs.map((bo) =>
      `<div class="bor"><em>${bo}</em>${LOCATIONS.map((l, i) => l.borough === bo ? `<button data-i="${i}">${l.name}</button>` : '').join('')}</div>`).join('');
    loc.querySelectorAll('button[data-i]').forEach((b) => b.addEventListener('click', () => this.flyTo(LOCATIONS[+b.dataset.i])));
    loc.querySelector('[data-map]').addEventListener('click', () => this.flyTo('map'));
    $('#btn-undo').onclick = () => this.editor.undo();
    $('#btn-redo').onclick = () => this.editor.redo();
    $('#btn-export').onclick = () => this.exportWorld();
    $('#btn-import').onclick = () => $('#file-import').click();
    $('#file-import').addEventListener('change', (e) => this.importWorld(e.target.files[0]));
    $('#btn-new').onclick = () => {
      if (!confirm('Clear the whole map? (You can undo this.)')) return;
      this.world.snapshot();
      this.world.clear();
      this.editor.afterChange(false);
    };
    $('#btn-help').onclick = () => $('#help').classList.toggle('show');
    $('#help-close').onclick = () => { $('#help').classList.remove('show'); try { localStorage.setItem('nyc-sandbox-help', '1'); } catch { /* */ } };
    let seen = null;
    try { seen = localStorage.getItem('nyc-sandbox-help'); } catch { /* */ }
    if (!seen) $('#help').classList.add('show');
    $('#settings-toggle').onclick = () => $('#settings').classList.toggle('collapsed');
  }

  fmtTime(h) {
    const hh = Math.floor(h), mm = Math.round((h - hh) * 60);
    return `${((hh + 11) % 12) + 1}:${String(mm).padStart(2, '0')} ${hh < 12 ? 'AM' : 'PM'}`;
  }

  hudHTML() {
    const E = this.editor, W = this.walk;
    const k = (s) => `<kbd>${s}</kbd>`;
    const move = `${k('W A S D')} move · ${k('Space')}/${k('C')} up/down · ${k('← →')} turn · ${k('↑ ↓')} tilt`;
    if (W?.active) {
      const act = TOOL_DEFS[E.tool] ? 'click to place where the cursor points'
        : E.tool === 'select' ? 'click a piece to select · pick a material or 1–8 to build'
        : E.tool === 'demolish' ? 'click a piece to remove it' : 'click to use the tool';
      return `${act} · ${k('W A S D')} walk · ${k('← →')}/${k('Q E')} turn · ${k('↑ ↓')} look · ${k('Right-drag')} look · ${k('Shift')} run · ${k('Space')} jump · ${k('F')} fly`;
    }
    const cam = `${move} · ${k('Right-drag')} orbit · ${k('Scroll')} zoom`;
    if (TOOL_DEFS[E.tool]) return `Click to place · ${k('R')} rotate · ${k('[ ]')} height · ${k('G')} snap · ${k('Right-click')} back to Select · ${cam}`;
    if (E.tool === 'road') return `Drag to draw · ${k('Shift')} straight · ${k('Right-click')} back to Select · ${cam}`;
    if (E.tool === 'bridge') return `Click both banks · ${k('Right-click')} cancel · ${cam}`;
    if (E.tool === 'demolish') return `Click a piece to remove it · ${k('Right-click')} back to Select · ${cam}`;
    return `Hover + click to select · drag a selected piece to move it · ${cam} · ${k('F')} walk`;
  }

  setWalk(on) {
    document.body.classList.toggle('walking', on);
    this.toast(on ? 'Walk mode — WASD to walk, arrow keys to look, F to fly' : 'Fly camera');
    this.refresh();
  }

  setQualityLabel(q) {
    this.toast(`Frame rate low — quality lowered to ${QUALITY[q].label}`);
  }

  // ------------------------------------------------------------ properties panel
  refresh() {
    const E = this.editor;
    document.querySelectorAll('#toolbar button[data-tool]').forEach((b) => b.classList.toggle('active', b.dataset.tool === E.tool));
    const wb = document.getElementById('walk-btn');
    if (wb) wb.classList.toggle('active', !!this.walk?.active);
    const hud = document.getElementById('hud');
    if (hud) hud.innerHTML = this.hudHTML();
    // palette: always clickable. Highlight the material that a click would affect.
    let activeMat = null;
    if (TOOL_DEFS[E.tool]) activeMat = E.current.mat;
    else if (E.tool === 'bridge') activeMat = E.params.bridge.mat;
    else if (E.tool === 'select' && E.selected?.kind === 'piece') activeMat = this.world.pieces.get(E.selected.id)?.mat;
    const pal = $('#palette');
    pal.classList.remove('disabled');
    pal.querySelectorAll('button').forEach((b) => {
      b.classList.toggle('active', b.dataset.mat === activeMat);
      b.disabled = false;
    });
    $('#snap-state').textContent = E.snap ? 'on' : 'off';
    $('#snap-state').className = E.snap ? 'on' : '';

    const panel = $('#props');
    if (panel.contains(document.activeElement) && document.activeElement.type === 'range') return;
    panel.innerHTML = this.propsHTML();
    this.bindProps(panel);
  }

  slider(id, label, val, min, max, step, unit = 'm') {
    return `<label class="row"><span>${label}</span><input type="range" data-k="${id}" min="${min}" max="${max}" step="${step}" value="${val}"><input type="number" data-k="${id}" min="${min}" max="${max}" step="${step}" value="${+(+val).toFixed(2)}"><em>${unit}</em></label>`;
  }
  seg(id, label, val, options) {
    return `<div class="row"><span>${label}</span><div class="seg">${options.map(([v, t]) => `<button data-seg="${id}" data-v="${v}" class="${String(v) === String(val) ? 'on' : ''}">${t}</button>`).join('')}</div></div>`;
  }
  toggle(id, label, val) {
    return `<label class="row toggle"><span>${label}</span><input type="checkbox" data-k="${id}" ${val ? 'checked' : ''}><i></i></label>`;
  }

  propsHTML() {
    const E = this.editor;
    const t = E.tool;
    if (TOOL_DEFS[t]) {
      const P = E.current, D = TOOL_DEFS[t];
      let h = `<h3>${D.label}</h3><p class="hint">${D.hint}</p>`;
      if (t === 'building') {
        h += this.slider('floors', 'Floors', P.floors, 1, 80, 1, '');
        h += this.slider('floorH', 'Floor height', P.floorH, 2.8, 6, 0.1);
        h += this.slider('w', 'Width', P.w, 6, 120, 0.5);
        h += this.slider('d', 'Depth', P.d, 6, 120, 0.5);
      } else {
        h += this.slider('w', 'Length', P.w, 0.1, 60, 0.05);
        h += this.slider('h', 'Height', P.h, 0.1, 60, 0.05);
        h += this.slider('d', 'Depth', P.d, 0.1, 60, 0.05);
      }
      if (t === 'wall') h += this.toggle('windows', 'Windows', P.windows);
      h += `<div class="row"><span>Rotation</span><div class="seg"><button data-act="rotl" title="Rotate left (⇧R)">↶ 15°</button><button class="ro">${Math.round((E.yaw * 180) / Math.PI)}°</button><button data-act="rotr" title="Rotate right (R)">15° ↷</button></div></div>`;
      h += `<p class="keys"><kbd>R</kbd> rotate <kbd>[</kbd><kbd>]</kbd> height <kbd>G</kbd> snap · <kbd>Right-click</kbd> or <kbd>Esc</kbd> back to Select</p>`;
      return h;
    }
    if (t === 'road') {
      const P = E.params.road;
      return `<h3>Road</h3><p class="hint">Drag across land to lay a paved road. Ends snap to other roads and bridge ramps.</p>`
        + this.seg('lanes', 'Lanes', P.lanes, [[2, '2'], [4, '4']])
        + this.toggle('sidewalk', 'Sidewalks', P.sidewalk)
        + `<p class="keys">Hold <kbd>Shift</kbd> for a straight road</p>`;
    }
    if (t === 'bridge') {
      const P = E.params.bridge;
      let h = `<h3>Bridge</h3><p class="hint">Click one bank, then the other. Supports are generated down to the riverbed — every span rests on something.</p>`;
      h += this.seg('style', 'Type', P.style, [['girder', 'Girder'], ['suspension', 'Suspension']]);
      h += this.seg('lanes', 'Lanes', P.lanes, [[2, '2'], [4, '4']]);
      h += this.slider('elevation', 'Deck height', P.elevation, 3.5, 60, 0.5);
      if (P.style === 'girder') h += this.slider('spacing', 'Max span', P.spacing, 20, 90, 1);
      h += `<p class="hint small">Palette: Steel or Concrete sets the structure.</p>`;
      return h;
    }
    if (t === 'demolish') return `<h3>Demolish</h3><p class="hint">Click a piece or road to remove it. Anything that loses its support will collapse.</p>`;
    // select
    const s = E.selected;
    if (s?.kind === 'piece') {
      const p = this.world.pieces.get(s.id);
      if (!p) return '';
      const name = p.baseName || TOOL_DEFS[p.type]?.label || { pier: 'Bridge support', deck: 'Bridge span', abutment: 'Bridge ramp', suspension: 'Suspension bridge' }[p.type];
      let h = `<h3>${name}</h3><p class="hint">${p.base ? 'Part of the base map · ' : ''}${MATERIAL_INFO[p.mat]?.label || ''} · base ${fmt(p.y)} m · top ${fmt(p.y + p.h)} m</p>`;
      if (!p.bridge) {
        if (p.type === 'building') {
          h += this.slider('floors', 'Floors', p.floors, 1, 80, 1, '');
          h += this.slider('floorH', 'Floor height', p.floorH, 2.8, 6, 0.1);
          h += this.slider('w', 'Width', p.w, 6, 120, 0.5);
          h += this.slider('d', 'Depth', p.d, 6, 120, 0.5);
        } else {
          h += this.slider('w', 'Length', p.w, 0.1, 60, 0.05);
          h += this.slider('h', 'Height', p.h, 0.1, 80, 0.05);
          h += this.slider('d', 'Depth', p.d, 0.1, 60, 0.05);
        }
        if (p.type === 'wall') h += this.toggle('windows', 'Windows', p.windows);
        h += `<div class="row"><span>Rotation</span><div class="seg"><button data-act="rotl" title="Rotate left (⇧R)">↶ 15°</button><button class="ro">${Math.round((p.yaw * 180) / Math.PI)}°</button><button data-act="rotr" title="Rotate right (R)">15° ↷</button></div></div>`;
      }
      h += `<div class="actions">${!p.bridge ? '<button data-act="dup">Duplicate <kbd>⌘D</kbd></button>' : ''}${p.base ? '' : '<button data-act="del" class="danger">Delete <kbd>⌫</kbd></button>'}</div>`;
      h += `<p class="keys">Drag it to move · <kbd>R</kbd> rotate · <kbd>Esc</kbd> or <kbd>Right-click</kbd> to deselect</p>`;
      return h;
    }
    if (s?.kind === 'road') {
      const r = this.world.roads.get(s.id);
      if (!r) return '';
      const len = r._samples.length ? r._samples[r._samples.length - 1].s : 0;
      return `<h3>Road</h3><p class="hint">${r.lanes} lanes · ${len.toFixed(0)} m${r.sidewalk ? ' · sidewalks' : ''}</p><div class="actions"><button data-act="del" class="danger">Delete <kbd>⌫</kbd></button></div>`;
    }
    if (this.walk?.active) return `<h3>Walking</h3><p class="hint">You're on foot. WASD walks and the arrow keys (or right-drag) turn and look. To build, pick a material below or a tool on the left (1–8), then click where the cursor points. Press F to fly again.</p>`;
    return `<h3>Select</h3><p class="hint">Hover a piece to highlight it and click to select it. Drag a selected piece to move it, or edit it here.</p>
      <p class="keys">Pick a tool on the left, or press <kbd>1</kbd>–<kbd>8</kbd>, to build. <kbd>F</kbd> walks on foot.</p>`;
  }

  bindProps(panel) {
    const E = this.editor;
    const target = () => {
      if (E.tool === 'select') return null;
      if (TOOL_DEFS[E.tool]) return E.current;
      return E.params[E.tool];
    };
    const apply = (k, v, final) => {
      const T = target();
      if (T) { T[k] = v; E.refreshGhost(); if (final) this.refresh(); return; }
      if (final && E.selected?.kind === 'piece') {
        const p = this.world.pieces.get(E.selected.id);
        if (!p) return;
        if (k === 'h' && p.y < -1) v = v; // riverbed pieces keep full height
        E.editSelected({ [k]: v });
      }
    };
    panel.querySelectorAll('input[type=range]').forEach((inp) => {
      const num = panel.querySelector(`input[type=number][data-k="${inp.dataset.k}"]`);
      inp.addEventListener('input', () => { num.value = (+inp.value).toFixed(inp.step < 1 ? 2 : 0); apply(inp.dataset.k, +inp.value, false); });
      inp.addEventListener('change', () => { apply(inp.dataset.k, +inp.value, true); inp.blur(); });
    });
    panel.querySelectorAll('input[type=number]').forEach((inp) => {
      inp.addEventListener('change', () => {
        const v = Math.min(+inp.max, Math.max(+inp.min, +inp.value || +inp.min));
        apply(inp.dataset.k, v, true);
      });
    });
    panel.querySelectorAll('input[type=checkbox]').forEach((inp) => inp.addEventListener('change', () => apply(inp.dataset.k, inp.checked, true)));
    panel.querySelectorAll('[data-seg]').forEach((b) => b.addEventListener('click', () => {
      const raw = b.dataset.v;
      apply(b.dataset.seg, isNaN(+raw) ? raw : +raw, true);
    }));
    panel.querySelectorAll('[data-act]').forEach((b) => b.addEventListener('click', () => {
      const a = b.dataset.act;
      if (a === 'rotl') E.rotate(-1);
      if (a === 'rotr') E.rotate(1);
      if (a === 'del') E.deleteSelected();
      if (a === 'dup') E.duplicate();
      this.refresh();
    }));
  }

  // ------------------------------------------------------------ misc
  toast(msg, kind = '') {
    const t = document.createElement('div');
    t.className = 'toast ' + kind;
    t.textContent = msg;
    $('#toasts').appendChild(t);
    setTimeout(() => t.classList.add('out'), 2600);
    setTimeout(() => t.remove(), 3100);
  }

  scheduleSave() {
    clearTimeout(this._saveTimer);
    this._saveTimer = setTimeout(() => this.world.save(), 800);
  }

  exportWorld() {
    const blob = new Blob([JSON.stringify(this.world.serialize())], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `manhattan-sandbox-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  async importWorld(file) {
    if (!file) return;
    try {
      const data = JSON.parse(await file.text());
      this.world.snapshot();
      this.world.load(data);
      this.editor.afterChange(false);
      this.toast('World loaded');
    } catch {
      this.toast('Could not read that file', 'bad');
    }
  }

  stats(fps, info, store, world) {
    $('#stats').textContent = `${fps.toFixed(0)} fps · ${info.render.calls} draws · ${(info.render.triangles / 1000).toFixed(0)}k tris · ${world.pieces.size} pieces · ${world.roads.size} roads`;
  }
}
