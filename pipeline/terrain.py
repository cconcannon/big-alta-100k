"""Terrain blocks: near (2 m heights / 1 m colour), mid (32 m / 8 m) and far (160 m / 80 m).

Files written to data/out/terrain/:
  near_<ix>_<iz>.h.png    16-bit grey, NEAR_HRES^2 vertex heights (edges shared with neighbours)
  near_<ix>_<iz>.c.jpg    RGB colour (NAIP, colour-matched to race-week Sentinel-2, elevated-structure ghosts removed)
  near_<ix>_<iz>.m.png    8-bit grey, path/road surface coverage (0..255), same grid as the colour
  mid_<ix>_<iz>.h.png / .c.jpg, far.h.png / far.c.jpg
Heights decode: h = v / H_SCALE + H_OFFSET (see common.py)."""
import math, io
import numpy as np
from PIL import Image, ImageDraw
from scipy.ndimage import gaussian_filter, distance_transform_edt, binary_dilation, zoom as ndzoom
from scipy.spatial import cKDTree
from rasterio.features import rasterize
from shapely import wkb
from shapely.geometry import LineString, Polygon, mapping
from shapely.ops import transform as shp_transform
from common import *
from sources import dem_grid, naip_grid, s2_grid, worldcover_grid, terrarium_grid, world_transform, bilinear
from overture import fetch
import track as trk

TDIR = OUT / "terrain"
TDIR.mkdir(parents=True, exist_ok=True)
SEA_LEVEL = 0.0   # visual water level; lidar is hydro-flattened below 0 so the shoreline matches it
RELIEF_DISP = 0.6  # NAIP relief displacement (m east per m of height) measured on the Golden Gate Bridge

PAVED_CLASSES = {"primary", "secondary", "tertiary", "residential", "living_street"}
PATH_W = {"path": 1.4, "footway": 1.6, "bridleway": 1.6, "steps": 1.6, "cycleway": 2.5, "track": 3.5, "pedestrian": 3,
          "residential": 7, "service": 4.5, "unclassified": 6, "tertiary": 8, "secondary": 9, "primary": 11, "living_street": 5,
          "unknown": 4, "motorway": 20, "trunk": 16}


def to_world_geom(g):
    def f(lon, lat, z=None):
        x, zz = ll_to_world(np.asarray(lat), np.asarray(lon))
        return x, zz
    return shp_transform(f, g)


def bbox_ll(x0, z0, x1, z1, pad=0.0):
    lat_a, lon_a = world_to_ll(x0 - pad, z1 + pad)
    lat_b, lon_b = world_to_ll(x1 + pad, z0 - pad)
    lat_c, lon_c = world_to_ll(x0 - pad, z0 - pad)
    lat_d, lon_d = world_to_ll(x1 + pad, z1 + pad)
    return (min(lon_a, lon_c) - 1e-4, min(lat_a, lat_d) - 1e-4, max(lon_b, lon_d) + 1e-4, max(lat_c, lat_b) + 1e-4)


def _world_affine(x0, z0, x1, z1, nx, nz):
    # affine mapping world (x, z) -> pixel with row 0 at z0 (north). rasterize expects geometry in the
    # transform's coordinate space: we use x and -z ("north-up") to stay a normal affine.
    from rasterio.transform import Affine
    return Affine((x1 - x0) / nx, 0, x0, 0, -(z1 - z0) / nz, -z0)


def rasterize_world(geoms, x0, z0, x1, z1, nx, nz):
    """geoms in world (x, z): flip z for the north-up affine."""
    from shapely.affinity import scale
    tr = _world_affine(x0, z0, x1, z1, nx, nz)
    shapes = [(mapping(scale(g, 1, -1, origin=(0, 0))), v) for g, v in geoms]
    if not shapes:
        return np.zeros((nz, nx), np.uint8)
    return rasterize(shapes, out_shape=(nz, nx), transform=tr, fill=0, dtype=np.uint8)


