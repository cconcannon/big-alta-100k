// Segment 6: Azalea Hill to Glen Drive (km 62.5 - 76.9).
// Places: every name is an Overture feature at that km of the course (release 2026-12-16.0), see the comments.
export const segment = {
  id: 'seg06', name: 'Azalea Hill to Glen Drive', km: [62.5, 76.9],
  places: [
    { km: [62.50, 62.62], name: 'Fairfax-Bolinas Road at Azalea Hill' },    // road crossed km 62.55; 'Mount Tam Watershed Trailhead' parking km 62.53
    { km: [62.62, 65.06], name: 'Mount Tamalpais Watershed' },              // protected area, km 57.0-69.4 (Pine Mountain Fire Road)
    { km: [65.06, 66.00], name: 'San Geronimo Ridge' },                     // San Geronimo Ridge Road, km 65.06-67.36
    { km: [66.00, 66.30], name: 'Sargent Cypress Forest' },                 // place 23 m from km 66.15
    { km: [66.30, 67.39], name: 'San Geronimo Ridge' },
    { km: [67.39, 69.94], name: 'Gary Giacomini Open Space Preserve' },     // nature reserve, km 65.56-69.87
    { km: [69.94, 73.10], name: 'White Hill Open Space Preserve' },         // protected area, km 69.94-73.16
    { km: [73.10, 73.30], name: "Sir Francis Drake Boulevard, White's Hill" }, // SFD (bridge) at km 73.16; place 'Brown Bridge @ Top Of White's Hill' 47 m from km 73.26
    { km: [73.30, 76.85], name: 'Loma Alta Open Space Preserve' },          // protected area, km 73.16-81.27 (Old Railroad Grade down to Fairfax)
    { km: [76.85, 76.90], name: 'Glen Drive, Fairfax' },                    // Glen Fire Road trailhead (aid station, see segments/index.js)
  ],
  landmarks() { return []; },
};
