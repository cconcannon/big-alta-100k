// Segment 2: Rodeo Beach to Muir Beach (km 10.4 - 19.9): Coastal Trail over Wolf Ridge, Tennessee Valley,
// Pirates Cove. Place names are named map features near the course line at that km (Overture places,
// base/land, base/infrastructure, release 2026-12-16; distance from the line in brackets). Ranges between
// named features are described by where the runner is going ("Descent to ..."), from the DEM profile.
// No landmarks: nothing on this stretch has data beyond what the terrain, trees and buildings already show.
export const segment = {
  id: 'seg02', name: 'Rodeo Beach to Muir Beach', km: [10.4, 19.9],
  places: [
    { km: [10.40, 10.65], name: 'Rodeo Beach' },                  // base/land beach, 17 m at km 10.51
    { km: [10.65, 11.80], name: 'Battery Townsley' },             // Overture place, 41 m at km 11.43
    { km: [11.80, 13.80], name: 'Wolf Ridge' },                   // Overture place, 1 m at km 13.15 (Hill 88 peak 290 m off)
    { km: [13.80, 14.90], name: 'Descent to Tennessee Valley' },  // 195 m -> 22 m
    { km: [14.90, 15.40], name: 'Tennessee Valley' },             // Lower Tennessee Valley Trail bridge 9 m at km 15.04; Tennessee Valley Trail 15.21-15.27
    { km: [15.40, 16.30], name: 'Climb from Tennessee Valley' },  // 52 m -> 168 m
    { km: [16.30, 18.40], name: 'Pirates Cove' },                 // base/land beach, 90 m at km 16.98
    { km: [18.40, 19.60], name: 'Descent to Muir Beach' },        // 124 m -> 8 m
    { km: [19.60, 19.90], name: 'Muir Beach' },                   // base/land beach, 29 m at km 19.75
  ],
  landmarks() { return []; },
};
