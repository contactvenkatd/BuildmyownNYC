// Material library. Box-projected ("triplanar-lite") UVs are computed in the
// shader from the instance's local frame, so one unit geometry can be scaled
// to any size via instancing without stretching textures.
import * as THREE from 'three';

const TRI_FRAG_CHUNKS = [
  'map_fragment',
  'roughnessmap_fragment',
  'metalnessmap_fragment',
  'normal_fragment_begin',
  'normal_fragment_maps',
];

function applyBoxUV(mat, tile, opts = {}) {
  const key = 'boxuv' + (opts.macro ? '-macro' : '') + (opts.streets ? '-streets' : '');
  mat.customProgramCacheKey = () => key;
  mat.userData.tile = tile;
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uTexScale = { value: 1 / tile };
    if (opts.streets) Object.assign(shader.uniforms, mat.userData.streetUniforms);
    mat.userData.shader = shader;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vTriPos;\nvarying vec3 vTriN;\nvarying vec3 vTriW;')
      .replace(
        '#include <worldpos_vertex>',
        `#include <worldpos_vertex>
        {
          mat4 triM = modelMatrix;
          #ifdef USE_INSTANCING
            triM = modelMatrix * instanceMatrix;
          #endif
          vec4 triW = triM * vec4( transformed, 1.0 );
          vec3 tax = normalize( triM[0].xyz );
          vec3 tay = normalize( triM[1].xyz );
          vec3 taz = normalize( triM[2].xyz );
          vTriPos = vec3( dot( triW.xyz, tax ), dot( triW.xyz, tay ), dot( triW.xyz, taz ) );
          vTriN = objectNormal;
          vTriW = triW.xyz;
        }`
      );
    let fs = shader.fragmentShader;
    for (const c of TRI_FRAG_CHUNKS) {
      const src = THREE.ShaderChunk[c].replace(/v(Map|NormalMap|RoughnessMap|MetalnessMap)Uv/g, 'triUv');
      fs = fs.replace(`#include <${c}>`, src);
    }
    const macro = opts.macro
      ? `
      float triHash(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
      float triVNoise(vec2 p){ vec2 i=floor(p); vec2 f=fract(p); f=f*f*(3.0-2.0*f);
        return mix(mix(triHash(i),triHash(i+vec2(1,0)),f.x), mix(triHash(i+vec2(0,1)),triHash(i+vec2(1,1)),f.x), f.y); }`
      : '';
    fs = fs.replace(
      'void main() {',
      `uniform float uTexScale;
      varying vec3 vTriPos;
      varying vec3 vTriN;
      varying vec3 vTriW;
      ${opts.streets ? STREET_UNIFORMS : ''}
      ${macro}
      void main() {
        vec3 triA = abs( vTriN );
        vec2 triUv = ( triA.x > triA.y && triA.x > triA.z ) ? vec2( vTriPos.z, vTriPos.y )
                   : ( ( triA.y > triA.z ) ? vec2( vTriPos.x, vTriPos.z ) : vec2( vTriPos.x, vTriPos.y ) );
        triUv *= uTexScale;`
    );
    if (opts.macro) {
      // break up tiling on large surfaces with low-frequency variation
      fs = fs.replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        {
          vec2 mp = vTriPos.xy;
          if ( triA.y > triA.z && triA.y > triA.x ) mp = vTriPos.xz;
          float m1 = triVNoise( mp * 0.0035 );
          float m2 = triVNoise( mp * 0.017 + 13.0 );
          float m3 = triVNoise( mp * 0.0009 + 71.0 );
          diffuseColor.rgb *= 0.78 + 0.34 * m1 * 0.6 + 0.2 * m2 ;
          diffuseColor.rgb = mix( diffuseColor.rgb, diffuseColor.rgb * vec3( 1.12, 1.0, 0.82 ), smoothstep( 0.45, 0.85, m3 ) );
        }`
      );
    }
    if (opts.streets) {
      fs = fs.replace('triUv *= uTexScale;', 'triUv *= uTexScale;\n        vec4 st = vec4(0.0);');
      fs = fs.replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        {
          vec2 suv = vec2((vTriW.x - uStreetBounds.x) / uStreetBounds.z, 1.0 - (vTriW.z - uStreetBounds.y) / uStreetBounds.z);
          st = texture2D(uStreetTex, suv);
          // parks read a little greener; distant streets show as asphalt where
          // the 3D street meshes are not streamed in
          diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(0.86, 1.07, 0.78), st.b * 0.7);
          float far = smoothstep(uNearR * 0.8, uNearR, distance(vTriW.xz, uCamPos.xz));
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.075, 0.075, 0.08), st.r * far * 0.9);
        }`
      );
      fs = fs.replace(
        '#include <tonemapping_fragment>',
        `{
          // cartographic map style at high altitude
          vec3 land = mix(uMapLand, uMapPark, st.b);
          vec3 col = mix(land, uMapStreet, st.r * 0.85);
          col = mix(col, uMapMajor, st.g);
          gl_FragColor.rgb = mix(gl_FragColor.rgb, col, uMapT);
        }
        #include <tonemapping_fragment>`
      );
    }
    shader.fragmentShader = fs;
  };
  return mat;
}

