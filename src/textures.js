// Procedural, tileable PBR texture generation (albedo / roughness / normal).
// Everything is generated at startup so the app needs no external assets.
import * as THREE from 'three';

// ---------- tileable value noise ----------
function makeRng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeNoise(seed) {
  const rng = makeRng(seed);
  const N = 256;
  const vals = new Float32Array(N * N);
  for (let i = 0; i < vals.length; i++) vals[i] = rng();
  const fade = (t) => t * t * (3 - 2 * t);
  // value noise with lattice period p (integer) so it tiles over [0,p)
  function noise(x, y, p) {
    const xi = Math.floor(x), yi = Math.floor(y);
    const xf = x - xi, yf = y - yi;
    const x0 = ((xi % p) + p) % p, y0 = ((yi % p) + p) % p;
    const x1 = (x0 + 1) % p, y1 = (y0 + 1) % p;
    const a = vals[(y0 & 255) * N + (x0 & 255)];
    const b = vals[(y0 & 255) * N + (x1 & 255)];
    const c = vals[(y1 & 255) * N + (x0 & 255)];
    const d = vals[(y1 & 255) * N + (x1 & 255)];
    const u = fade(xf), v = fade(yf);
    return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
  }
  // fbm in UV space [0,1), base frequency f (integer)
  function fbm(u, v, f, oct = 4, gain = 0.5) {
    let amp = 1, sum = 0, norm = 0, freq = f;
    for (let o = 0; o < oct; o++) {
      sum += amp * noise(u * freq, v * freq, freq);
      norm += amp;
      amp *= gain;
      freq *= 2;
    }
    return sum / norm;
  }
  return { noise, fbm, rng };
}

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

function heightToNormal(h, size, strength) {
  const out = new Uint8ClampedArray(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const xl = (x - 1 + size) % size, xr = (x + 1) % size;
      const yu = (y - 1 + size) % size, yd = (y + 1) % size;
      const dx = (h[y * size + xr] - h[y * size + xl]) * strength;
      const dy = (h[yd * size + x] - h[yu * size + x]) * strength;
      let nx = -dx, ny = dy, nz = 1;
      const l = Math.hypot(nx, ny, nz);
      nx /= l; ny /= l; nz /= l;
      const i = (y * size + x) * 4;
      out[i] = (nx * 0.5 + 0.5) * 255;
      out[i + 1] = (ny * 0.5 + 0.5) * 255;
      out[i + 2] = (nz * 0.5 + 0.5) * 255;
      out[i + 3] = 255;
    }
  }
  return out;
}

function toCanvas(data, size) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d');
  ctx.putImageData(new ImageData(data, size, size), 0, 0);
  return c;
}

function makeTex(canvas, srgb, aniso) {
  const t = new THREE.CanvasTexture(canvas);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  t.anisotropy = aniso;
  t.generateMipmaps = true;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.needsUpdate = true;
  return t;
}

// Generic builder: fn(u, v, x, y) -> [r,g,b (0..1), rough (0..1), height (0..1)]
function build(size, fn, normalStrength) {
  const albedo = new Uint8ClampedArray(size * size * 4);
  const rough = new Uint8ClampedArray(size * size * 4);
  const height = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const r = fn(u, v, x, y);
      const i = (y * size + x) * 4;
      albedo[i] = clamp01(r[0]) * 255;
      albedo[i + 1] = clamp01(r[1]) * 255;
      albedo[i + 2] = clamp01(r[2]) * 255;
      albedo[i + 3] = 255;
      const rr = clamp01(r[3]) * 255;
      rough[i] = rough[i + 1] = rough[i + 2] = rr;
      rough[i + 3] = 255;
      height[y * size + x] = r[4];
    }
  }
  return {
    albedo: toCanvas(albedo, size),
    rough: toCanvas(rough, size),
    normal: toCanvas(heightToNormal(height, size, normalStrength), size),
  };
}

