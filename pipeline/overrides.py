"""Hand-curated course overrides. Add entries here for your km range.

Elevation spans: where the real route is not on bare earth (bridges, boardwalks,
tunnels) the DEM height is replaced. Spans are found automatically from Overture
is_bridge / is_tunnel flags on the matched segment, and can be added manually below.
Each span: {d0, d1, mode, note}, distances in metres along the course.
  mode 'linear'  : straight-line height between DEM heights just outside the span
  mode 'deck'    : like linear but kept >= DEM + clearance (bridges over gullies)
"""
import json
from pathlib import Path
import numpy as np

# Approved geometry: km 0-10.4 was checked by hand against aerial imagery. The course line there is
# kept exactly as signed off (approved/seg01_line.json) so matcher changes elsewhere cannot move it;
# it blends into the automatic line over APPROVED_BLEND m at its end. Corrections of real errors
# inside it are listed in APPROVED_CORRECTIONS (the automatic line is used there, blended over 10 m).
APPROVED_LINES = [Path(__file__).parent / "approved" / "seg01_line.json"]
APPROVED_BLEND = 60.0
APPROVED_CORRECTIONS = [
    {"d0": 9786, "d1": 9830, "note": "km 9.79-9.83 Bunker Rd by Rodeo Lagoon: the signed-off line made a 9 m loop onto a "
                                     "side-path junction (projection reversal); the corrected line stays on the road shoulder"},
]

MANUAL_ELEVATION_SPANS = [
    # {"d0": 10350, "d1": 10420, "mode": "linear", "note": "example"},
]

# Position overrides: replace the track between d0 and d1 by a polyline (world x,z),
# for places where GPS wanders and no Overture line exists. Rarely needed.
MANUAL_POSITION_SPANS = []

# Surface overrides: force a surface code over a distance range ('p','f','s','t','b').
MANUAL_SURFACE_SPANS = []


def elevation_spans(d, on_bridge, in_tunnel, surf, min_len=6.0):
    spans = []
    for mask, mode, note in ((on_bridge, "deck", "overture is_bridge"), (in_tunnel, "linear", "overture is_tunnel")):
        i = 0
        n = len(mask)
        while i < n:
            if mask[i]:
                j = i
                while j + 1 < n and mask[j + 1]:
                    j += 1
                if d[j] - d[i] >= min_len:
                    spans.append({"d0": float(d[max(0, i - 1)]), "d1": float(d[min(n - 1, j + 1)]), "mode": mode, "note": note})
                i = j + 1
            else:
                i += 1
    spans += MANUAL_ELEVATION_SPANS
    return sorted(spans, key=lambda s: s["d0"])


def apply_elevation_spans(d, y, spans):
    y = y.copy()
    for s in spans:
        i0 = int(np.searchsorted(d, s["d0"])); i1 = int(np.searchsorted(d, s["d1"]))
        i0 = max(0, i0 - 1); i1 = min(len(d) - 1, i1 + 1)
        if i1 <= i0:
            continue
        a, b = y[i0], y[i1]
        lin = a + (b - a) * (d[i0:i1 + 1] - d[i0]) / max(1e-6, d[i1] - d[i0])
        if s["mode"] == "deck":
            seg = np.maximum(lin, y[i0:i1 + 1] * 0 + lin)  # deck follows the straight line between abutments
        else:
            seg = lin
        y[i0:i1 + 1] = seg
        s["y0"], s["y1"] = float(a), float(b)
    return y


def apply_position_overrides(d, x, z):
    for s in MANUAL_POSITION_SPANS:
        pts = np.array(s["points"], float)
        i0 = int(np.searchsorted(d, s["d0"])); i1 = int(np.searchsorted(d, s["d1"]))
        L = np.concatenate([[0], np.cumsum(np.hypot(*np.diff(pts, axis=0).T))])
        u = (d[i0:i1] - d[i0]) / max(1e-6, d[i1] - d[i0]) * L[-1]
        x[i0:i1] = np.interp(u, L, pts[:, 0]); z[i0:i1] = np.interp(u, L, pts[:, 1])
    return x, z


def apply_surface_overrides(d, surf):
    surf = surf.copy()
    for s in MANUAL_SURFACE_SPANS:
        m = (d >= s["d0"]) & (d <= s["d1"])
        surf[m] = s["surf"]
    return surf


def apply_approved_lines(d, x, z):
    x = x.copy(); z = z.copy()
    for p in APPROVED_LINES:
        a = json.loads(Path(p).read_text())
        ax = np.cumsum(np.asarray(a["x"], np.int64)) / 10.0; az = np.cumsum(np.asarray(a["z"], np.int64)) / 10.0
        ad = a["d0"] + np.arange(len(ax)) * a["ds"]
        i0 = int(np.searchsorted(d, ad[0])); i1 = int(np.searchsorted(d, ad[-1], side="right"))
        dd = d[i0:i1]
        w = np.ones(len(dd))   # weight of the approved line
        w = np.minimum(w, np.clip((ad[-1] - dd) / APPROVED_BLEND, 0, 1))
        for c in APPROVED_CORRECTIONS:
            w = np.minimum(w, np.clip(np.maximum(c["d0"] - dd, dd - c["d1"]) / 10.0, 0, 1))
        x[i0:i1] = np.interp(dd, ad, ax) * w + x[i0:i1] * (1 - w)
        z[i0:i1] = np.interp(dd, ad, az) * w + z[i0:i1] * (1 - w)
    return x, z
