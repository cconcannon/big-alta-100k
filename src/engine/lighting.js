// Scene lighting + exposure as a pure function of the sky state and light mode.
// Units: illuminance in lux, radiance in cd/m2. All values handed to shaders and
// three.js lights are pre-multiplied by the exposure so the HDR target stays in range.
// ---- Night look in race light (sun well below the horizon). Styled on request, not measured: the real moon that
// morning was a two-day-old crescent, below the horizon before dawn, and a real trail lamp lights a small pool.
// Headlights: a beam like a car's low beams. Irradiance = HEAD_I * beam / r^HEAD_DECAY (r in m) out to HEAD_RANGE.
// The beam is a fan, wide to the sides and narrow up and down, with a brighter core on the axis, and the falloff is
// much gentler than inverse-square (a lamp that concentrates its light toward the horizon): together they light
// the ground far ahead about as well as the ground a few steps away, instead of a bright pool at the feet.
export const HEAD_I = 200;               // intensity scale ("cd" at 1 m)
export const HEAD_DECAY = 0.65;
export const HEAD_RANGE = 220;           // m, smooth cut-off
export const HEAD_FAN_H = 0.60;          // rad, Gaussian sigma of the fan to the sides
export const HEAD_FAN_V = 0.30;          // rad, sigma above and below the axis
export const HEAD_PITCH = 0.07;          // with the view's own 0.06 tilt, the axis points ~0.13 rad below the trail's slope: the core lands ~12 m ahead
// Moonlight: a key light from a fixed direction (no disc is drawn: the moon was not up) plus a soft fill and a
// faint blue lift of the sky. The lamp-adapted exposure would show true full-moon light (~0.25 lux) as black, so
// it is ~10 x stronger: what a dark-adapted eye makes of a moonlit landscape, shown beside the headlights.
export const MOON_DIRECT_LUX = 2.8;      // on a surface facing the light
export const MOON_AMBIENT_LUX = 1.2;     // added to the night fill
export const MOON_TINT = [0.66, 0.80, 1.0];
export const MOON_SKY = [0.0066, 0.0100, 0.0190]; // cd/m2 added to the sky (zenith; a little more toward the horizon)
const MOON_AZ = 235 * Math.PI / 180, MOON_ALT = 48 * Math.PI / 180; // from the south-west, high enough to shape the hills
export const MOON_DIR = [Math.cos(MOON_ALT) * Math.sin(MOON_AZ), Math.sin(MOON_ALT), -Math.cos(MOON_ALT) * Math.cos(MOON_AZ)]; // world: x east, y up, z south
export const NIGHT_FILL_LUX = 0.5;       // base night fill the eye adaptation is computed from (sky and stars keep their approved exposure)
// Beam pattern, 0..~1, shared by every shader: d = unit vector from the lamp toward the point, ax = beam axis,
// up = world up, all in one frame (world for the engine's shaders, view space for patched three.js materials).
export const HEADBEAM_GLSL = /* glsl */`
float baBeamShape(vec3 d, vec3 ax, vec3 up) {
  vec3 rt = cross(ax, up); rt /= max(length(rt), 1e-4);
  float h = atan(dot(d, rt), dot(d, ax));                     // angle to the side
  float v = asin(clamp(dot(d, cross(rt, ax)), -1.0, 1.0));     // angle above / below the axis
  float a = acos(clamp(dot(d, ax), -1.0, 1.0));
  // fan + core + a little spill all round (light off the runner and the ground: no hard edge at the feet)
  return 0.6 * exp(-h * h * ${(0.5 / HEAD_FAN_H ** 2).toFixed(4)} - v * v * ${(0.5 / HEAD_FAN_V ** 2).toFixed(4)}) + 0.4 * exp(-a * a / 0.07) + 0.06;
}
`;
// Receiving side for the engine's own shaders (terrain, structures, water). Built-in materials get the same
// lights as a three.js SpotLight with this beam pattern (sunshadow.js patchBuiltinMaterials) and a DirectionalLight.
export const NIGHTLIGHT_GLSL = HEADBEAM_GLSL + /* glsl */`
uniform vec3 uHeadPos; uniform vec3 uHeadDir; uniform vec3 uHead; // lamp position, beam axis, pre-exposed intensity
uniform vec3 uMoonE; uniform vec3 uMoonDir;                       // pre-exposed illuminance, direction to the light
// beam strength x distance falloff toward wp; l = unit vector from wp to the lamp
float baHeadBeam(vec3 wp, out vec3 l) {
  l = uHeadPos - wp; float r = max(length(l), 0.05); l /= r;
  float w = clamp(1.0 - pow(r / ${HEAD_RANGE.toFixed(1)}, 4.0), 0.0, 1.0);
  return baBeamShape(-l, uHeadDir, vec3(0.0, 1.0, 0.0)) * w * w / pow(max(r, 0.6), ${HEAD_DECAY.toFixed(3)});
}
// irradiance on a surface with normal n. graze (0..1) lifts surfaces lit at a low angle: rough ground seen from
// beside the lamp scatters far more light back than a Lambert surface, which is what makes a lit road read.
vec3 baHeadlight(vec3 wp, vec3 n, float graze) {
  vec3 l; float b = baHeadBeam(wp, l);
  float ndl = max(dot(n, l), 0.0);
  return uHead * b * mix(ndl, pow(ndl, 0.4), graze);
}
vec3 baMoonlight(vec3 n) { return uMoonE * max(dot(n, uMoonDir), 0.0); }
`;
export const HEADLAMP_ADAPT = 0.25;      // cd/m2 the eye adapts to while the headlamp pool is in view
export const CANOPY_SKY_BLOCK = 0.7;     // fraction of the sky hidden from a point under full crown cover
export const CANOPY_TRANSMIT = 0.06;     // diffuse light under crowns, fraction of the horizontal direct sun (leaf transmission + scattering)
const LEAF_TINT = [0.85, 1.0, 0.55];     // relative rgb of light transmitted by green leaves (green luminance kept)
const smooth01 = (x) => { const v = Math.min(1, Math.max(0, x)); return v * v * (3 - 2 * v); };