def water_mask(x0, z0, x1, z1, nx, nz, h, lidar_ok=None):
    """Open-water mask (ocean/bay/lagoon) and water-surface level per pixel.
    Lidar is hydro-flattened (water < 0 m), so there the shoreline comes from height;
    elsewhere from WorldCover class 80 at low elevation."""
    wc = worldcover_grid(x0, z0, x1, z1, nx, nz)
    hh = np.nan_to_num(h, nan=-5)
    if lidar_ok is None:
        lidar_ok = np.zeros(h.shape, bool)
    m = np.where(lidar_ok, hh < -0.2, (wc == 80) & (hh < 2.5))
    level = np.full((nz, nx), SEA_LEVEL, np.float32)
    inland = np.zeros((nz, nx), bool)
    feats = fetch("base/water", *bbox_ll(x0, z0, x1, z1, 50))
    for f in feats:
        g = wkb.loads(f["geometry"])
        if g.geom_type not in ("Polygon", "MultiPolygon") or f["subtype"] in ("human_made",):
            continue
        r = rasterize_world([(to_world_geom(g), 1)], x0, z0, x1, z1, nx, nz).astype(bool)
        if not r.any():
            continue
        if f["subtype"] in ("lake", "pond", "reservoir", "water") and f["class"] not in ("bay", "strait"):
            lv = lake_level(f["id"], to_world_geom(g))
            level[r] = lv
            inland |= r
            m |= r
        else:
            m |= r & (hh < 3.0) & ~lidar_ok
    m |= np.isnan(h)
    return m, level, inland


_LAKE_LEVELS = {}


def lake_level(fid, gw):
    """Water level of an inland water polygon: 30th percentile of the DEM over the whole polygon at
    4 m (lidar is hydro-flattened, so this is the flat water surface), the same for every block the
    polygon touches (it used to be computed from the block's own pixels, which differed per block)."""
    if fid in _LAKE_LEVELS:
        return _LAKE_LEVELS[fid]
    bx0, bz0, bx1, bz1 = gw.bounds
    nx = int(min(1500, max(4, (bx1 - bx0) / 4))); nz = int(min(1500, max(4, (bz1 - bz0) / 4)))
    hh = dem_grid(bx0, bz0, bx1, bz1, nx, nz, use_lidar=False)   # 3DEP 10 m is hydro-flattened too; no lidar downloads, cache-independent
    r = rasterize_world([(gw, 1)], bx0, bz0, bx1, bz1, nx, nz).astype(bool)
    vals = hh[r & ~np.isnan(hh)]
    lv = max(float(np.percentile(vals, 30)), SEA_LEVEL) if vals.size else SEA_LEVEL
    _LAKE_LEVELS[fid] = lv
    return lv


def apply_water(h, m, level):
    h = np.where(np.isnan(h), -6.0, h)
    # push water bed below the surface; feather the shore over ~6 m so beaches slope in
    d = distance_transform_edt(m)  # px inside water from shore
    target = level - np.minimum(1.0 + d * 0.5, 6.0)
    return np.where(m, np.minimum(h, target), h).astype(np.float32)


# ---------------------------------------------------------------- course helpers
def course_dense(course, x0, z0, x1, z1, pad=40.0, step=0.5):
    """Track densified at `step` m inside a box, excluding elevation-override spans."""
    X, Z, Y, D, S = course["X"], course["Z"], course["Y"], course["D"], course["surf"]
    inb = (X > x0 - pad) & (X < x1 + pad) & (Z > z0 - pad) & (Z < z1 + pad)
    if not inb.any():
        return None
    idx = np.nonzero(inb)[0]
    i0, i1 = max(0, idx[0] - 1), min(len(X) - 1, idx[-1] + 1)
    d = np.arange(D[i0], D[i1], step)
    out = dict(x=np.interp(d, D, X), z=np.interp(d, D, Z), y=np.interp(d, D, Y), d=d)
    si = np.clip((d / course["ds"]).astype(int), 0, len(S) - 1)
    out["surf"] = np.array(list(S))[si]
    span = np.zeros(len(d), bool)
    for s in course["spans"]:
        if s.get("mode") == "fill":
            continue   # filled crossings are burned like the rest of the bench
        span |= (d >= s["d0"] - 4) & (d <= s["d1"] + 4)
    out["span"] = span
    return out


