// Segment 8: Big Rock to Marinwood (km 84.7 - 98.65).
// Places: every name is an Overture feature at that km of the course (release 2026-12-16.0), see the comments.
// Big Rock itself is in the lidar terrain (no separate model).
export const segment = {
  id: 'seg08', name: 'Big Rock to Marinwood', km: [84.7, 98.65],
  places: [
    { km: [84.70, 84.85], name: 'Big Rock, Lucas Valley Road' },            // place 'Big Rock' 30 m from km 84.75; road crossed km 84.79
    { km: [84.85, 86.10], name: 'Big Rock' },
    { km: [86.10, 86.50], name: 'Miller Creek' },                           // stream crossed km 86.15 (Big Rock Trail bridges km 86.15, 86.45)
    { km: [86.50, 93.53], name: 'Big Rock Ridge' },                         // Big Rock Ridge Fire Road, km 88.87-94.12
    { km: [93.53, 97.88], name: 'Descent to Marinwood' },        // fire road km 94.12-97.88 (no named feature beside it)
    { km: [97.88, 98.57], name: 'Marinwood, Miller Creek Road' },           // Queenstone Drive km 97.89; Miller Creek Road km 97.98-98.49
    { km: [98.57, 98.66], name: 'Marinwood Community Park' },               // park/park on the line km 98.57-98.65 (finish)
  ],
  landmarks() { return []; },
};