// env (optional, all derived from t): sunVis = sunlit fraction of the terrain around the runner (terrain
// horizon, averaged along the course), canopy = fraction of sky hidden by tree crowns (contract 2, averaged).
export function lighting(sky, mode, env = {}) {
  const sunE = sky.sunE, skyE = sky.skyE;
  const sunUp = Math.max(0, sky.sunDir[1]);
  // night fill fades out through civil twilight
  const night = Math.min(1, Math.max(0, (-sky.sunAlt - 2) / 6));
  const fill = mode === 'day' ? 0 : NIGHT_FILL_LUX * night;
  let ambient = [skyE[0] + fill * 0.62, skyE[1] + fill * 0.78, skyE[2] + fill * 1.0];
  // mesopic vision: colour saturation of dim skylight drops (3-band sky over-saturates twilight hues)
  const Y = 0.2126 * ambient[0] + 0.7152 * ambient[1] + 0.0722 * ambient[2];
  const sunH = sunE[1] * sunUp;
  // (above sun -4.5 deg the ground is at > ~3 cd/m2, photopic: the mesopic loss fades by 60 % up to -2.5 deg; unchanged below)
  const twP = 1 - 0.6 * smooth01((sky.sunAlt + 4.5) / 2);
  const des = mode === 'day' ? 0 : twP * 0.7 * Math.min(1, Math.max(0, 1 - Math.log10(1 + (sunH + Y) / 20) / 2));
  ambient = ambient.map(v => v + (Y - v) * des);
  // by day: 3-wavelength scattering over-saturates broadband skylight (each sRGB channel really integrates a wide
  // band); real clear-sky diffuse light is ~12000 K, not deep blue. Pull it 50 % toward its luminance (fades out at night).
  { const dF = Math.min(1, Math.max(0, (sky.sunAlt + 1) / 4)), Ya = 0.2126 * ambient[0] + 0.7152 * ambient[1] + 0.0722 * ambient[2];
    ambient = ambient.map(v => v + (Ya - v) * 0.5 * dF); }
  // daylight weight (0 at night: the approved night / twilight adaptation is untouched below the horizon)
  const dayF = Math.min(1, Math.max(0, (sky.sunAlt + 3) / 5));
  const canopy = (env.canopy ?? 0) * dayF, sunVis = env.sunVis ?? 1;
  // light under tree crowns (forest floor, trunks, runner): the crowns hide ~70 % of the sky from a point under
  // full cover (CANOPY_SKY_BLOCK), and pass sunlight on as diffuse light through and between leaves: leaf
  // transmittance ~10 % (green), multiple scattering between crowns; measured diffuse transmittance of closed
  // conifer / broadleaf canopies is ~3-10 % of the open-sky irradiance (CANOPY_TRANSMIT = 6 % of the horizontal
  // sun), with the spectrum of transmitted leaf light (yellow-green, LEAF_TINT)
  const sinA = Math.max(0, sky.sunDir[1]);
  // canopyFill: per unit of crown cover (receivers multiply by their cover)
  const canopyFill = sunE.map((v, c) => v * sinA * CANOPY_TRANSMIT * LEAF_TINT[c] * dayF);
  // adaptation by day: the eye adapts to the whole scene, not to a horizontal card. Scene-average sun
  // irradiance = 0.45 x horizontal ground + 0.88 x the mean over upward-facing facets ((1 + sin a) / 4; slopes and walls
  // facing a low sun dominate what the eye meters), so a low
  // sun lighting slopes and walls face-on does not blow out. Shade (terrain horizon at the runner) lowers it.
  const sunAvg = sunE[1] * (0.45 * sinA + 0.22 * (1 + sinA)) * (0.65 + 0.35 * sunVis);
  const eOpen = (mode === 'day' ? sunH : sunAvg) + ambient[1];
  // under the canopy the eye meters the forest floor: log-average (geometric mean) of the sunflecks (gap
  // fraction 1 - canopy, open-sky light) and the shade (sky through the crowns + transmitted leaf light).
  // Geometric, because adaptation works on log luminance; it gives the shaded trail a mid-tone and lets sunlit gaps clip a little.
  const eShade = ambient[1] * (1 - CANOPY_SKY_BLOCK * canopy) + canopyFill[1] * canopy;
  // weight of the shade: canopy^2 x 0.85 (open woodland and forest edges are still metered mostly on the open ground;
  // under closed crowns the shade dominates the view but sunflecks and sky gaps still count)
  const wS = 0.85 * canopy * canopy;
  const Eh = wS > 0 ? Math.exp((1 - wS) * Math.log(eOpen) + wS * Math.log(Math.max(1e-6, eShade))) : eOpen;
  // adaptation luminance of a grey card, floored for mesopic night vision
  const Lscene = Eh * 0.18 / Math.PI;
  // perceptual key: dim scenes are shown darker than a mid-grey day scene
  const lg = Math.log10(Math.max(Lscene, 1e-4));
  const ks = Math.min(1, Math.max(0, (lg + 0.3) / 3.3));
  // bright daylight (ks -> 1, Lscene > ~600 cd/m2) is keyed 20 % lower, toward a camera's metering (an 18 % grey card
  // at sRGB ~0.46 through this tone curve needs a key of ~0.13): sunlit straw and bare soil stay below the shoulder
  // of the curve (unchanged at twilight and night, ks < 0.7)
  const KEY = 0.2 * (0.25 + 0.75 * ks * ks * (3 - 2 * ks)) * (1 - 0.2 * smooth01((ks - 0.7) / 0.3));
  // headlights: on in the dark, faded out through civil twilight (the falling exposure dims them further)
  const head = mode === 'day' ? 0 : smooth01((-sky.sunAlt - 2.5) / 2.5);
  const headOn = head > 0;
  // moonlight follows the night fill
  const moon = mode === 'day' ? 0 : night;
  const moonE = MOON_TINT.map(c => c * MOON_DIRECT_LUX * moon);
  // dark-adapted exposure (no lamp) vs. lamp-adapted: the lamp pool sets adaptation at night
  const darkExp = KEY / Math.max(Lscene, 0.006);
  const headFade = Math.min(1, Math.max(0, (-sky.sunAlt - 4) / 2));
  let exposure = KEY / Math.max(Lscene, HEADLAMP_ADAPT * headFade, 0.006);
  if (mode === 'day') exposure = 0.2 / Math.max(Lscene, 1);
  // sky/stars: partially dark-adapted (peripheral vision), so twilight and stars stay readable
  const skyExposure = mode === 'day' ? exposure : Math.sqrt(exposure * darkExp);
  // local adaptation (postfx): by day only, contrast exponent 0.74 about the key
  const localAdapt = mode === 'day' ? 1 : 1 - 0.26 * smooth01((sky.sunAlt - 2) / 8);
  // moonlit fill, added after the adaptation above so the exposure of lamps, sky and stars is as before
  ambient = ambient.map((v, c) => v + MOON_TINT[c] * MOON_AMBIENT_LUX * moon);
  return { exposure, skyExposure, key: KEY, localAdapt, twP, ambient, sunE, headOn, head, moonE, moonDir: MOON_DIR, moonSky: MOON_SKY.map(c => c * moon), night, canopy, canopyFill, sunVis, dayF, lightsOn: mode === 'day' ? 0 : Math.min(1, Math.max(0, (-sky.sunAlt - 1) / 4)) };
}