def burn_track(h, x0, z0, res, cd):
    """Flatten the cross-section of the course into the heightfield (trail bench)."""
    if cd is None:
        return h
    n = h.shape[0]
    keep = ~cd["span"]
    if not keep.any():
        return h
    pts = np.stack([cd["x"][keep], cd["z"][keep]], 1)
    tree = cKDTree(pts)
    xs = x0 + np.arange(n) * res; zs = z0 + np.arange(n) * res
    X, Z = np.meshgrid(xs, zs)
    dist, j = tree.query(np.stack([X.ravel(), Z.ravel()], 1), distance_upper_bound=12)
    dist = dist.reshape(n, n); j = np.where(np.isfinite(dist.ravel()), j, 0).reshape(n, n)
    w_half = np.vectorize(lambda c: trk.WIDTH.get(c, 1.3) / 2)(cd["surf"][keep])[j]
    ty = cd["y"][keep][j]
    dh = np.abs(h - ty)
    # transition from the bench edge back to natural ground: 3 m, wider where the cut / fill is high,
    # so cut banks and fill slopes stay at most ~1:1 instead of walls on steep side slopes
    tw = np.maximum(3.0, dh * 1.0)
    t = np.clip((dist - w_half) / tw, 0, 1)
    wt = 1 - t * t * (3 - 2 * t)
    wt[~np.isfinite(dist)] = 0
    wt *= np.clip((6.0 - dh) / 2.0, 0, 1)  # never drag cliffs / structures (fades out from 4 to 6 m)
    return (h * (1 - wt) + ty * wt).astype(np.float32)


# ---------------------------------------------------------------- colour
# One colour scale for every block and level. The race-week Sentinel-2 TCI is decoded as display
# sRGB (gamma 2.2) and scaled by S2_GAIN in linear light. That decoding and 4.4 are what the
# signed-off segment-1 blocks had (their per-block NAIP/S2 factors over land were 4.2-4.6), so their
# look is kept; every other block and the mid and far levels now use the same constant. (The earlier
# per-block factor, 4-10 over land and up to 47 over sea, made a step at every block seam, and mid/far
# used a different curve that left them 2-3x darker than near.) In sRGB terms mid/far = TCI x 1.96.
S2_GAIN = 4.4


def s2_albedo(x0, z0, x1, z1, nx, nz):
    """Display albedo (linear RGB) from the race-week Sentinel-2 scene, NaN where no data."""
    s2 = s2_grid(x0, z0, x1, z1, nx, nz)["TCI"]
    bad = np.isnan(s2[..., 0]) | (np.nan_to_num(s2).sum(-1) <= 0)
    a = (np.clip(np.nan_to_num(s2), 0, 255) / 255.0) ** 2.2 * S2_GAIN
    a[bad] = np.nan
    return a


def colour_match(naip, x0, z0, x1, z1):
    """Low-frequency colour from race-week Sentinel-2 (globally scaled, see S2_GAIN), high-frequency
    detail from NAIP: out = NAIP * (S2 low-pass / NAIP low-pass)."""
    n = naip.shape[0]
    ns = max(8, int(round((x1 - x0) / 10)))
    s2a = s2_albedo(x0, z0, x1, z1, ns, ns)
    lin = lambda a: (np.clip(a, 0, 255) / 255.0) ** 2.2
    nl = lin(naip.astype(np.float32))
    nlow = gaussian_filter(nl, sigma=(n / ns * 1.2, n / ns * 1.2, 0))
    valid = ~np.isnan(s2a[..., 0])
    s2up = np.stack([ndzoom(np.nan_to_num(s2a[..., k]), n / ns, order=1) for k in range(3)], -1)[:n, :n]
    vup = ndzoom(valid.astype(np.float32), n / ns, order=1)[:n, :n] > 0.99
    s2up = gaussian_filter(s2up, sigma=(n / ns * 0.6, n / ns * 0.6, 0))
    # brightness and chroma ratios separately, both at the S2 scale as in the signed-off segment 1;
    # chroma is limited to x0.67..1.5 per channel (the 10 m S2 neighbourhood otherwise tints grey
    # roads and roofs green/cyan), brightness to x0.4..2.2 (sea glint in NAIP vs dark S2 water)
    lum = lambda a: a[..., 0] * 0.2126 + a[..., 1] * 0.7152 + a[..., 2] * 0.0722
    ls, ln = lum(s2up) + 0.004, lum(nlow) + 0.004
    rl = np.clip(ls / ln, 0.4, 2.2)
    rc = np.clip(((s2up + 0.004) / ls[..., None]) / ((nlow + 0.004) / ln[..., None]), 0.67, 1.5)
    ratio = rl[..., None] * rc
    if (~vup).any():
        # no S2 (scene edge): fall back to the global NAIP->S2 scale so there is no seam either
        ratio = np.where(vup[..., None], ratio, 1.0)
    out = nl * ratio
    return np.clip(out ** (1 / 2.2) * 255, 0, 255).astype(np.uint8)


