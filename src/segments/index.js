// Segment registry. Each segment module exports `segment` = {
//   id, name, km: [from, to],             // course range it decorates
//   places: [{km: [a, b], name}],         // HUD place names
//   landmarks(ctx) -> [{ id, lat, lon, viewRange, create(ctx) -> THREE.Object3D, update?(obj, state) }]
// }. Landmarks are created lazily when the runner is within viewRange (m) and disposed
// when farther than viewRange * 1.25. ctx gives shared helpers (geo, materials, terrain, sky...).
// One file per segment so each can be filled in independently.
import { segment as seg01 } from './seg01_headlands.js';
import { segment as seg02 } from './seg02_rodeo.js';
import { segment as seg03 } from './seg03_stinson.js';
import { segment as seg04 } from './seg04_tamalpais.js';
import { segment as seg05 } from './seg05_azalea.js';
import { segment as seg06 } from './seg06_glen.js';
import { segment as seg07 } from './seg07_bigrock.js';
import { segment as seg08 } from './seg08_marinwood.js';
export const SEGMENTS = [seg01, seg02, seg03, seg04, seg05, seg06, seg07, seg08];

// Aid stations (where the runner's `moving` stream shows stops) and the finish. The km are
// approximate labels; stop times themselves are derived from the data (Course.stops). The km 76.9
// station is named from Overture: the Glen Fire Road trailhead on Glen Drive, Fairfax, at the edge
// of the Loma Alta Open Space Preserve (38.0055, -122.6046).
export const AID_STATIONS = [
  { km: 19.87, name: 'Muir Beach', lat: 37.8612, lon: -122.5754 },
  { km: 35.89, name: 'Stinson Beach', lat: 37.8989, lon: -122.6376 },
  { km: 57.4, name: 'Lake Lagunitas', lat: 37.9493, lon: -122.5981 },
  { km: 62.5, name: 'Azalea Hill', lat: 37.9637, lon: -122.6248 },
  { km: 76.9, name: 'Glen Drive', lat: 38.0055, lon: -122.6046 },
  { km: 84.7, name: 'Big Rock', lat: 38.0479, lon: -122.6225 },
];
export const FINISH = { km: 98.65, name: 'Marinwood', lat: 38.0283, lon: -122.5519 };

/** segment containing km (last one wins at shared boundaries except the very start) */
export function segmentAt(km) {
  for (let i = SEGMENTS.length - 1; i >= 0; i--) if (km >= SEGMENTS[i].km[0]) return SEGMENTS[i];
  return SEGMENTS[0];
}
