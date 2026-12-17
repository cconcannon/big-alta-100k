// Segment 1: Fort Baker -> Golden Gate Bridge -> SCA Trail -> Rodeo Valley -> Rodeo Beach (km 0 - 10.4).
import { buildBridge, updateBridge, GGB } from './seg01_bridge.js';
import { buildSkyline, updateSkyline } from '../shared/skyline.js';

export const segment = {
  id: 'seg01', name: 'Fort Baker to Rodeo Beach', km: [0, 10.4],
  places: [
    { km: [0.0, 0.40], name: 'Fort Baker' },
    { km: [0.40, 0.62], name: 'Horseshoe Bay' },
    { km: [0.62, 0.80], name: 'Under the Golden Gate Bridge' },
    { km: [0.80, 1.60], name: 'Golden Gate Bridge, north end' },
    { km: [1.60, 2.10], name: 'Conzelman Road' },
    { km: [2.10, 4.85], name: 'SCA Trail ridge' },
    { km: [4.85, 8.40], name: 'Descent to Rodeo Valley' },
    { km: [8.40, 9.30], name: 'Rodeo Valley' },
    { km: [9.30, 10.15], name: 'Rodeo Lagoon' },
    { km: [10.15, 10.70], name: 'Rodeo Beach' },
  ],
  landmarks(ctx) {
    return [
      { id: 'sf-skyline', lat: 37.80, lon: -122.43, viewRange: 40000, create: buildSkyline, update: updateSkyline },
      { id: 'golden-gate-bridge', lat: (GGB.north[0] + GGB.south[0]) / 2, lon: (GGB.north[1] + GGB.south[1]) / 2, viewRange: 60000, create: buildBridge, update: updateBridge },
    ];
  },
};