const STREET_UNIFORMS = `
  uniform sampler2D uStreetTex;
  uniform vec4 uStreetBounds;
  uniform vec3 uCamPos;
  uniform float uNearR;
  uniform float uMapT;
  uniform vec3 uMapLand, uMapPark, uMapStreet, uMapMajor;
`;

// shared uniforms driving the street texture + map style (set by StreetLayer / main)
export const mapUniforms = {
  uStreetTex: { value: (() => { const t = new THREE.DataTexture(new Uint8Array(4), 1, 1); t.needsUpdate = true; return t; })() },
  uStreetBounds: { value: new THREE.Vector4(0, 0, 1, 1) },
  uCamPos: { value: new THREE.Vector3() },
  uNearR: { value: 3000 },
  uMapT: { value: 0 },
  uMapLand: { value: new THREE.Color(0xebe8e1).convertSRGBToLinear() },
  uMapPark: { value: new THREE.Color(0xc4dcb4).convertSRGBToLinear() },
  uMapStreet: { value: new THREE.Color(0xffffff).convertSRGBToLinear() },
  uMapMajor: { value: new THREE.Color(0xf6d58a).convertSRGBToLinear() },
  uMapWater: { value: new THREE.Color(0xa9cbe3).convertSRGBToLinear() },
};

// Blend a material toward a flat map colour at high altitude
function mapOverride(mat, colorUniform) {
  mat.customProgramCacheKey = () => 'mapover';
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uMapT = mapUniforms.uMapT;
    shader.uniforms.uMapCol = colorUniform;
    shader.fragmentShader = shader.fragmentShader
      .replace('void main() {', 'uniform float uMapT;\nuniform vec3 uMapCol;\nvoid main() {')
      .replace('#include <tonemapping_fragment>', 'gl_FragColor.rgb = mix(gl_FragColor.rgb, uMapCol, uMapT);\n#include <tonemapping_fragment>');
  };
}

export const MATERIAL_INFO = {
  steel: { label: 'Steel', density: 2.0 },
  concrete: { label: 'Concrete', density: 2.4 },
  wood: { label: 'Wood', density: 0.6 },
  brick: { label: 'Brick', density: 1.9 },
  glass: { label: 'Glass', density: 1.2 },
  asphalt: { label: 'Asphalt', density: 2.3 },
  rebar: { label: 'Rebar', density: 0.6 },
};
export const PALETTE = ['steel', 'concrete', 'wood', 'brick', 'glass', 'asphalt', 'rebar'];