// ---------------- material definitions ----------------
function concrete(size) {
  const n = makeNoise(11);
  return build(size, (u, v) => {
    const blot = n.fbm(u, v, 2, 5);
    const grain = n.noise(u * size * 0.5, v * size * 0.5, size * 0.5);
    const pores = n.noise(u * 96, v * 96, 96);
    const pore = pores > 0.86 ? (pores - 0.86) * 4 : 0;
    // faint formwork panel seams (texture spans 3m: seam at 1.5m)
    const seamV = Math.min(Math.abs(v - 0.5), v, 1 - v) < 0.0025 ? 1 : 0;
    const seamU = Math.min(u, 1 - u) < 0.002 ? 1 : 0;
    const seam = Math.max(seamV, seamU);
    let base = 0.55 + (blot - 0.5) * 0.08 + (grain - 0.5) * 0.05 - pore * 0.25 - seam * 0.08;
    return [base * 1.0, base * 0.99, base * 0.96, 0.82 + blot * 0.14 + pore * 0.1, blot * 0.25 + grain * 0.1 - pore * 0.6 - seam * 0.6];
  }, 2.2);
}

function brick(size) {
  const n = makeNoise(23);
  const cols = 9, rows = 27; // 2m tile: 9 bricks x 27 courses
  const rng = makeRng(5);
  const tint = [];
  for (let i = 0; i < cols * rows * 2; i++) tint.push([rng(), rng()]);
  return build(size, (u, v) => {
    const row = Math.floor(v * rows);
    const rowF = v * rows - row;
    const shift = row % 2 ? 0.5 : 0;
    let cu = u * cols + shift;
    const col = Math.floor(cu);
    const colF = cu - col;
    const mortarW = 0.045 * cols / 9, mortarH = 0.12;
    const inMortar = colF < mortarW || rowF < mortarH;
    const t = tint[((row * cols * 2) + ((col % cols) + cols) % cols) % tint.length];
    const fine = n.noise(u * 220, v * 220, 220);
    const mid = n.fbm(u, v, 16, 3);
    if (inMortar) {
      const m = 0.6 + (fine - 0.5) * 0.12;
      return [m, m * 0.97, m * 0.92, 0.95, -0.4 + fine * 0.05];
    }
    const k = 0.75 + t[0] * 0.35 + (mid - 0.5) * 0.25 + (fine - 0.5) * 0.12;
    const burnt = t[1] > 0.85 ? 0.65 : 1;
    const r = 0.43 * k * burnt, g = 0.17 * k * burnt * (0.9 + t[1] * 0.25), b = 0.11 * k * burnt;
    const edge = Math.min(colF - mortarW, 1 - colF, rowF - mortarH, 1 - rowF);
    const bevel = Math.min(1, edge * 30);
    return [r, g, b, 0.78 + fine * 0.15, 0.2 * bevel + fine * 0.08 + mid * 0.05];
  }, 3.0);
}

function wood(size) {
  const n = makeNoise(37);
  const planks = 8; // 1.2m tile, 0.15m planks
  const rng = makeRng(9);
  const pt = Array.from({ length: planks * 4 }, () => [rng(), rng()]);
  return build(size, (u, v) => {
    const p = Math.floor(u * planks);
    const pf = u * planks - p;
    const seg = Math.floor(v * 2 + (pt[p][1] > 0.5 ? 0.5 : 0)) ;
    const t = pt[(p * 4 + (seg & 3)) % pt.length];
    const grain = n.noise(u * 14 + t[0] * 7, v * 220, 220);
    const ring = Math.sin((u * 60 + n.fbm(u, v, 4, 3) * 6 + t[0] * 10) * Math.PI * 2) * 0.5 + 0.5;
    const k = 0.78 + t[0] * 0.3 + (grain - 0.5) * 0.18 + ring * 0.08;
    const seam = pf < 0.02 || pf > 0.98 ? 1 : 0;
    const endSeam = Math.abs(((v * 2 + (pt[p][1] > 0.5 ? 0.5 : 0)) % 1)) < 0.006 ? 1 : 0;
    const s = Math.max(seam, endSeam);
    const r = 0.46 * k, g = 0.34 * k, b = 0.24 * k;
    return [r * (1 - s * 0.55), g * (1 - s * 0.55), b * (1 - s * 0.55), 0.62 + grain * 0.2 + s * 0.2, grain * 0.15 + ring * 0.08 - s * 0.7];
  }, 2.5);
}

