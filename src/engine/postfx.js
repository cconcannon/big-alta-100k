// HDR pipeline: scene -> half-float target (MSAA) -> bloom (mip chain) -> tone curve + sRGB + dither.
import * as THREE from 'three';

const QUAD_VS = `varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`;
// NaN/Inf guard: a single bad HDR pixel would otherwise be smeared by the bloom chain into large blocks
const SANE = `vec3 sane(vec3 c){ return (any(isnan(c)) || any(isinf(c))) ? vec3(0.0) : clamp(c, 0.0, 60000.0); }`;
const DOWN_FS = `precision highp float; varying vec2 vUv; uniform sampler2D tSrc; uniform vec2 uTexel; uniform float uThreshold;
${SANE}
void main(){
  vec3 c = vec3(0.0);
  c += sane(texture2D(tSrc, vUv + uTexel * vec2(-1.0, -1.0)).rgb); c += sane(texture2D(tSrc, vUv + uTexel * vec2(1.0, -1.0)).rgb);
  c += sane(texture2D(tSrc, vUv + uTexel * vec2(-1.0, 1.0)).rgb); c += sane(texture2D(tSrc, vUv + uTexel * vec2(1.0, 1.0)).rgb);
  c *= 0.25;
  if (uThreshold > 0.0) { float l = max(c.r, max(c.g, c.b)); c *= max(0.0, l - uThreshold) / max(l, 1e-4); c = min(c, vec3(200.0)); }
  gl_FragColor = vec4(c, 1.0);
}`;
const UP_FS = `precision highp float; varying vec2 vUv; uniform sampler2D tSrc; uniform vec2 uTexel;
void main(){
  vec3 c = texture2D(tSrc, vUv).rgb * 0.4;
  c += texture2D(tSrc, vUv + uTexel * vec2(1.5, 0.0)).rgb * 0.15; c += texture2D(tSrc, vUv - uTexel * vec2(1.5, 0.0)).rgb * 0.15;
  c += texture2D(tSrc, vUv + uTexel * vec2(0.0, 1.5)).rgb * 0.15; c += texture2D(tSrc, vUv - uTexel * vec2(0.0, 1.5)).rgb * 0.15;
  gl_FragColor = vec4(c, 1.0);
}`;
const FINAL_FS = `precision highp float; varying vec2 vUv;
uniform sampler2D tScene; uniform sampler2D tBloom; uniform float uBloom; uniform float uTime; uniform float uLift; uniform float uDesat; uniform vec2 uLocal; // local adaptation: exponent, pivot
${SANE}
vec3 aces(vec3 x){ const float a=2.51,b=0.03,c=2.43,d=0.59,e=0.14; return clamp((x*(a*x+b))/(x*(c*x+d)+e),0.0,1.0); }
vec3 toSRGB(vec3 c){ return mix(c * 12.92, 1.055 * pow(c, vec3(1.0/2.4)) - 0.055, step(0.0031308, c)); }
float hash(vec2 p){ return fract(sin(dot(p, vec2(12.9898, 78.233)) + uTime) * 43758.5453); }
void main(){
  vec3 c = sane(texture2D(tScene, vUv).rgb) + sane(texture2D(tBloom, vUv).rgb) * uBloom;
  // gentle shadow lift for night readability (scotopic-ish blue shift on dark tones)
  float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
  c += uLift * vec3(0.55, 0.75, 1.0) * l / (l + 0.02) * 0.0;
  // daylight local adaptation: the eye (or a camera's HDR tone mapping) adapts locally, so sun-to-shade
  // ratios of 10-20:1 are seen as ~5-8:1. Luminance is compressed about the adaptation key (pivot, a grey
  // card) with exponent uLocal.x (1 = off: at night and in twilight the approved look is unchanged); hue kept.
  if (uLocal.x < 0.999) { float r = pow(max(l, 1e-6) / uLocal.y, uLocal.x - 1.0); c *= min(r, 4.0); l *= min(r, 4.0); }
  // mesopic vision: colour saturation falls in dim light (night / blue hour)
  c = mix(vec3(l), c, 1.0 - uDesat * (1.0 - smoothstep(0.15, 1.5, l))); // bright lights stay photopic (coloured)
  c = aces(c * 1.0);
  c = toSRGB(c);
  c += (hash(gl_FragCoord.xy) - 0.5) / 255.0;
  gl_FragColor = vec4(c, 1.0);
}`;