export function createMaterials(tex) {
  const M = {};
  const std = (name, t, params, opts) => {
    const m = new THREE.MeshStandardMaterial({
      map: t.map,
      roughnessMap: t.roughnessMap,
      normalMap: t.normalMap,
      roughness: 1,
      metalness: 0,
      ...params,
    });
    m.name = name;
    applyBoxUV(m, t.tile, opts);
    M[name] = m;
    return m;
  };

  std('concrete', tex.concrete, { normalScale: new THREE.Vector2(0.5, 0.5) });
  std('concreteLight', tex.concrete, { color: 0xf2efe8, normalScale: new THREE.Vector2(0.35, 0.35) });
  std('brick', tex.brick, { normalScale: new THREE.Vector2(1.1, 1.1) });
  std('wood', tex.wood, { normalScale: new THREE.Vector2(0.6, 0.6) });
  std('steel', tex.steel, { color: 0xb8bec6, metalness: 1, normalScale: new THREE.Vector2(0.15, 0.15), envMapIntensity: 1.1 });
  std('steelDark', tex.steel, { color: 0x4b525a, metalness: 0.85, normalScale: new THREE.Vector2(0.1, 0.1) });
  std('asphalt', tex.asphalt, { normalScale: new THREE.Vector2(0.6, 0.6) });
  std('rebar', tex.rebar, { metalness: 0.65, normalScale: new THREE.Vector2(0.8, 0.8) });
  {
    const t = new THREE.MeshStandardMaterial({ map: tex.terrain.map, roughnessMap: tex.terrain.roughnessMap, normalMap: tex.terrain.normalMap, roughness: 1, metalness: 0, normalScale: new THREE.Vector2(0.7, 0.7) });
    t.name = 'terrain';
    t.userData.streetUniforms = mapUniforms;
    applyBoxUV(t, tex.terrain.tile, { macro: true, streets: true });
    M.terrain = t;
  }
  std('bank', tex.concrete, { color: 0x8f8a80, normalScale: new THREE.Vector2(1.2, 1.2) }, { macro: true });

  // Curtain-wall glass: transparent with strong fresnel env reflections.
  M.glass = new THREE.MeshPhysicalMaterial({
    color: 0x9fc2d6,
    metalness: 0.15,
    roughness: 0.04,
    transparent: true,
    opacity: 0.42,
    envMapIntensity: 1.6,
    specularIntensity: 1,
    ior: 1.5,
    depthWrite: false,
    side: THREE.FrontSide,
  });
  M.glass.name = 'glass';

  // Opaque reflective window panes (cheap, used for punched windows).
  M.windowGlass = new THREE.MeshStandardMaterial({
    color: 0x1c2a36, metalness: 0.9, roughness: 0.06, envMapIntensity: 1.4,
  });
  // simplified far-LOD facade for glass towers seen from map distance
  M.massGlass = new THREE.MeshStandardMaterial({ color: 0x6f8798, metalness: 0.35, roughness: 0.3, envMapIntensity: 1.2 });
  M.frame = new THREE.MeshStandardMaterial({ color: 0x2e3338, metalness: 0.8, roughness: 0.38 });
  M.paintWhite = new THREE.MeshStandardMaterial({ color: 0xe8e8e2, roughness: 0.55, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 });
  M.paintYellow = new THREE.MeshStandardMaterial({ color: 0xe0b12a, roughness: 0.55, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 });
  M.paint = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.55, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 });
  M.cable = new THREE.MeshStandardMaterial({ color: 0x9a3b2e, metalness: 0.6, roughness: 0.45 });
  M.lamp = new THREE.MeshStandardMaterial({ color: 0xfff4dc, emissive: 0xfff1d0, emissiveIntensity: 0.6 });

  // road surfaces sit on terrain; nudge depth to avoid z-fighting
  M.roadAsphalt = M.asphalt.clone();
  applyBoxUV(M.roadAsphalt, tex.asphalt.tile);
  M.roadAsphalt.polygonOffset = true;
  M.roadAsphalt.polygonOffsetFactor = -2;
  M.roadAsphalt.polygonOffsetUnits = -2;

  M.water = new THREE.MeshStandardMaterial({
    color: 0x1d3a44,
    roughness: 0.07,
    metalness: 0.0,
    normalMap: tex.waterNormal,
    normalScale: new THREE.Vector2(0.35, 0.35),
    envMapIntensity: 1.15,
  });
  mapOverride(M.water, mapUniforms.uMapWater);

  M.ghost = new THREE.MeshStandardMaterial({
    color: 0x5fd4ff, emissive: 0x1c6f8f, emissiveIntensity: 0.6,
    transparent: true, opacity: 0.45, roughness: 0.4, depthWrite: false,
  });
  return M;
}

// Small swatch canvases for the UI palette
export function swatchFor(name, tex) {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d');
  if (name === 'glass') {
    const gr = g.createLinearGradient(0, 0, 64, 64);
    gr.addColorStop(0, '#d7ecf5'); gr.addColorStop(0.45, '#7fa6bb'); gr.addColorStop(0.55, '#a9cadb'); gr.addColorStop(1, '#3f6478');
    g.fillStyle = gr; g.fillRect(0, 0, 64, 64);
    g.strokeStyle = 'rgba(40,45,50,.9)'; g.lineWidth = 3;
    g.strokeRect(1.5, 1.5, 61, 61); g.beginPath(); g.moveTo(32, 0); g.lineTo(32, 64); g.moveTo(0, 32); g.lineTo(64, 32); g.stroke();
    return c;
  }
  const src = tex[name].canvas;
  const crop = name === 'brick' ? 0.35 : name === 'wood' ? 0.6 : 0.5;
  g.drawImage(src, 0, 0, src.width * crop, src.height * crop, 0, 0, 64, 64);
  if (name === 'steel') {
    const gr = g.createLinearGradient(0, 0, 64, 64);
    gr.addColorStop(0, 'rgba(255,255,255,.35)'); gr.addColorStop(0.5, 'rgba(255,255,255,0)'); gr.addColorStop(1, 'rgba(0,0,0,.25)');
    g.fillStyle = gr; g.fillRect(0, 0, 64, 64);
  }
  return c;
}
