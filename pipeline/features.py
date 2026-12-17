"""Per-near-block scenery features -> data/out/terrain/near_<ix>_<iz>.f.json
  trees:  [[x, z, y, h, r, species], ...]  x/z/y relative to block origin, decimetres (ints)
  shrubs: [[x, z, y, h], ...]               (only within SHRUB_R of the course)
  buildings: [{p: [[x,z]...] (dm, block-relative), y: base (dm), h: height (dm), roof: 'flat'|'hip'|'gable',
               rc: roof rgb hex, wc: wall rgb hex, name}]
Species codes: e eucalyptus, c Monterey cypress, p pine, o oak/bay (broadleaf), w willow."""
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
from terrain import to_world_geom, bbox_ll, course_dense, TDIR

SHRUB_R = 70.0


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
    # ------------------------------------------------ trees from canopy height (1 m)
    n = int(NEAR_BLOCK)
    chm = np.nan_to_num(chm_grid(x0, z0, x1, z1, n, n)).astype(np.float32)
    chm_s = gaussian_filter(chm, 1.0)
    peaks = (chm_s == maximum_filter(chm_s, size=7)) & (chm_s > 3.0)
    zz, xx = np.nonzero(peaks)
    trees = []
    cd = course_dense(course, x0, z0, x1, z1, step=2.0)
    ctree = cKDTree(np.stack([cd["x"], cd["z"]], 1)) if cd is not None else None
    for j, i in zip(zz, xx):
        h = float(chm_s[j, i]) * 1.08
        x, z = x0 + i + 0.5 + rng.uniform(-0.5, 0.5), z0 + j + 0.5 + rng.uniform(-0.5, 0.5)
        if ctree is not None:
            dd, _ = ctree.query([x, z])
            if dd < 2.5:  # never on the trail itself
                continue
        y = float(hat(x, z))
        if y < 0.3:
            continue
        # crown radius: extent of the canopy blob above half height around the peak
        win = chm_s[max(0, j - 8):j + 9, max(0, i - 8):i + 9]
        r = max(1.2, min(9.0, math.sqrt((win > h * 0.45).sum() / math.pi) * 0.85))
        if h > 22:
            sp = "e"
        elif h > 12:
            sp = "c" if rng.random() < 0.6 else "e"
        elif y < 25 and h < 9:
            sp = "w"
        elif h > 7:
            sp = "c" if rng.random() < 0.5 else "o"
        else:
            sp = "o"
        trees.append([round((x - x0) * 10), round((z - z0) * 10), round(y * 10), round(h * 10), round(r * 10), sp])
    # ------------------------------------------------ shrubs (coastal scrub) near the course
    shrubs = []
    if cd is not None:
        naip = naip_grid(x0, z0, x1, z1, NEAR_CRES, NEAR_CRES).astype(np.float32) / 255
        lum = naip @ np.array([0.2126, 0.7152, 0.0722], np.float32)
        tex = np.abs(lum - gaussian_filter(lum, 2.0))
        dark = gaussian_filter(((lum < 0.30) & (tex > 0.02)).astype(np.float32), 2.0)
        scale = NEAR_CRES / NEAR_BLOCK
        # candidate points near the course
        cand = rng.uniform(0, 1, (int(len(cd["x"]) * 2 * SHRUB_R * 2 / 8), 2))
        k = rng.integers(0, len(cd["x"]), len(cand))
        ang = rng.uniform(0, 2 * np.pi, len(cand)); rad = np.sqrt(rng.uniform(0, 1, len(cand))) * SHRUB_R
        px = cd["x"][k] + np.cos(ang) * rad; pz = cd["z"][k] + np.sin(ang) * rad
        inb = (px > x0) & (px < x1) & (pz > z0) & (pz < z1)
        px, pz = px[inb], pz[inb]
        dd, _ = ctree.query(np.stack([px, pz], 1))
        ci = np.clip(((px - x0) * scale).astype(int), 0, NEAR_CRES - 1); cj = np.clip(((pz - z0) * scale).astype(int), 0, NEAR_CRES - 1)
        prob = dark[cj, ci] * (dd > 2.2)
        keep = rng.uniform(0, 1, len(px)) < prob * 0.9
        ch = chm[np.clip((pz - z0).astype(int), 0, n - 1), np.clip((px - x0).astype(int), 0, n - 1)]
        for x, z, c in zip(px[keep], pz[keep], ch[keep]):
            if c > 3:
                continue
            y = float(hat(x, z))
            if y < 0.5:
                continue
            h = float(np.clip(c if c > 0.6 else rng.uniform(0.6, 1.8), 0.5, 2.8))
            shrubs.append([round((x - x0) * 10), round((z - z0) * 10), round(y * 10), round(h * 10)])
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
    # ------------------------------------------------ inland water surfaces (lagoons, ponds) clipped to the block
    water = []
    box = Polygon([(x0, z0), (x1, z0), (x1, z1), (x0, z1)])
    for f in fetch("base/water", *bbox_ll(x0, z0, x1, z1, 10)):
        g = wkb.loads(f["geometry"])
        if g.geom_type not in ("Polygon", "MultiPolygon") or f["subtype"] not in ("lake", "pond", "reservoir", "water") or f["class"] in ("bay", "strait"):
            continue
        gw = to_world_geom(g)
        if gw.area < 150:
            continue
        # level: hydro-flattened lidar inside the full polygon
        bx0, bz0, bx1, bz1 = gw.bounds
        from terrain import rasterize_world
        nx, nz = max(4, int((bx1 - bx0) / 2)), max(4, int((bz1 - bz0) / 2))
        dg = dem_grid(bx0, bz0, bx1, bz1, nx, nz)
        msk = rasterize_world([(gw, 1)], bx0, bz0, bx1, bz1, nx, nz).astype(bool)
        vals = dg[msk & ~np.isnan(dg)]
        level = float(np.percentile(vals, 30)) if vals.size else 0.0
        level = max(level, 0.0)
        cl = gw.buffer(1.5).intersection(box)  # slight overlap onto the shore hides the seam
        for part in (cl.geoms if hasattr(cl, "geoms") else [cl]):
            if part.geom_type != "Polygon" or part.area < 20:
                continue
            part = part.simplify(0.5)
            water.append(dict(p=[[round((x - x0) * 10), round((z - z0) * 10)] for x, z in list(part.exterior.coords)[:-1]], y=round(level * 100), name=(f.get("names") or {}).get("primary") or ""))
    write_json(fp, dict(block=name, x0=x0, z0=z0, trees=trees, shrubs=shrubs, buildings=bl, water=water))
    log(f"features {name}: {len(trees)} trees, {len(shrubs)} shrubs, {len(bl)} buildings, {len(water)} water polygons")
