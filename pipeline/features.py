"""Per-near-block scenery features -> data/out/terrain/near_<ix>_<iz>.f.json
  v: 2 (packed vegetation; see pipeline/forest.py for the tp / sp / trail / cc encodings and species codes)
  buildings: [{p: [[x,z]...] (dm, block-relative), y: base (dm), h: height (dm), roof: 'flat'|'hip'|'gable',
               rc: roof rgb hex, wc: wall rgb hex, name}]
  water: [{p: [[x,z]...] (dm), y: level (cm), name}]
Version 1 files (segment 1) had plain lists trees [[x, z, y, h, r, species]] and shrubs [[x, z, y, h]];
the runtime still reads them."""
import math
import numpy as np
from PIL import Image
from scipy.ndimage import maximum_filter, gaussian_filter, label
from scipy.spatial import cKDTree
from shapely import wkb
from shapely.geometry import Polygon
from common import *
from sources import chm_grid, naip_grid, dem_grid, bilinear
from overture import fetch
from terrain import to_world_geom, bbox_ll, course_dense, lake_level, TDIR
import forest



def heights_of(name):
    h = np.asarray(Image.open(TDIR / f"{name}.h.png")).astype(np.float32) / H_SCALE + H_OFFSET
    return h


def build_features(ix, iz, course, force=False):
    name = block_name("near", ix, iz)
    fp = TDIR / f"{name}.f.json"
    if fp.exists() and not force:
        return
    x0, z0, x1, z1 = block_bounds(NEAR_BLOCK, ix, iz)
    H = heights_of(name)
    res = NEAR_BLOCK / (NEAR_HRES - 1)
    hat = lambda xs, zs: bilinear(H, (np.asarray(xs) - x0) / res, (np.asarray(zs) - z0) / res)
    seed = ix * 1000 + iz   # blocks west/north of the origin have negative indices; seeds must be >= 0
    rng = np.random.default_rng(seed if seed >= 0 else (1 << 31) - seed)
    # ------------------------------------------------ vegetation (forest.py): trees, shrubs, understory, canopy cover
    cd = course_dense(course, x0, z0, x1, z1, step=0.5)
    veg, counts = forest.build(x0, z0, x1, z1, H, cd, rng, name, course)
    # ------------------------------------------------ buildings
    bl = []
    blds = fetch("buildings/building", *bbox_ll(x0, z0, x1, z1, 10))
    naip = None
    for b in blds:
        if b.get("is_underground"):
            continue
        g = to_world_geom(wkb.loads(b["geometry"]))
        if g.geom_type == "MultiPolygon":
            g = max(g.geoms, key=lambda q: q.area)
        if g.geom_type != "Polygon" or g.area < 6:
            continue
        c = g.centroid
        if not (x0 <= c.x < x1 and z0 <= c.y < z1):
            continue  # each building belongs to exactly one block (by centroid)
        g = g.simplify(0.3)
        xs, zs = np.array(g.exterior.coords).T
        base = float(np.min(hat(np.clip(xs, x0, x1), np.clip(zs, z0, z1))))
        h = b.get("height") or ((b.get("num_floors") or 0) * 3.3) or (3.5 + min(6, math.sqrt(g.area) * 0.25))
        roof = b.get("roof_shape") or ("hip" if g.area < 900 and h < 14 else "flat")
        if naip is None:
            naip = naip_grid(x0, z0, x1, z1, NEAR_CRES, NEAR_CRES)
        inner = g.buffer(-1.0)
        pc = inner.representative_point() if not inner.is_empty else c
        sc = NEAR_CRES / NEAR_BLOCK
        cx, cz = int((pc.x - x0) * sc), int((pc.y - z0) * sc)
        patch = naip[max(0, cz - 2):cz + 3, max(0, cx - 2):cx + 3].reshape(-1, 3)
        rc = np.median(patch, 0).astype(int) if len(patch) else np.array([150, 150, 150])
        bl.append(dict(p=[[round((x - x0) * 10), round((z - z0) * 10)] for x, z in zip(xs[:-1], zs[:-1])], y=round(base * 10), h=round(h * 10),
                       roof=roof if roof in ("flat", "hip", "gable", "pyramidal") else "flat", rc="%02x%02x%02x" % tuple(rc), wc=b.get("facade_color") or "",
                       name=(b.get("names") or {}).get("primary") or "", cls=b.get("class") or ""))
    water = water_polys(x0, z0, x1, z1)
    write_json(fp, dict(block=name, x0=x0, z0=z0, buildings=bl, water=water, **veg))
    log(f"features {name}: {veg['tn']} trees, {veg['sn']} shrubs {counts}, {len(veg['trail'])} trail records, {len(bl)} buildings, {len(water)} water polygons, {fp.stat().st_size / 1048576:.2f} MiB")


def water_polys(x0, z0, x1, z1):
    """Inland water surfaces (lagoons, ponds) clipped to the block, at the terrain's per-lake level."""
    water = []
    box = Polygon([(x0, z0), (x1, z0), (x1, z1), (x0, z1)])
    for f in fetch("base/water", *bbox_ll(x0, z0, x1, z1, 10)):
        g = wkb.loads(f["geometry"])
        if g.geom_type not in ("Polygon", "MultiPolygon") or f["subtype"] not in ("lake", "pond", "reservoir", "water") or f["class"] in ("bay", "strait"):
            continue
        gw = to_world_geom(g)
        if gw.area < 150:
            continue
        # level: the same per-lake level the terrain uses for its water mask and bed (terrain.lake_level:
        # 30th percentile of the hydro-flattened DEM over the whole polygon, identical in every block)
        level = lake_level(f["id"], gw)
        cl = gw.buffer(1.5).intersection(box)  # slight overlap onto the shore hides the seam
        for part in (cl.geoms if hasattr(cl, "geoms") else [cl]):
            if part.geom_type != "Polygon" or part.area < 20:
                continue
            part = part.simplify(0.5)
            water.append(dict(p=[[round((x - x0) * 10), round((z - z0) * 10)] for x, z in list(part.exterior.coords)[:-1]], y=round(level * 100), name=(f.get("names") or {}).get("primary") or ""))
    return water


if __name__ == "__main__":
    # python3 pipeline/features.py --relevel : rewrite only the water polygons of every existing near
    # f.json (levels from terrain.lake_level), leaving vegetation and buildings untouched
    import sys, json
    if "--relevel" in sys.argv:
        for fp in sorted(TDIR.glob("near_*.f.json")):
            j = json.loads(fp.read_text())
            if not j.get("water"):
                continue
            x0, z0 = j["x0"], j["z0"]
            j["water"] = water_polys(x0, z0, x0 + NEAR_BLOCK, z0 + NEAR_BLOCK)
            write_json(fp, j)
            log(f"relevel {fp.name}: " + ", ".join(f"{w['name'] or '-'} {w['y'] / 100:.2f}" for w in j["water"]))
