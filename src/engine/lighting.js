// Scene lighting + exposure as a pure function of the sky state and light mode.
// Units: illuminance in lux, radiance in cd/m2. All values handed to shaders and
// three.js lights are pre-multiplied by the exposure so the HDR target stays in range.
export const HEADLAMP_CD = 650;          // centre intensity of the headlamp (cd) -- ~200 lm trail lamp
export const NIGHT_FILL_LUX = 0.11;      // visibility aid: soft bluish fill (~ half-moon light), documented in README

export function lighting(sky, mode) {
  const sunE = sky.sunE, skyE = sky.skyE;
  const sunUp = Math.max(0, sky.sunDir[1]);
  // night fill fades out through civil twilight
  const night = Math.min(1, Math.max(0, (-sky.sunAlt - 2) / 6));
  const fill = mode === 'day' ? 0 : NIGHT_FILL_LUX * night;
  const ambient = [skyE[0] + fill * 0.62, skyE[1] + fill * 0.78, skyE[2] + fill * 1.0];
  const Eh = (sunE[1] * sunUp) + ambient[1];
  // adaptation luminance of a grey card, floored for mesopic night vision
  const Lscene = Eh * 0.18 / Math.PI;
  const La = Math.max(Lscene, 0.006);
  let exposure = 0.2 / La;
  if (mode === 'day') exposure = 0.2 / Math.max(Lscene, 1);
  const headOn = mode !== 'day' && sky.sunAlt < -4;
  return { exposure, ambient, sunE, headOn, night, lightsOn: mode === 'day' ? 0 : Math.min(1, Math.max(0, (-sky.sunAlt - 1) / 4)) };
}