def pushpull_fill(img, mask):
    """Fill masked pixels by pyramid push-pull interpolation of the unmasked ones."""
    img = img.astype(np.float32)
    w = (~mask).astype(np.float32)
    levels = []
    a, ww = img * w[..., None], w
    while min(a.shape[:2]) > 4:
        levels.append((a, ww))
        h2, w2 = a.shape[0] // 2, a.shape[1] // 2
        a = a[:h2 * 2, :w2 * 2].reshape(h2, 2, w2, 2, 3).sum((1, 3))
        ww = ww[:h2 * 2, :w2 * 2].reshape(h2, 2, w2, 2).sum((1, 3))
    cur = a / np.maximum(ww, 1e-6)[..., None]
    for a, ww in reversed(levels):
        up = np.repeat(np.repeat(cur, 2, 0), 2, 1)
        up = np.pad(up, ((0, a.shape[0] - up.shape[0]), (0, a.shape[1] - up.shape[1]), (0, 0)), mode="edge")
        up = gaussian_filter(up, sigma=(1, 1, 0))
        known = a / np.maximum(ww, 1e-6)[..., None]
        wn = np.clip(ww, 0, 1)[..., None]
        cur = known * wn + up * (1 - wn)
    return np.where(mask[..., None], cur, img).astype(np.uint8)


def texture_fill(img, mask, valid, offsets=None, sigma=3.0):
    """Fill masked pixels so they read as ground, not as a blur: low frequencies from push-pull
    interpolation, high-frequency detail (img - blur) copied from the nearest-ranked donor offset whose
    source pixel is unmasked and valid (land). Deterministic."""
    low = pushpull_fill(img, mask | ~valid).astype(np.float32)   # interpolate from natural ground only
    f = img.astype(np.float32)
    det = f - gaussian_filter(f, sigma=(sigma, sigma, 0))
    if offsets is None:
        offsets = [(dx, dz) for r in (60, 90, 120, 160, 220) for dx, dz in ((-r, 0), (0, r), (0, -r), (r, 0), (-r, r), (-r, -r), (r, r), (r, -r))]
    n0, n1 = img.shape[:2]
    jj, ii = np.nonzero(mask)
    out_det = np.zeros((len(jj), 3), np.float32); done = np.zeros(len(jj), bool)
    for dx, dz in offsets:
        if done.all():
            break
        si = ii + dx; sj = jj + dz
        ok = ~done & (si >= 0) & (si < n1) & (sj >= 0) & (sj < n0)
        k = np.nonzero(ok)[0]
        good = ~mask[sj[k], si[k]] & valid[sj[k], si[k]]
        k = k[good]
        out_det[k] = det[sj[k], si[k]]; done[k] = True
    res = low.copy()
    res[jj, ii] = gaussian_filter(low, sigma=(sigma, sigma, 0))[jj, ii] + out_det
    # feather 3 px at the mask edge
    w = np.clip(distance_transform_edt(mask) / 3.0, 0, 1)[..., None]
    return np.clip(f * (1 - w) + res * w, 0, 255).astype(np.uint8)


def elevated_ghost_mask(x0, z0, x1, z1, n, demfn):
    """Pixels where NAIP shows an elevated structure displaced from its true position
    (bridges/viaducts): union of the true footprint and its east-displaced image."""
    segs = fetch("transportation/segment", *bbox_ll(x0, z0, x1, z1, 300))
    polys = []
    for s in segs:
        if s["subtype"] != "road" or not s.get("road_flags"):
            continue
        rules = [r for r in s["road_flags"] if "is_bridge" in (r.get("values") or [])]
        if not rules:
            continue
        g = to_world_geom(wkb.loads(s["geometry"]))
        L = g.length
        if L < 30:
            continue
        for r in rules:
            b = r.get("between") or [0, 1]
            sub = [g.interpolate(t * L) for t in np.linspace(b[0], b[1], max(2, int((b[1] - b[0]) * L / 4)))]
            xs = np.array([p.x for p in sub]); zs = np.array([p.y for p in sub])
            ground = demfn(xs, zs)
            deck = np.interp(np.arange(len(xs)), [0, len(xs) - 1], [ground[0], ground[-1]])
            hgt = np.clip(deck - ground, 0, None)
            if hgt.max() < 8:
                continue
            w = PATH_W.get(s["class"], 6) / 2 + 5
            for k in range(len(xs) - 1):
                if hgt[k] < 6:
                    continue
                a = (xs[k], zs[k]); bb = (xs[k + 1], zs[k + 1])
                da = RELIEF_DISP * hgt[k]; db = RELIEF_DISP * hgt[k + 1]
                quad = Polygon([a, bb, (bb[0] + db, bb[1]), (a[0] + da, a[1])]).buffer(w)
                polys.append(quad)
    if not polys:
        return np.zeros((n, n), bool)
    from shapely.ops import unary_union
    u = unary_union(polys)
    if u.is_empty or not u.intersects(Polygon([(x0, z0), (x1, z0), (x1, z1), (x0, z1)])):
        return np.zeros((n, n), bool)
    return rasterize_world([(u, 1)], x0, z0, x1, z1, n, n).astype(bool)


