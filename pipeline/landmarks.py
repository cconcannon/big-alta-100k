"""Landmark data for segment modules (things outside the near blocks that need real data).
Writes data/out/landmarks/<name>.json. Each builder is keyed by segment id and runs when a
build's km range overlaps the segment's range.

seg01: skyline_sf.json -- tall buildings (>= 28 m) of San Francisco's skyline (Overture),
       as footprints (world metres, rounded to 0.1 m) + base height + height."""
import numpy as np
from shapely import wkb
from common import OUT, write_json, log, ll_to_world
from overture import fetch
from terrain import to_world_geom
from sources import dem_grid, bilinear

LDIR = OUT / "landmarks"


def skyline_sf(force=False):
    fp = LDIR / "skyline_sf.json"
    if fp.exists() and not force:
        return
    bbox = (-122.475, 37.745, -122.385, 37.812)  # Presidio edge .. Embarcadero, Twin Peaks .. Marina
    blds = fetch("buildings/building", *bbox)
    out = []
    for b in blds:
        h = b.get("height") or ((b.get("num_floors") or 0) * 3.6)
        if not h or h < 28:
            continue
        g = to_world_geom(wkb.loads(b["geometry"]))
        if g.geom_type == "MultiPolygon":
            g = max(g.geoms, key=lambda q: q.area)
        if g.geom_type != "Polygon" or g.area < 40:
            continue
        g = g.simplify(0.8)
        xs, zs = np.array(g.exterior.coords).T
        out.append(dict(p=[[round(x, 1), round(z, 1)] for x, z in zip(xs[:-1], zs[:-1])], h=round(h, 1), name=(b.get("names") or {}).get("primary") or "", roof=b.get("roof_shape") or ""))
    # base heights from the 10 m DEM
    if out:
        cx = np.array([np.mean([p[0] for p in b["p"]]) for b in out]); cz = np.array([np.mean([p[1] for p in b["p"]]) for b in out])
        x0, x1, z0, z1 = cx.min() - 50, cx.max() + 50, cz.min() - 50, cz.max() + 50
        g = dem_grid(x0, z0, x1, z1, int((x1 - x0) / 10), int((z1 - z0) / 10), use_lidar=False)
        g = np.nan_to_num(g, nan=0)
        base = bilinear(g, (cx - x0) / 10 - 0.5, (cz - z0) / 10 - 0.5)
        for b, y in zip(out, base):
            b["y"] = round(float(max(0, y)), 1)
    write_json(fp, dict(buildings=out))
    log(f"skyline_sf.json: {len(out)} buildings >= 28 m")


BUILDERS = {"seg01": ((0.0, 10.4), [skyline_sf])}


def build_for_range(km0, km1, force=False):
    for seg, ((a, b), fns) in BUILDERS.items():
        if km1 >= a and km0 <= b:
            for f in fns:
                f(force)
