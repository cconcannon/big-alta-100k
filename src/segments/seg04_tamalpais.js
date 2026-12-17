// Segment 4: Stinson Beach to Lake Lagunitas (km 35.9 - 57.4): Matt Davis Trail to Pantoll, Rock Spring,
// West Point, Mt Tamalpais East Peak, Eldridge Grade. Place names are named map features near the course
// line at that km (Overture places, base/land, base/water, base/infrastructure, release 2026-12-16;
// distance from the line in brackets); stretches between them are described from the DEM profile.
// No landmarks: the Gardner Lookout on East Peak is in Overture only as a footprint (93 m off the line),
// with no height or form data, so it is left to the building layer.
export const segment = {
  id: 'seg04', name: 'Stinson Beach to Lake Lagunitas', km: [35.9, 57.4],
  places: [
    { km: [35.90, 36.00], name: 'Stinson Beach' },
    { km: [36.00, 39.60], name: 'Climb from Stinson Beach' },     // 22 m -> 458 m
    { km: [39.60, 40.30], name: 'Bare Knoll' },                   // base/land peak, 57 m at km 39.88
    { km: [40.30, 41.85], name: 'Traverse to Pantoll' },          // 482 m -> 459 m
    { km: [41.85, 42.10], name: 'Pantoll' },                      // Pantoll Trailhead 55 m, Trailhead Parking 28 m, Ranger Station 69 m at km 41.95
    { km: [42.10, 43.50], name: 'Climb to Rock Spring' },         // 468 m -> 614 m
    { km: [43.50, 43.95], name: 'Rock Spring' },                  // Rock Spring Trailhead parking 211 m at km 43.55; Rock Spring Trail starts at 43.84
    { km: [43.95, 45.85], name: 'Traverse to West Point' },       // 617 m -> 553 m
    { km: [45.85, 46.15], name: 'West Point' },                   // base/land peak "Mount Tamalpais West Point", 44 m at km 45.97
    { km: [46.15, 48.20], name: 'Climb to East Peak' },           // 560 m -> 684 m
    { km: [48.20, 49.90], name: 'Mt Tamalpais East Peak' },       // East Peak 90 m at km 49.15; Gardner Lookout 93 m at 49.41; Visitor's Center 4 m at 49.77
    { km: [49.90, 52.60], name: 'Descent from East Peak' },       // 702 m -> 506 m
    { km: [52.60, 56.90], name: 'Descent to Lake Lagunitas' },    // 506 m -> 243 m
    { km: [56.90, 57.40], name: 'Lake Lagunitas' },               // base/water lake and Lagunitas Dam, 2 m at km 57.15
  ],
  landmarks() { return []; },
};
