// Segment 7: Glen Drive to Big Rock (km 76.9 - 84.7).
// Places: every name is an Overture feature at that km of the course (release 2026-12-16.0), see the comments.
export const segment = {
  id: 'seg07', name: 'Glen Drive to Big Rock', km: [76.9, 84.7],
  places: [
    { km: [76.90, 77.00], name: 'Glen Drive, Fairfax' },                    // Glen Fire Road trailhead (aid station)
    { km: [77.00, 81.15], name: 'Loma Alta Open Space Preserve' },          // protected area, km 73.16-81.27
    { km: [81.15, 84.55], name: 'Loma Alta' },                              // place 'Loma Alta' 15 m from km 81.30; Loma Alta Fire Road km 82.35-84.66
    { km: [84.55, 84.70], name: 'Big Rock, Lucas Valley Road' },            // place 'Big Rock' 30 m from km 84.75; Lucas Valley Road km 84.79
  ],
  landmarks() { return []; },
};
