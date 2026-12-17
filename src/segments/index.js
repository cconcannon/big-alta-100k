// Segment registry. Each segment module exports `segment` = {
//   id, name, km: [from, to],             // course range it decorates
//   places: [{km: [a, b], name}],         // HUD place names
//   landmarks(ctx) -> [{ id, lat, lon, viewRange, create(ctx) -> THREE.Object3D, update?(obj, state) }]
// }. Landmarks are created lazily when the runner is within viewRange (m) and disposed
// when farther than viewRange * 1.25. ctx gives shared helpers (geo, materials, terrain, sky...).
import { segment as seg01 } from './seg01_headlands.js';
export const SEGMENTS = [seg01];
