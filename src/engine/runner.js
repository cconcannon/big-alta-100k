// Procedural runner figure (placeholder kit: neutral colours, cap, hydration vest,
// headlamp) with a cadence-driven run cycle and a power-hike gait.
import * as THREE from 'three';
import { HEAD_RANGE, HEAD_DECAY } from './lighting.js';

function capsule(r, len, mat) {
  const g = new THREE.CapsuleGeometry(r, len, 4, 8);
  g.translate(0, -len / 2 - r * 0.2, 0); // pivot at the top
  const m = new THREE.Mesh(g, mat); m.castShadow = true; return m;
}

export class Runner {
  constructor() {
    const skin = new THREE.MeshStandardMaterial({ color: 0xc89a7c, roughness: 0.7 });
    const top = new THREE.MeshStandardMaterial({ color: 0x5d6f7e, roughness: 0.85 });  // slate tee
    const shorts = new THREE.MeshStandardMaterial({ color: 0x2b2f36, roughness: 0.9 });
    const vest = new THREE.MeshStandardMaterial({ color: 0x9aa29a, roughness: 0.8 });
    const cap = new THREE.MeshStandardMaterial({ color: 0xd8d4cc, roughness: 0.8 });
    const shoe = new THREE.MeshStandardMaterial({ color: 0x8a8f96, roughness: 0.6 });
    const sock = new THREE.MeshStandardMaterial({ color: 0xe6e2da, roughness: 0.9 });
    this.lampMat = new THREE.MeshStandardMaterial({ color: 0x222222, emissive: 0xffffff, emissiveIntensity: 0 });
    this.root = new THREE.Group();
    this.body = new THREE.Group(); this.root.add(this.body);
    this.pelvis = new THREE.Group(); this.pelvis.position.y = 0.95; this.body.add(this.pelvis);
    const hips = new THREE.Mesh(new THREE.CapsuleGeometry(0.15, 0.12, 4, 8).rotateZ(Math.PI / 2), shorts); hips.castShadow = true; this.pelvis.add(hips);
    this.torso = new THREE.Group(); this.torso.position.y = 0.05; this.pelvis.add(this.torso);
    const chest = new THREE.Mesh(new THREE.CapsuleGeometry(0.16, 0.34, 4, 10), top); chest.position.y = 0.27; chest.scale.set(1, 1, 0.72); chest.castShadow = true; this.torso.add(chest);
    const pack = new THREE.Mesh(new THREE.BoxGeometry(0.27, 0.32, 0.09), vest); pack.position.set(0, 0.33, 0.14); pack.castShadow = true; this.torso.add(pack);
    for (const s of [-1, 1]) { const strap = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.3, 0.05), vest); strap.position.set(0.09 * s, 0.33, -0.11); this.torso.add(strap);
      const flask = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 0.12, 8), new THREE.MeshStandardMaterial({ color: 0x9ab0c0, roughness: 0.3 })); flask.position.set(0.09 * s, 0.38, -0.14); this.torso.add(flask); }
    this.neck = new THREE.Group(); this.neck.position.y = 0.55; this.torso.add(this.neck);
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.105, 14, 10), skin); head.position.y = 0.12; head.scale.set(0.95, 1.1, 1); head.castShadow = true; this.neck.add(head);
    const capC = new THREE.Mesh(new THREE.SphereGeometry(0.112, 14, 8, 0, Math.PI * 2, 0, Math.PI / 2), cap); capC.position.y = 0.15; this.neck.add(capC);
    const brim = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.09, 0.012, 12, 1, false, 0, Math.PI), cap); brim.rotation.y = Math.PI / 2; brim.position.set(0, 0.155, -0.08); brim.scale.set(1, 1, 1.2); this.neck.add(brim);
    const band = new THREE.Mesh(new THREE.TorusGeometry(0.108, 0.008, 6, 20), shorts); band.rotation.x = Math.PI / 2; band.position.y = 0.13; this.neck.add(band);
    const lamp = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.03, 0.025), this.lampMat); lamp.position.set(0, 0.13, -0.11); this.neck.add(lamp);
    this.lampAnchor = new THREE.Object3D(); this.lampAnchor.position.set(0, 0.13, -0.13); this.neck.add(this.lampAnchor);
    this.limbs = {};
    for (const s of [-1, 1]) {
      const side = s < 0 ? 'L' : 'R';
      const sh = new THREE.Group(); sh.position.set(0.2 * s, 0.47, 0); this.torso.add(sh);
      const ua = capsule(0.045, 0.24, top); sh.add(ua);
      const el = new THREE.Group(); el.position.y = -0.3; sh.add(el);
      const fa = capsule(0.04, 0.22, skin); el.add(fa);
      const hip = new THREE.Group(); hip.position.set(0.1 * s, -0.02, 0); this.pelvis.add(hip);
      const th = capsule(0.075, 0.3, shorts); hip.add(th);
      const kn = new THREE.Group(); kn.position.y = -0.42; hip.add(kn);
      const sk = capsule(0.055, 0.34, skin); kn.add(sk);
      const so = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.045, 0.1, 8), sock); so.position.y = -0.38; kn.add(so);
      const an = new THREE.Group(); an.position.y = -0.45; kn.add(an);
      const sh2 = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.07, 0.27), shoe); sh2.position.set(0, -0.02, -0.05); sh2.castShadow = true; an.add(sh2);
      this.limbs[side] = { sh, el, hip, kn, an };
    }
    this.root.traverse(o => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } }); // shaded by trees and terrain like its surroundings
    // headlights: a real spot light for meshes (its beam pattern is replaced by the engine's, sunshadow.js). The
    // light and its target live in the scene, placed and aimed each frame by main.js, so they also work in first
    // person (three.js drops lights under a hidden parent).
    this.spot = new THREE.SpotLight(0xfff7eb, 0, HEAD_RANGE, Math.PI / 2, 1.0, HEAD_DECAY);
    const coneG = new THREE.ConeGeometry(Math.tan(0.36) * 9, 9, 24, 1, true); coneG.translate(0, -4.5, 0); coneG.rotateX(-Math.PI / 2 + 0.0);
    this.beamMat = new THREE.ShaderMaterial({
      uniforms: { uI: { value: 0 } }, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
      vertexShader: `#include <common>
#include <logdepthbuf_pars_vertex>
varying float vD; varying vec3 vN; varying vec3 vV;
void main(){ vD = -position.z; vec4 mv = modelViewMatrix*vec4(position,1.0); vV = normalize(-mv.xyz); vN = normalize(normalMatrix*normal); gl_Position = projectionMatrix*mv;
#include <logdepthbuf_vertex>
}`,
      // faint scattering in humid air: strongest near the lamp, fades along the beam and toward the cone edge
      fragmentShader: `#include <logdepthbuf_pars_fragment>
uniform float uI; varying float vD; varying vec3 vN; varying vec3 vV;
void main(){
#include <logdepthbuf_fragment>
  float f = exp(-vD * 0.45) * (1.0 - smoothstep(1.0, 8.0, vD)) * smoothstep(0.0, 0.6, vD);
  float face = abs(dot(vN, vV));
  gl_FragColor = vec4(vec3(1.0, 0.96, 0.88) * uI * f * face * face, 1.0); }`,
    });
    this.beam = new THREE.Mesh(coneG, this.beamMat);
    this.beam.rotation.x = -0.33; // aim slightly down
    this.beam.visible = false; // clear air: no visible beam (kept for API compatibility, never drawn)
    this.beam.renderOrder = 10;
  }

  /** pose for race time t. speed m/s, grade %, phase in cycles; idle 0..1 blends to a standing pose (stops, finish) */
  pose(phase, speed, grade, playbackSpeed, idle = 0) {
    // Sign conventions (the figure faces -z, the direction of travel):
    //   a limb hanging from its joint (thigh, shin, upper arm, forearm): rotation.x > 0 swings its far end forward,
    //     so hips flex with +, knees bend with - (heel toward the seat), elbows bend with + (hand forward and up);
    //   the upright trunk and neck: rotation.x < 0 leans forward;
    //   the foot: rotation.x > 0 lifts the toe.
    // One gait cycle is two steps. Per leg, sin(p) is the thigh swing: forward while p runs -90..+90 deg (swing,
    // knee folded), back while p runs 90..270 deg (stance, foot on the ground).
    const L = this.limbs;
    const slow = speed < 1.55 && grade > 6 || speed < 1.15; // not running
    const hike = slow && grade > 6;                         // power hike on climbs; plain walk otherwise
    const run = !slow && speed > 0.4;
    const ph = phase * Math.PI * 2;
    const amp = run ? Math.min(1, 0.55 + speed * 0.12) : (speed > 0.2 ? 0.5 : 0.08);
    const lean = run ? 0.12 + Math.max(0, grade) * 0.004 : (hike ? 0.32 + Math.min(0.2, Math.max(0, grade) * 0.008) : 0.07);
    const pelvis = this.pelvis.rotation.x = -lean * 0.4;
    this.torso.rotation.x = -lean * 0.8;
    this.neck.rotation.x = lean * 0.7;
    let sole = Infinity; // lowest point of either shoe below the body origin
    for (const [side, sgn] of [['L', 1], ['R', -1]]) {
      const p = ph + (sgn > 0 ? 0 : Math.PI);
      const s = Math.sin(p), c = Math.cos(p);
      let hip, knee, swingAnkle; // hip flexion (+ forward), knee flexion (>= 0), ankle while the foot is in the air
      if (run) {
        hip = (0.15 + 0.62 * s) * amp + 0.1;
        knee = (0.35 + 0.95 * Math.max(0, Math.cos(p + 0.5))) * amp + 0.2; // folds just after toe-off, open again before the foot lands
        swingAnkle = -0.2;                                // relaxed, toe a little down
        L[side].sh.rotation.x = -0.55 * s * amp + 0.05;   // arm opposite to the leg on its side
        L[side].el.rotation.x = 1.35 - 0.2 * s;           // elbows at about a right angle, a little tighter on the forward swing
      } else {
        hip = (0.15 + 0.38 * s) * amp + lean * 0.5;
        knee = (0.25 + 1.1 * Math.max(0, Math.cos(p + 0.97))) * amp + 0.15; // lifts the foot clear as the leg comes through
        swingAnkle = 0.1;                                 // toe up to clear the ground
        // power hike: hands ride the thighs and push down on them; walk: arms swing opposite to the legs
        L[side].sh.rotation.x = hike ? 0.2 + 0.2 * s : -0.5 * s * amp + 0.05;
        L[side].el.rotation.x = hike ? 0.25 : 0.4;
      }
      // foot: flat on the ground through stance as far as the ankle allows (the heel lifts late in stance)
      const thigh = pelvis + hip, shin = thigh - knee;                         // pitch from vertical
      const stance = Math.min(1, Math.max(0, (0.1 - c) / 0.5));
      const ankle = stance * Math.min(0.35, Math.max(-0.45, -shin)) + (1 - stance) * swingAnkle;
      L[side].hip.rotation.x = hip; L[side].kn.rotation.x = -knee; L[side].an.rotation.x = ankle;
      L[side].sh.rotation.z = 0.12 * sgn;
      // height of the sole's toe and heel ends: hip joint, thigh 0.42, shin 0.45, shoe sole 0.055 below the ankle
      const foot = shin + ankle, cf = 0.055 * Math.cos(foot), sf = Math.sin(foot);
      sole = Math.min(sole, 0.95 - 0.02 * Math.cos(pelvis) - 0.42 * Math.cos(thigh) - 0.45 * Math.cos(shin) - cf + Math.min(0.185 * sf, -0.085 * sf));
    }
    // run: the body rises between steps (both feet leave the ground). walk and hike: one foot is always on the
    // ground, so the body rides at whatever height puts the lower shoe on it.
    this.body.position.y = run ? Math.abs(Math.sin(ph)) * 0.05 * amp - 0.02 - lean * 0.08 : -sole;
    this.gait = hike ? 'hike' : (run ? 'run' : 'walk');
    if (idle > 0) {
      // standing: upright, legs straight and slightly apart, arms hanging with a little bend
      const k = idle, mix = (o, key, v) => { o.rotation[key] += (v - o.rotation[key]) * k; };
      mix(this.pelvis, 'x', 0); mix(this.torso, 'x', -0.04); mix(this.neck, 'x', 0.06);
      for (const [side, sgn] of [['L', 1], ['R', -1]]) {
        const l = L[side];
        mix(l.hip, 'x', 0.02); mix(l.kn, 'x', -0.05); mix(l.an, 'x', 0.03);
        mix(l.sh, 'x', 0.05); mix(l.el, 'x', 0.35); mix(l.sh, 'z', 0.1 * sgn);
        l.hip.rotation.z = 0.04 * sgn * k;
      }
      this.body.position.y += (-0.005 - this.body.position.y) * k;
      if (k > 0.5) this.gait = 'idle';
    } else for (const side of ['L', 'R']) L[side].hip.rotation.z = 0;
    return this.gait;
  }
}
