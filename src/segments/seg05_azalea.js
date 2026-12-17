// Segment 5: Lake Lagunitas to Azalea Hill (km 57.4 - 62.5).
// Places: every name is an Overture feature at that km of the course (base/water, base/land_use,
// base/infrastructure, places/place, transportation/segment; release 2026-12-16.0), see the comments.
export const segment = {
  id: 'seg05', name: 'Lake Lagunitas to Azalea Hill', km: [57.4, 62.5],
  places: [
    { km: [57.40, 57.55], name: 'Lake Lagunitas' },                 // 'Lake Lagunitas Parking' (km 57.32), lake 2 m off at km 57.15
    { km: [57.55, 59.64], name: 'Bon Tempe Lake' },                 // lake shore 5-37 m from the line along the Shadyside Trail
    { km: [59.64, 60.00], name: 'Bon Tempe Dam' },                  // water/dam crossed km 59.64-59.99
    { km: [60.00, 60.35], name: 'Bon Tempe Lake Trailhead' },       // transit/parking on the line km 60.18-60.23
    { km: [60.35, 60.80], name: 'Alpine Lake' },                    // reservoir 8-37 m from Bullfrog Fire Road km 60.4-60.6
    { km: [60.80, 62.30], name: 'Mount Tamalpais Watershed' },      // protected area the line runs through, km 57.0-69.4
    { km: [62.30, 62.50], name: 'Azalea Hill' },                    // place 'Azalea Hill Fairfax' 25 m from km 62.40
  ],
  landmarks() { return []; },
};
