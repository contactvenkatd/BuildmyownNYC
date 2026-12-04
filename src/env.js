// Rendering environment: renderer, physically-based sky baked to a cubemap +
// PMREM (image-based lighting & reflections), sun with a camera-following
// shadow frustum that only re-renders when something changes, optional GTAO,
// and adaptive resolution to hold 60fps on integrated GPUs.
import * as THREE from 'three';
import { Sky } from 'three/addons/objects/Sky.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { GTAOPass } from 'three/addons/postprocessing/GTAOPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';

export const QUALITY = {
  low: { label: 'Low', maxDpr: 1.0, shadow: 1024, ao: false, msaa: 0 },
  medium: { label: 'Medium', maxDpr: 1.5, shadow: 2048, ao: 'half', msaa: 4 },
  high: { label: 'High', maxDpr: 2.0, shadow: 4096, ao: 'full', msaa: 4 },
};

export class Environment {
  constructor(canvas) {
    const r = (this.renderer = new THREE.WebGLRenderer({
      canvas, antialias: true, powerPreference: 'high-performance', stencil: false,
    }));
    r.outputColorSpace = THREE.SRGBColorSpace;
    r.toneMapping = THREE.ACESFilmicToneMapping;
    r.toneMappingExposure = 0.95;
    r.shadowMap.enabled = true;
    r.shadowMap.type = THREE.PCFSoftShadowMap;
    r.shadowMap.autoUpdate = false;
    r.info.autoReset = false;

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(50, 1, 1, 160000);

    // sun + sky fill
    this.sun = new THREE.DirectionalLight(0xfff1e0, 3.2);
    this.sun.castShadow = true;
    this.sun.shadow.bias = -0.0003;
    this.scene.add(this.sun, this.sun.target);
    this.hemi = new THREE.HemisphereLight(0xbfd6ee, 0x6b5f4f, 0.35);
    this.scene.add(this.hemi);

    this.scene.fog = new THREE.FogExp2(0xbfcad6, 0.000075);

    // sky -> cubemap -> PMREM
    this.sky = new Sky();
    this.sky.scale.setScalar(1000);
    const u = this.sky.material.uniforms;
    u.turbidity.value = 5.5;
    u.rayleigh.value = 1.4;
    u.mieCoefficient.value = 0.004;
    u.mieDirectionalG.value = 0.82;
    this.skyScene = new THREE.Scene();
    this.skyScene.add(this.sky);
    this.cubeRT = new THREE.WebGLCubeRenderTarget(256, { type: THREE.HalfFloatType, generateMipmaps: false });
    this.cubeCam = new THREE.CubeCamera(1, 2000, this.cubeRT);
    this.pmrem = new THREE.PMREMGenerator(r);
    this.envRT = null;
    this.sunDir = new THREE.Vector3();

    this.quality = 'medium';
    this.dprScale = 1;
    this.shadowDirty = true;
    this._shadowKey = '';
    this.timeOfDay = 10.5;
    this.setTimeOfDay(this.timeOfDay);
    this.setQuality('medium');
  }

  setTimeOfDay(h) {
    this.timeOfDay = h;
    // simple solar path for NYC: sunrise ~6:30, sunset ~19:30, max elevation ~62°
    const t = (h - 6.5) / 13; // 0..1 across the day
    const elev = Math.max(2, Math.sin(Math.PI * Math.min(Math.max(t, 0), 1)) * 62);
    const az = THREE.MathUtils.lerp(100, 260, t); // east -> south -> west (degrees from north)
    const phi = THREE.MathUtils.degToRad(90 - elev);
    const theta = THREE.MathUtils.degToRad(az);
    // north = -z, east = +x
    this.sunDir.set(Math.sin(phi) * Math.sin(theta), Math.cos(phi), -Math.sin(phi) * Math.cos(theta)).normalize();
    this.sky.material.uniforms.sunPosition.value.copy(this.sunDir);

    const low = 1 - THREE.MathUtils.smoothstep(elev, 4, 30);
    this.sun.color.setRGB(1, 0.95 - 0.25 * low, 0.88 - 0.45 * low);
    this.sun.intensity = 3.2 * THREE.MathUtils.smoothstep(elev, 0, 12) + 0.2;
    this.hemi.intensity = 0.25 + 0.15 * (1 - low);
    this.scene.fog.color.setRGB(0.70 + 0.12 * low, 0.75 + 0.02 * low, 0.80 - 0.1 * low).convertSRGBToLinear();
    this.renderer.toneMappingExposure = 0.9 + 0.25 * low;

    // bake sky into cubemap, then prefiltered env map
    this.cubeCam.update(this.renderer, this.skyScene);
    if (this.envRT) this.envRT.dispose();
    this.envRT = this.pmrem.fromCubemap(this.cubeRT.texture);
    this.scene.environment = this.envRT.texture;
    this.scene.environmentIntensity = 0.5;
    this.scene.background = this.cubeRT.texture;
    this.shadowDirty = true;
  }

  setQuality(q) {
    this.quality = q;
    const Q = QUALITY[q];
    const s = Q.shadow;
    if (this.sun.shadow.mapSize.x !== s) {
      this.sun.shadow.mapSize.set(s, s);
      if (this.sun.shadow.map) { this.sun.shadow.map.dispose(); this.sun.shadow.map = null; }
    }
    this.dprScale = 1;
    this._buildComposer();
    this.resize();
    this.shadowDirty = true;
  }