def path_coverage(x0, z0, x1, z1, n, cd, ss=2):
    """Anti-aliased coverage of trails/roads (Overture lines + the course itself)."""
    N = n * ss
    im = Image.new("L", (N, N), 0)
    dr = ImageDraw.Draw(im)
    sc = N / (x1 - x0)
    def draw(xs, zs, w, val=255):
        pts = list(zip((xs - x0) * sc, (zs - z0) * sc))
        if len(pts) >= 2:
            wpx = max(1, int(round(w * sc)))
            dr.line(pts, fill=val, width=wpx, joint="curve")
            r = wpx / 2
            for p in (pts[0], pts[-1]):
                dr.ellipse([p[0] - r, p[1] - r, p[0] + r, p[1] + r], fill=val)
    segs = fetch("transportation/segment", *bbox_ll(x0, z0, x1, z1, 20))
    for s in segs:
        if s["subtype"] != "road" or s["class"] in ("motorway", "trunk"):
            continue
        flags = s.get("road_flags") or []
        if any("is_bridge" in (r.get("values") or []) or "is_tunnel" in (r.get("values") or []) for r in flags) and s["class"] not in trk.PATH_CLASSES:
            continue
        g = to_world_geom(wkb.loads(s["geometry"]))
        xs, zs = np.array(g.coords).T
        # mask value: 200 trails and fire roads, 228 minor roads (paved or not: the shader decides by the imagery
        # tone), 255 through roads and streets, which are paved here whatever the imagery shows under trees
        cls = s["class"]
        draw(xs, zs, PATH_W.get(cls, 3), 200 if cls in trk.PATH_CLASSES else 255 if cls in PAVED_CLASSES else 228)
    if cd is not None:
        # course on top, joined into runs of equal surface so line joints are smooth
        S = cd["surf"]; i = 0
        while i < len(S):
            j = i
            while j + 1 < len(S) and S[j + 1] == S[i]:
                j += 1
            sl = slice(max(0, i - 1), j + 2)
            draw(cd["x"][sl][::2], cd["z"][sl][::2], trk.WIDTH.get(S[i], 1.3), 255 if S[i] == "p" else 200)
            i = j + 1
    a = np.asarray(im, np.float32) / 255.0
    a = a.reshape(n, ss, n, ss).mean((1, 3))
    return gaussian_filter(a, 0.6)


# ---------------------------------------------------------------- block builders
def dem_sampler(x0, z0, x1, z1, res=2.0, pad=400):
    nx = int((x1 - x0 + 2 * pad) / res); nz = int((z1 - z0 + 2 * pad) / res)
    g = dem_grid(x0 - pad, z0 - pad, x1 + pad, z1 + pad, nx, nz)
    g = np.nan_to_num(g, nan=0.0)
    def f(xs, zs):
        return bilinear(g, (np.asarray(xs) - (x0 - pad)) / res - 0.5, (np.asarray(zs) - (z0 - pad)) / res - 0.5)
    return f


NEAR_PAD = 32   # vertices (64 m) of context around a near block for the lidar feather and shore depth


def near_heights(x0, z0, x1, z1, res):
    """Bare-earth heights with water applied, computed on a padded grid and cropped, so the lidar
    feather and the shore depth ramp only depend on world position: neighbouring blocks get
    identical vertices on their shared edge."""
    P = NEAR_PAD; n = NEAR_HRES + 2 * P
    g = (x0 - res / 2 - P * res, z0 - res / 2 - P * res, x1 + res / 2 + P * res, z1 + res / 2 + P * res, n, n)
    h, lok = dem_grid(*g, return_mask=True)
    m, level, inland = water_mask(*g, h, lok)
    h = apply_water(h, m, level)
    return h[P:P + NEAR_HRES, P:P + NEAR_HRES]


