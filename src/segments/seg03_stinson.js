// Segment 3: Muir Beach to Stinson Beach (km 19.9 - 35.9): Dias Ridge, Redwood Creek, the Dipsea over
// Cardiac Hill and down Steep Ravine. Place names are named map features near the course line at that km
// (Overture places, base/land, base/water, base/land_use, release 2026-12-16; distance from the line in
// brackets); stretches between them are described by direction of travel from the DEM profile.
// No landmarks (no structure here has data beyond the terrain, trees and buildings already drawn).
export const segment = {
  id: 'seg03', name: 'Muir Beach to Stinson Beach', km: [19.9, 35.9],
  places: [
    { km: [19.90, 20.36], name: 'Muir Beach' },                   // Muir Beach (GGNRA) land use 21 m at km 20.14; Pacific Way
    { km: [20.36, 21.20], name: 'Above Green Gulch Farm' },       // farmland polygon, 113 m at km 20.54
    { km: [21.20, 24.60], name: 'Dias Ridge' },                   // Overture place "Dias Ridge Trail", 6 m at km 23.44
    { km: [24.60, 27.05], name: 'Descent to Redwood Creek' },     // 219 m -> 33 m
    { km: [27.05, 27.60], name: 'Redwood Creek' },                // base/water stream 33 m at km 27.42; footbridge at 27.34
    { km: [27.60, 31.00], name: 'Climb above Muir Woods' },       // Muir Woods National Monument place 3 m at km 29.23, boundary 3 m at 31.06
    { km: [31.00, 31.50], name: 'Cardiac Hill' },                 // base/land peak, 3 m at km 31.24
    { km: [31.50, 33.65], name: 'Descent to Steep Ravine' },      // 410 m -> 165 m
    { km: [33.65, 33.90], name: 'Steep Ravine, Webb Creek' },     // Webb Creek 6 m at km 33.76; Steep Ravine Trail on the line 33.77-33.84
    { km: [33.90, 35.60], name: 'Descent to Stinson Beach' },     // 175 m -> 39 m
    { km: [35.60, 35.90], name: 'Stinson Beach' },                // Stinson Beach Fire Station 4 m at km 35.85; beach polygon
  ],
  landmarks() { return []; },
};
