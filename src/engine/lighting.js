// Scene lighting + exposure as a pure function of the sky state and light mode.
// Units: illuminance in lux, radiance in cd/m2. All values handed to shaders and
// three.js lights are pre-multiplied by the exposure so the HDR target stays in range.
export const HEADLAMP_CD = 650;          // centre intensity of the headlamp (cd) -- ~200 lm trail lamp
export const NIGHT_FILL_LUX = 0.5;       // visibility aid: soft bluish fill (~2x full-moon light), documented in README
export const HEADLAMP_ADAPT = 0.25;      // cd/m2 the eye adapts to while the headlamp pool is in view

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
  const des = mode === 'day' ? 0 : 0.7 * Math.min(1, Math.max(0, 1 - Math.log10(1 + (sunH + Y) / 20) / 2));
  ambient = ambient.map(v => v + (Y - v) * des);
  // by day: 3-wavelength scattering over-saturates broadband skylight (each sRGB channel really integrates a wide
  // band); real clear-sky diffuse light is ~12000 K, not deep blue. Pull it 50 % toward its luminance (fades out at night).
  { const dF = Math.min(1, Math.max(0, (sky.sunAlt + 1) / 4)), Ya = 0.2126 * ambient[0] + 0.7152 * ambient[1] + 0.0722 * ambient[2];
    ambient = ambient.map(v => v + (Ya - v) * 0.5 * dF); }
  // daylight weight (0 at night: the approved night / twilight adaptation is untouched below the horizon)
  const dayF = Math.min(1, Math.max(0, (sky.sunAlt + 3) / 5));
  const canopy = (env.canopy ?? 0) * dayF, sunVis = env.sunVis ?? 1;
  // adaptation by day: the eye adapts to the whole scene, not to a horizontal card. Scene-average sun
  // irradiance = 0.45 x horizontal ground + 0.88 x the mean over upward-facing facets ((1 + sin a) / 4; slopes and walls
  // facing a low sun dominate what the eye meters), so a low
  // sun lighting slopes and walls face-on does not blow out. Shade (terrain horizon at the runner) and
  // canopy lower it: in a shaded valley or under trees the eye opens up, but only partly (lit ridges / gaps in view).
  const sinA = Math.max(0, sky.sunDir[1]);
  const sunAvg = sunE[1] * (0.45 * sinA + 0.22 * (1 + sinA)) * (0.65 + 0.35 * sunVis) * (1 - 0.75 * canopy);
  const Eh = (mode === 'day' ? sunH : sunAvg) + ambient[1] * (1 - 0.5 * canopy);
  // adaptation luminance of a grey card, floored for mesopic night vision
  const Lscene = Eh * 0.18 / Math.PI;
  // perceptual key: dim scenes are shown darker than a mid-grey day scene
  const lg = Math.log10(Math.max(Lscene, 1e-4));
  const ks = Math.min(1, Math.max(0, (lg + 0.3) / 3.3));
  // forest interior is shown darker than open ground (adaptation is incomplete): key -25 % under full canopy
  const KEY = 0.2 * (0.25 + 0.75 * ks * ks * (3 - 2 * ks)) * (1 - 0.25 * canopy);
  const headOn = mode !== 'day' && sky.sunAlt < -4;
  // dark-adapted exposure (no lamp) vs. lamp-adapted: the lamp pool sets adaptation at night
  const darkExp = KEY / Math.max(Lscene, 0.006);
  const headFade = Math.min(1, Math.max(0, (-sky.sunAlt - 4) / 2));
  let exposure = KEY / Math.max(Lscene, HEADLAMP_ADAPT * headFade, 0.006);
  if (mode === 'day') exposure = 0.2 / Math.max(Lscene, 1);
  // sky/stars: partially dark-adapted (peripheral vision), so twilight and stars stay readable
  const skyExposure = mode === 'day' ? exposure : Math.sqrt(exposure * darkExp);
  return { exposure, skyExposure, ambient, sunE, headOn, night, canopy, sunVis, dayF, lightsOn: mode === 'day' ? 0 : Math.min(1, Math.max(0, (-sky.sunAlt - 1) / 4)) };
}
