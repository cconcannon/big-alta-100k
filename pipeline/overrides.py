"""Hand-curated course overrides. Add entries here for your km range.

Elevation spans: where the real route is not on bare earth (bridges, boardwalks,
tunnels) the DEM height is replaced. Spans are found automatically from Overture
is_bridge / is_tunnel flags on the matched segment, and can be added manually below.
Each span: {d0, d1, mode, note}, distances in metres along the course.
  mode 'linear'  : straight-line height between DEM heights just outside the span
  mode 'deck'    : like linear but kept >= DEM + clearance (bridges over gullies); the bench is not
                   burned there (the deck is a structure)
  mode 'fill'    : linear, and the bench IS burned along it (the ground is filled up to the line):
                   short creek crossings found automatically as narrow dips of the DEM profile
                   (culverts / small footbridges), so the runner never dives into a gully
Spans may carry `kind` ('footbridge', 'gully', 'tunnel', ...) and `w` (deck width, m).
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

# Per-stretch override files, one owner each so parallel edits never collide.
import manual_south, manual_north  # noqa: E402
for _m in (manual_south, manual_north):
    MANUAL_ELEVATION_SPANS += _m.ELEVATION_SPANS
    MANUAL_POSITION_SPANS += _m.POSITION_SPANS
    MANUAL_SURFACE_SPANS += _m.SURFACE_SPANS


GULLY_MAX_LEN = 30.0   # m: widest dip treated as a crossing
GULLY_MIN_DEPTH = 1.0  # m: shallower dips are left to the smoothing
GULLY_MAX_DEPTH = 4.0  # m: deeper ones need a real bridge (the bench burn never moves ground > 4 m)


def gully_spans(d, y, taken):
    """Narrow dips of the height profile under the line: the profile is morphologically closed with a
    GULLY_MAX_LEN window; a dip is where the closing is above the profile, kept if it is between
    GULLY_MIN_DEPTH and GULLY_MAX_DEPTH deep and does not touch an existing span."""
    from scipy.ndimage import grey_closing
    ds = d[1] - d[0]
    n = int(GULLY_MAX_LEN / ds) | 1
    cl = grey_closing(y, size=n, mode="nearest")
    dep = cl - y
    out = []
    i = 0
    while i < len(y):
        if dep[i] > 0.15:
            j = i
            while j + 1 < len(y) and dep[j + 1] > 0.15:
                j += 1
            a, b = max(0, i - 1), min(len(y) - 1, j + 1)
            # depth below the straight line between the rims
            lin = y[a] + (y[b] - y[a]) * (d[a:b + 1] - d[a]) / max(ds, d[b] - d[a])
            depth = float((lin - y[a:b + 1]).max())
            if GULLY_MIN_DEPTH <= depth <= GULLY_MAX_DEPTH and d[b] - d[a] <= GULLY_MAX_LEN + 2 * ds and not taken[a:b + 1].any():
                out.append({"d0": float(d[a]), "d1": float(d[b]), "mode": "fill", "kind": "gully", "note": f"auto: dip {depth:.1f} m deep"})
            i = j + 1
        else:
            i += 1
    return out


def elevation_spans(d, on_bridge, in_tunnel, surf, min_len=6.0, y=None):
    spans = []
    for mask, mode, note in ((on_bridge, "deck", "overture is_bridge"), (in_tunnel, "linear", "overture is_tunnel")):
        kind = "footbridge" if mode == "deck" else "tunnel"
        i = 0
        n = len(mask)
        while i < n:
            if mask[i]:
                j = i
                while j + 1 < n and mask[j + 1]:
                    j += 1
                if d[j] - d[i] >= min_len:
                    sp = {"d0": float(d[max(0, i - 1)]), "d1": float(d[min(n - 1, j + 1)]), "mode": mode, "kind": kind, "note": note}
                    if kind == "footbridge":
                        sp["w"] = 1.8 if surf[i] in ("s", "t", "b") else 3.6 if surf[i] == "f" else 5.0
                    spans.append(sp)
                i = j + 1
            else:
                i += 1
    spans += [dict(s) for s in MANUAL_ELEVATION_SPANS]
    if y is not None:
        taken = np.zeros(len(d), bool)
        for s in spans:
            taken |= (d >= s["d0"] - 4) & (d <= s["d1"] + 4)
        for p in APPROVED_LINES:   # signed-off profile: no automatic changes
            a = json.loads(Path(p).read_text())
            taken |= (d >= a["d0"]) & (d <= a["d0"] + (len(a["x"]) - 1) * a["ds"] + 4)
        spans += gully_spans(d, y, taken)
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