def sea_colour(col, h, x0, z0, x1, z1):
    """Under water deeper than 1 m (sea bed of the water mask) replace NAIP by the smooth S2 colour:
    NAIP water carries flight-line brightness steps and sun glint that differ between blocks.
    Feathered over 1-3 m of depth so beaches and rocks keep their detail."""
    n = col.shape[0]
    hc = ndzoom(h, n / h.shape[0], order=1)[:n, :n]
    w = np.clip((-hc - 1.0) / 2.0, 0, 1)
    if w.max() <= 0:
        return col
    ns = max(8, int(round((x1 - x0) / 10)))
    a = s2_albedo(x0, z0, x1, z1, ns, ns)
    if np.isnan(a[..., 0]).all():
        return col
    a = np.where(np.isnan(a), np.nanmedian(a.reshape(-1, 3), 0), a)
    up = np.stack([ndzoom(gaussian_filter(a[..., k], 0.7), n / ns, order=1)[:n, :n] for k in range(3)], -1)
    # S2 low frequencies + half of the NAIP wave texture (its low frequencies carry the steps)
    f = col.astype(np.float32)
    s2c = np.clip(up ** (1 / 2.2) * 255 + 0.5 * (f - gaussian_filter(f, sigma=(8, 8, 0))), 0, 255)
    return (f * (1 - w[..., None]) + s2c * w[..., None]).astype(np.uint8)


def build_near(ix, iz, course, force=False):
    name = block_name("near", ix, iz)
    hp, cp, mp = TDIR / f"{name}.h.png", TDIR / f"{name}.c.jpg", TDIR / f"{name}.m.png"
    if hp.exists() and cp.exists() and mp.exists() and not force:
        return name
    x0, z0, x1, z1 = block_bounds(NEAR_BLOCK, ix, iz)
    res = NEAR_BLOCK / (NEAR_HRES - 1)
    log(f"near block {name}: heights")
    h = near_heights(x0, z0, x1, z1, res)
    cd = course_dense(course, x0, z0, x1, z1)
    h = burn_track(h, x0, z0, res, cd)
    Image.fromarray(enc_height(h)).save(hp, optimize=True)
    log(f"near block {name}: colour")
    naip = naip_grid(x0, z0, x1, z1, NEAR_CRES, NEAR_CRES)
    col = colour_match(naip, x0, z0, x1, z1)
    cov = path_coverage(x0, z0, x1, z1, NEAR_CRES, cd)
    demf = dem_sampler(x0, z0, x1, z1)
    ghost = elevated_ghost_mask(x0, z0, x1, z1, NEAR_CRES, demf)
    if ghost.any():
        # only inpaint ghosts over land (water is procedural anyway)
        hc = bilinear(h, (np.arange(NEAR_CRES)[None, :] + 0.5) / 2 * np.ones((NEAR_CRES, 1)),
                      (np.arange(NEAR_CRES)[:, None] + 0.5) / 2 * np.ones((1, NEAR_CRES)))
        land = hc > SEA_LEVEL - 0.5
        g2 = ghost & land
        # grow over the deck shadow next to the ghost; fill with ground texture, not a blur
        col = texture_fill(col, binary_dilation(g2, iterations=6), land & (binary_dilation(cov > 0.05, iterations=4) == 0))
    col = __import__("forest").floor_colour(col, x0, z0, x1, z1)  # [hook:B] under-canopy duff colour (pipeline/forest.py)
    col = sea_colour(col, h, x0, z0, x1, z1)
    Image.fromarray(col).save(cp, quality=84, optimize=True)
    Image.fromarray(np.round(np.clip(cov, 0, 1) * 255).astype(np.uint8)).save(mp, optimize=True)
    log(f"near block {name}: done ({hp.stat().st_size/1e6:.2f} MB h, {cp.stat().st_size/1e6:.2f} MB c, {mp.stat().st_size/1e6:.2f} MB m)")
    return name


