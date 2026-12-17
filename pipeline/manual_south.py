"""Hand-curated course overrides for km 10.4-57.4 (Rodeo Beach to Lake Lagunitas).

Entry formats are documented in overrides.py (distances d0/d1 are metres along the course):
  ELEVATION_SPANS: {"d0", "d1", "mode": "linear" | "deck" | "fill", "note", optional "kind", "w"}
  POSITION_SPANS:  {"d0", "d1", "points": [[x, z], ...], "note"}   world metres
  SURFACE_SPANS:   {"d0", "d1", "surf": "p" | "f" | "s" | "t" | "b", "note"}
Every entry needs a note saying what was seen and where (imagery, lidar, map data).
"""
ELEVATION_SPANS = []
POSITION_SPANS = []
SURFACE_SPANS = []