  _buildComposer() {
    if (this.composer) { this.composer.dispose?.(); this.composer = null; this.gtao = null; }
    const Q = QUALITY[this.quality];
    if (!Q.ao) return;
    const rt = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: Q.msaa });
    this.composer = new EffectComposer(this.renderer, rt);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    const gtao = new GTAOPass(this.scene, this.camera, 1, 1);
    gtao.blendIntensity = 0.85;
    gtao.updateGtaoMaterial({ radius: 2.5, distanceExponent: 1.5, thickness: 2.0, scale: 1.0, samples: 12, distanceFallOff: 1 });
    gtao.updatePdMaterial({ lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 6, rings: 2, samples: 12 });
    if (Q.ao === 'half') {
      const orig = gtao.setSize.bind(gtao);
      gtao.setSize = (w, h) => orig(Math.max(1, Math.round(w / 2)), Math.max(1, Math.round(h / 2)));
    }
    this.gtao = gtao;
    this.composer.addPass(gtao);
    this.composer.addPass(new OutputPass());
  }

  pixelRatio() {
    return Math.min(window.devicePixelRatio || 1, QUALITY[this.quality].maxDpr) * this.dprScale;
  }

  resize() {
    const w = window.innerWidth, h = window.innerHeight;
    const pr = this.pixelRatio();
    this.renderer.setPixelRatio(pr);
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    if (this.composer) {
      this.composer.setPixelRatio(pr);
      this.composer.setSize(w, h);
    }
  }

  // Shadow frustum tracks the orbit target; resized with zoom. Shadows are
  // only re-rendered when the camera footprint, sun or scene changes.
  updateShadow(target, camDist) {
    const half = THREE.MathUtils.clamp(camDist * 1.1, 60, 2600);
    // shadows fade out toward map scale (they would only cover part of the view)
    const fade = 1 - THREE.MathUtils.smoothstep(camDist, 2400, 5500);
    this.sun.shadow.intensity = fade;
    if (fade <= 0) return;
    const size = this.sun.shadow.mapSize.x;
    const texel = (2 * half) / size;
    // move the shadow frustum in coarse, texel-aligned steps so panning
    // only re-renders the shadow map occasionally
    const stepW = texel * Math.max(1, Math.round((half * 0.12) / texel));
    const tx = Math.round(target.x / stepW) * stepW;
    const tz = Math.round(target.z / stepW) * stepW;
    const qHalf = Math.pow(1.15, Math.round(Math.log(half) / Math.log(1.15)));
    const key = `${tx.toFixed(2)},${tz.toFixed(2)},${qHalf.toFixed(1)}`;
    if (key !== this._shadowKey) {
      this._shadowKey = key;
      const cam = this.sun.shadow.camera;
      cam.left = -qHalf; cam.right = qHalf; cam.top = qHalf; cam.bottom = -qHalf;
      const dist = qHalf * 2 + 800;
      cam.near = 1; cam.far = dist + qHalf * 2 + 800;
      cam.updateProjectionMatrix();
      this.sun.target.position.set(tx, 0, tz);
      this.sun.position.set(tx, 0, tz).addScaledVector(this.sunDir, dist);
      this.sun.target.updateMatrixWorld();
      this.sun.updateMatrixWorld();
      this.sun.shadow.normalBias = ((2 * qHalf) / size) * 1.2;
      this.shadowDirty = true;
    }
    if (this.shadowDirty) {
      this.renderer.shadowMap.needsUpdate = true;
      this.shadowDirty = false;
    }
  }

  render() {
    this.renderer.info.reset();
    if (this.composer && !this.aoSuppressed) this.composer.render();
    else this.renderer.render(this.scene, this.camera);
  }
}

// Adaptive resolution: watches frame times and trades pixels for frame rate.
export class FrameGovernor {
  constructor(env, onChange) {
    this.env = env; this.onChange = onChange;
    this.samples = []; this.acc = 0; this.cooldown = 2; this.badScale = 2;
    this.enabled = true; this.fps = 60;
  }
  tick(dt) {
    this.samples.push(dt);
    if (this.samples.length > 90) this.samples.shift();
    this.acc += dt; this.cooldown -= dt;
    this.age = (this.age || 0) + dt;
    if (this.age > 30) { this.age = 0; this.badScale = 2; } // retry higher resolution periodically
    if (this.acc < 0.5) return;
    this.acc = 0;
    const avg = this.samples.reduce((a, b) => a + b, 0) / this.samples.length;
    this.fps = 1 / avg;
    if (!this.enabled || this.cooldown > 0 || document.hidden) return;
    const env = this.env;
    if (avg > 1 / 52) {
      if (env.dprScale > 0.62) {
        this.badScale = env.dprScale;
        env.dprScale = Math.max(0.6, env.dprScale - 0.1);
        env.resize();
        this.cooldown = 1.5;
        this.samples.length = 0;
      } else if (env.quality !== 'low') {
        const next = env.quality === 'high' ? 'medium' : 'low';
        env.setQuality(next);
        this.cooldown = 3;
        this.samples.length = 0;
        this.onChange?.(next);
      }
    } else if (avg < 1 / 58 && env.dprScale < 1 && env.dprScale + 0.05 < this.badScale) {
      env.dprScale = Math.min(1, env.dprScale + 0.05);
      env.resize();
      this.cooldown = 4;
      this.samples.length = 0;
    }
  }
}