def build_mid(ix, iz, force=False):
    name = block_name("mid", ix, iz)
    hp, cp = TDIR / f"{name}.h.png", TDIR / f"{name}.c.jpg"
    if hp.exists() and cp.exists() and not force:
        return name
    x0, z0, x1, z1 = block_bounds(MID_BLOCK, ix, iz)
    res = MID_BLOCK / (MID_HRES - 1)
    log(f"mid block {name}")
    g = (x0 - res / 2, z0 - res / 2, x1 + res / 2, z1 + res / 2, MID_HRES, MID_HRES)
    # 10 m DEM is plenty at 32 m spacing (lidar only matters in near blocks; the runtime blends the seam)
    h, lok = dem_grid(*g, use_lidar=False, return_mask=True)
    h = np.where(h < -30, np.nan, h)  # DEM no-data sentinels
    if np.isnan(h).any():
        t = terrarium_grid(*g, zoom=12)
        h = np.where(np.isnan(h), t, h)
        h = np.where(h < -20, np.nan, h)
    m, level, inland = water_mask(*g, h, lok)
    h = apply_water(h, m, level)
    # remaining voids (deep channels clipped above, no-data) -> sea level, never the -50 m encoding floor
    h = np.where(np.isnan(h), SEA_LEVEL, h)
    Image.fromarray(enc_height(h)).save(hp, optimize=True)
    col = s2_colour(x0, z0, x1, z1, MID_CRES)
    Image.fromarray(col).save(cp, quality=85)
    return name


def s2_colour(x0, z0, x1, z1, n, feather_px=24):
    """Mid / far colour: the same S2 display albedo as the near blocks (no per-level brightness).
    Outside the S2 scene, WorldCover classes are painted with the median S2 colour of that class in
    the block (static palette only for classes S2 never covers), feathered into S2 at the scene edge."""
    a = s2_albedo(x0, z0, x1, z1, n, n)
    valid = ~np.isnan(a[..., 0])
    srgb = np.clip(np.nan_to_num(a) ** (1 / 2.2) * 255, 0, 255)
    if valid.all():
        return srgb.astype(np.uint8)
    wc = worldcover_grid(x0, z0, x1, z1, n, n)
    fb = worldcover_colour(x0, z0, x1, z1, n).astype(np.float32)
    for k in np.unique(wc):
        m = wc == k
        mv = m & valid
        if mv.sum() > 200:
            fb[m] = np.median(srgb[mv], axis=0)
    # sub-class texture is gone outside S2: keep the block from looking flat by a little WC-class edge shading
    fb = gaussian_filter(fb, sigma=(1.0, 1.0, 0))
    w = np.clip(distance_transform_edt(valid) / feather_px, 0, 1)[..., None]
    return (srgb * w + fb * (1 - w)).astype(np.uint8)


WC_PAL = {10: (52, 74, 40), 20: (92, 104, 58), 30: (104, 128, 62), 40: (120, 130, 70), 50: (130, 126, 118), 60: (150, 138, 112),
          70: (230, 230, 230), 80: (30, 50, 70), 90: (80, 100, 70), 95: (60, 80, 50), 100: (110, 120, 90), 0: (30, 50, 70)}


def worldcover_colour(x0, z0, x1, z1, n):
    wc = worldcover_grid(x0, z0, x1, z1, n, n)
    lut = np.zeros((256, 3), np.uint8)
    for k, v in WC_PAL.items():
        lut[k] = v
    return lut[wc]


def build_far(force=False):
    hp, cp = TDIR / "far.h.png", TDIR / "far.c.jpg"
    if hp.exists() and cp.exists() and not force:
        return "far"
    x0, z0 = FAR_X0, FAR_Z0; x1, z1 = x0 + FAR_SIZE, z0 + FAR_SIZE
    res = FAR_SIZE / (FAR_HRES - 1)
    log("far block")
    g = (x0 - res / 2, z0 - res / 2, x1 + res / 2, z1 + res / 2, FAR_HRES, FAR_HRES)
    h = terrarium_grid(*g, zoom=10)
    land = h > 0.5
    wc = worldcover_grid(*g)
    water = (wc == 80) | ((wc == 0) & (h < 2)) | (h <= 0.5)
    h = np.where(water, np.minimum(h, -8.0), h)
    Image.fromarray(enc_height(h)).save(hp, optimize=True)
    col = s2_colour(x0, z0, x1, z1, FAR_CRES)
    Image.fromarray(col).save(cp, quality=85)
    return "far"