function steel(size) {
  const n = makeNoise(41);
  return build(size, (u, v) => {
    const brush = n.noise(u * 4, v * 380, 380) * 0.6 + n.noise(u * 9, v * 190, 190) * 0.4;
    const blot = n.fbm(u, v, 3, 4);
    const k = 0.62 + (brush - 0.5) * 0.06 + (blot - 0.5) * 0.08;
    return [k * 0.97, k * 0.99, k * 1.02, 0.28 + blot * 0.22 + brush * 0.08, brush * 0.1];
  }, 0.6);
}

function asphalt(size) {
  const n = makeNoise(53);
  return build(size, (u, v) => {
    const agg = n.noise(u * 300, v * 300, 300);
    const agg2 = n.noise(u * 150 + 7, v * 150 + 3, 150);
    const blot = n.fbm(u, v, 4, 4);
    const stone = agg > 0.78 ? (agg - 0.78) * 2.2 : 0;
    const k = 0.15 + (blot - 0.5) * 0.05 + stone * 0.35 + (agg2 - 0.5) * 0.04;
    return [k, k, k * 1.02, 0.88 + agg2 * 0.1 - stone * 0.2, stone * 0.8 + agg * 0.2];
  }, 3.0);
}

function rebar(size) {
  const n = makeNoise(61);
  return build(size, (u, v) => {
    const rust = n.fbm(u, v, 8, 5);
    const ribs = Math.sin(v * Math.PI * 2 * 64) * 0.5 + 0.5;
    const r = 0.32 + rust * 0.22, g = 0.2 + rust * 0.08, b = 0.14 + rust * 0.03;
    return [r, g, b, 0.55 + rust * 0.3, ribs * 0.5 + rust * 0.2];
  }, 2.0);
}

function terrain(size) {
  const n = makeNoise(77);
  return build(size, (u, v) => {
    const patch = n.fbm(u, v, 2, 6, 0.6);
    const blades = n.noise(u * 400, v * 400, 400);
    const blades2 = n.noise(u * 170 + 3, v * 170, 170);
    const pebble = n.noise(u * 240 + 9, v * 240 + 2, 240);
    const dirt = clamp01((0.5 - patch) * 2.2 + 0.15) * 0.75;
    const gk = 0.75 + (blades - 0.5) * 0.4 + (blades2 - 0.5) * 0.2;
    const gr = 0.27 * gk, gg = 0.31 * gk, gb = 0.16 * gk;
    const dk = 0.8 + (pebble - 0.5) * 0.4;
    const dr = 0.38 * dk, dg = 0.31 * dk, db = 0.23 * dk;
    const r = gr + (dr - gr) * dirt, g = gg + (dg - gg) * dirt, b = gb + (db - gb) * dirt;
    return [r, g, b, 0.9 + blades * 0.08, (1 - dirt) * blades * 0.5 + dirt * pebble * 0.4];
  }, 2.0);
}

function waterNormal(size) {
  const n = makeNoise(91);
  const h = new Float32Array(size * size);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const u = x / size, v = y / size;
    h[y * size + x] = n.fbm(u, v, 8, 4, 0.55) + n.noise(u * 24, v * 6, 24) * 0.15;
  }
  return toCanvas(heightToNormal(h, size, 7), size);
}

// ----------------------------------------------------------------
export function generateTextures(renderer) {
  const aniso = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  const defs = {
    concrete: [concrete(512), 3.0],
    brick: [brick(1024), 2.0],
    wood: [wood(512), 1.2],
    steel: [steel(512), 2.0],
    asphalt: [asphalt(512), 4.0],
    rebar: [rebar(256), 0.5],
    terrain: [terrain(1024), 40.0],
  };
  const out = {};
  for (const [k, [c, tile]] of Object.entries(defs)) {
    out[k] = {
      map: makeTex(c.albedo, true, aniso),
      roughnessMap: makeTex(c.rough, false, aniso),
      normalMap: makeTex(c.normal, false, aniso),
      canvas: c.albedo,
      tile,
    };
  }
  out.waterNormal = makeTex(waterNormal(256), false, aniso);
  return out;
}