export class PostFX {
  constructor(renderer, samples = 4, levels = 5) {
    this.renderer = renderer;
    this.samples = samples; this.levels = levels;
    this.scene = new THREE.Scene();
    this.cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2));
    this.quad.frustumCulled = false;
    this.scene.add(this.quad);
    this.mDown = new THREE.ShaderMaterial({ uniforms: { tSrc: { value: null }, uTexel: { value: new THREE.Vector2() }, uThreshold: { value: 0 } }, vertexShader: QUAD_VS, fragmentShader: DOWN_FS, depthTest: false, depthWrite: false });
    this.mUp = new THREE.ShaderMaterial({ uniforms: { tSrc: { value: null }, uTexel: { value: new THREE.Vector2() } }, vertexShader: QUAD_VS, fragmentShader: UP_FS, depthTest: false, depthWrite: false, blending: THREE.AdditiveBlending, transparent: true });
    this.mFinal = new THREE.ShaderMaterial({ uniforms: { tScene: { value: null }, tBloom: { value: null }, uBloom: { value: 0.2 }, uTime: { value: 0 }, uLift: { value: 0 }, uDesat: { value: 0 }, uLocal: { value: new THREE.Vector2(1, 0.18) } }, vertexShader: QUAD_VS, fragmentShader: FINAL_FS, depthTest: false, depthWrite: false });
    this.w = 0; this.h = 0;
    this.bloomStrength = 0.2;
  }
  setSize(w, h) {
    if (w === this.w && h === this.h) return;
    this.w = w; this.h = h;
    this.rt?.dispose(); this.mips?.forEach(m => m.dispose());
    this.rt = new THREE.WebGLRenderTarget(w, h, { type: THREE.HalfFloatType, samples: this.samples, depthBuffer: true });
    this.mips = [];
    let mw = w >> 1, mh = h >> 1;
    for (let i = 0; i < this.levels && mw > 8 && mh > 8; i++) {
      this.mips.push(new THREE.WebGLRenderTarget(mw, mh, { type: THREE.HalfFloatType, depthBuffer: false }));
      mw >>= 1; mh >>= 1;
    }
  }
  _pass(mat, target) { this.quad.material = mat; this.renderer.setRenderTarget(target); this.renderer.render(this.scene, this.cam); }
  render(scene, camera, t, target = null) {
    const r = this.renderer;
    r.setRenderTarget(this.rt);
    r.render(scene, camera);
    this.sceneStats = { calls: r.info.render.calls, triangles: r.info.render.triangles };
    // bloom
    let src = this.rt.texture, sw = this.w, sh = this.h;
    for (let i = 0; i < this.mips.length; i++) {
      this.mDown.uniforms.tSrc.value = src; this.mDown.uniforms.uTexel.value.set(0.5 / sw, 0.5 / sh); this.mDown.uniforms.uThreshold.value = i === 0 ? 2.5 : 0.0;
      this._pass(this.mDown, this.mips[i]);
      src = this.mips[i].texture; sw = this.mips[i].width; sh = this.mips[i].height;
    }
    for (let i = this.mips.length - 1; i > 0; i--) {
      this.mUp.uniforms.tSrc.value = this.mips[i].texture; this.mUp.uniforms.uTexel.value.set(1 / this.mips[i].width, 1 / this.mips[i].height);
      r.autoClear = false; this._pass(this.mUp, this.mips[i - 1]); r.autoClear = true;
    }
    this.mFinal.uniforms.tScene.value = this.rt.texture;
    this.mFinal.uniforms.tBloom.value = this.mips[0]?.texture || null;
    this.mFinal.uniforms.uBloom.value = this.bloomStrength;
    this.mFinal.uniforms.uTime.value = t % 100;
    this._pass(this.mFinal, target);
  }
}
