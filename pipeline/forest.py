"""Vegetation for near blocks: trees, shrubs, understory, canopy cover, under-canopy floor colour.

Trees are placed from the Meta/WRI 1 m canopy-height model (CHM). That model is smooth (it is
inferred from imagery), so its local maxima are far sparser than real stems (about one per 400 m2
of closed forest). Placement therefore keeps every CHM maximum as an anchor and fills the rest of
the canopy with a variable-density Poisson-like pattern whose spacing follows canopy height
(crown diameter of Marin trees grows roughly as 2.8 m + 0.2 h). Heights come from the CHM at each
stem; species from height, topography (DEM slope, aspect, topographic position, distance to
streams), imagery colour (NAIP darkness / yellowness: conifers are darker and bluer than
broadleaf crowns) and land cover (WorldCover built-up -> planted trees).

Species codes (one character):
  r coast redwood            d Douglas-fir             b bay / tanoak (mixed evergreen, multi-stem)
  m Pacific madrone          o coast live oak (also savanna oaks)                a red alder (riparian)
  w arroyo willow            e eucalyptus (blue gum)   c Monterey cypress       p Monterey pine
Shrubs and understory:
  s coastal scrub (coyote brush, sage)     x chaparral (manzanita, chamise)     n ceanothus (in bloom)
  f sword fern                             u huckleberry / hazel / sapling understory

Packed encoding (f.json version 3; version 2 / 1 files are still read by the runtime):
  tz, sz: base64 of zlib-deflated planar arrays, plants sorted by 32 m cell (cell = cz * 64 + cx
      from the block origin, 64 x 64 cells), then by x:
        Uint16 count[4096] per cell | Uint8 ox[n] | Uint8 oz[n] (offset in the cell, 1/8 m)
        trees  (tn): Uint16 hr[n] | Uint16 code[n]
        shrubs (sn): Uint16 hw[n] | Uint8 code[n]
      hr: bits 0-8 height in 0.25 m (<= 127.75 m), bits 9-15 crown radius in 0.1 m (<= 12.7 m)
      hw: bits 0-7 height in 2 cm, bits 8-15 horizontal scale w in 2 cm (model radius ~1.2 w)
      tree code: species index into SPECIES | flags << 8; shrub code: index into SHRUBS
      flags: 1 forest edge / open-grown, 2 ridge silhouette, 4 sub-canopy (understory tree), 8 trail record
      Ground height is not stored: the runtime takes it from the terrain (Terrain.heightAt).
  trail: [[tree index, dx dm, dz dm, course direction mrad, corridor ground dy dm], ...]: offset from
      the trunk to the nearest course point, the course direction there (atan2(dz, dx)) and the
      highest ground within 4.3 m of the course under the crown, relative to the tree's ground.
  cc: Uint8 CCN x CCN canopy cover (fraction of sky hidden by crowns, 0..255), cell centres at
      (i + 0.5) * NEAR_BLOCK / CCN from the block origin.
"""
import base64, math, zlib
import numpy as np
from scipy.ndimage import gaussian_filter, maximum_filter, distance_transform_edt, zoom as ndzoom
from scipy.spatial import cKDTree
from shapely import wkb
from common import *

SPECIES = "rdbmoawecp"
SHRUBS = "sxnfu"
CCN = 128
SHRUB_R = 60.0         # shrubs / chaparral clumps within this distance of the course
UNDER_R = 32.0         # ferns and understory shrubs within this distance
FAR_KEEP = 170.0       # beyond this distance from the course, interior canopy is thinned (see build)
SUBCANOPY_R = 140.0    # sub-canopy trees (only visible from under the canopy) within this distance
WINDBREAK_LON = -122.545  # east of this (Marin Headlands): planted coastal windbreak species
# Model geometry (src/shared/trees.js, normalised to height 1, crown radius 1): horizontal extent
# of trunks and of foliage in units of r, and the lowest foliage as a fraction of h. Measured from
# the geometry with extents() in src/shared/trees.js (max / min over the three LODs), plus a margin.
TRUNK_EXT = dict(r=0.27, d=0.12, b=0.22, m=0.15, o=0.25, a=0.07, w=0.14, e=0.12, c=0.25, p=0.06)
CROWN_EXT = dict(r=1.12, d=0.98, b=1.05, m=1.01, o=1.10, a=0.86, w=1.05, e=0.65, c=0.85, p=0.74)
CROWN_BASE = dict(r=0.12, d=0.16, b=0.32, m=0.41, o=0.34, a=0.18, w=0.29, e=0.35, c=0.33, p=0.42)
SHRUB_EXT = 1.35       # shrub models: horizontal extent in units of w
CORR_CROWN, CORR_TRUNK, CORR_H = 3.5, 2.5, 6.0  # trail corridor contract (README, brief contract 3)


CELL = 32.0   # packing cell (m); NEAR_BLOCK / CELL cells per side


def _cells(lx, lz):
    n = int(NEAR_BLOCK / CELL)
    return np.clip((lz // CELL).astype(int), 0, n - 1) * n + np.clip((lx // CELL).astype(int), 0, n - 1)


def _cell_order(lx, lz):
    return np.lexsort((lx, _cells(lx, lz)))


def _pack(lx, lz, cols):
    """planar, cell-sorted, deflated, base64 (see the format notes at the top)"""
    n = int(NEAR_BLOCK / CELL)
    c = _cells(lx, lz)
    cnt = np.bincount(c, minlength=n * n).astype("<u2")
    ox = np.clip(np.floor((lx - (c % n) * CELL) * 8), 0, 255).astype(np.uint8)
    oz = np.clip(np.floor((lz - (c // n) * CELL) * 8), 0, 255).astype(np.uint8)
    parts = [cnt.tobytes(), ox.tobytes(), oz.tobytes()] + [np.ascontiguousarray(a, a.dtype.newbyteorder("<")).tobytes() for a in cols]
    return base64.b64encode(zlib.compress(b"".join(parts), 9)).decode()


def spacing(h):
    return np.clip(2.8 + 0.2 * h, 3.5, 11.0)


def _sig(x):
    return 1 / (1 + np.exp(-x))


class Block:
    """Shared rasters for one near block."""

    def __init__(self, x0, z0, x1, z1, H, course_cd, name=None):
        from sources import chm_grid, naip_grid, worldcover_grid
        self.x0, self.z0, self.x1, self.z1 = x0, z0, x1, z1
        n = self.n = int(NEAR_BLOCK)
        self.H = H; self.hres = NEAR_BLOCK / (H.shape[0] - 1)
        chm = np.nan_to_num(chm_grid(x0, z0, x1, z1, n, n)).astype(np.float32)
        self.chm = chm
        self.chs = gaussian_filter(chm, 1.0)
        self.chmax = maximum_filter(self.chs, size=3)
        cov = (chm > 4.0).astype(np.float32)
        self.cover15 = gaussian_filter(cov, 7.0)          # closed-canopy fraction around a point
        self.cover5 = gaussian_filter(cov, 4.0)           # sky hidden overhead
        naip = naip_grid(x0, z0, x1, z1, NEAR_CRES, NEAR_CRES).astype(np.float32) / 255
        if NEAR_CRES != n:
            naip = ndzoom(naip, (n / NEAR_CRES, n / NEAR_CRES, 1), order=1)
        self.naip = naip
        sm = np.stack([gaussian_filter(naip[..., k], 2.5) for k in range(3)], -1)
        lum = sm @ np.array([0.2126, 0.7152, 0.0722], np.float32)
        yel = (sm[..., 0] + sm[..., 1]) / 2 - sm[..., 2]
        f = chm > 8
        lm, ym = (np.median(lum[f]), np.median(yel[f])) if f.sum() > 2000 else (0.36, 0.05)
        # conifer likelihood from imagery: darker and bluer than the block's median forest crown
        self.conif_img = _sig(-(lum - lm) / 0.03 - (yel - ym) / 0.02).astype(np.float32)
        raw = naip @ np.array([0.2126, 0.7152, 0.0722], np.float32)
        tex = np.abs(raw - gaussian_filter(raw, 2.0))
        self.scrub_img = gaussian_filter(((raw < 0.32) & (tex > 0.02)).astype(np.float32), 2.0)
        # topography on the 2 m height grid
        Hs = gaussian_filter(H, 3.0)
        gz, gx = np.gradient(Hs, self.hres)
        g = np.hypot(gx, gz) + 1e-6
        self.slope = g
        self.north = gz / g            # +1: slope faces north (descends towards -z)
        self.east = -gx / g
        self.tpi = H - gaussian_filter(H, 25.0)            # ~50 m scale
        self.tpi2 = H - gaussian_filter(H, 100.0)          # ~200 m scale
        # land cover at 10 m
        wn = int(NEAR_BLOCK / 8)
        wc = worldcover_grid(x0, z0, x1, z1, wn, wn)
        self.wc = wc
        self.built = gaussian_filter((wc == 50).astype(np.float32), 6.0)
        self.wcshrub = (wc == 10) | (wc == 20)
        # streams (Overture base/water lines) -> distance in m at 4 m
        from overture import fetch
        from terrain import to_world_geom, bbox_ll, rasterize_world
        sn = int(NEAR_BLOCK / 4)
        lines = []
        for w in fetch("base/water", *bbox_ll(x0, z0, x1, z1, 200)):
            gg = wkb.loads(w["geometry"])
            if gg.geom_type in ("LineString", "MultiLineString"):
                lines.append((to_world_geom(gg).buffer(2.0), 1))
            elif gg.geom_type in ("Polygon", "MultiPolygon"):
                lines.append((to_world_geom(gg).buffer(1.0), 1))
        sm_ = rasterize_world(lines, x0, z0, x1, z1, sn, sn) if lines else np.zeros((sn, sn), np.uint8)
        self.stream_d = (distance_transform_edt(sm_ == 0) * 4.0).astype(np.float32) if sm_.any() else np.full((sn, sn), 1e4, np.float32)
        self.cd = course_cd
        # paths / roads / paving: no shrubs on them (path coverage mask written by terrain.build_near)
        from PIL import Image
        from terrain import TDIR
        mp = TDIR / f"{name}.m.png" if name else None
        pm = np.asarray(Image.open(mp)).astype(np.float32) / 255 if mp and mp.exists() else np.zeros((NEAR_CRES, NEAR_CRES), np.float32)
        self.paved = maximum_filter(pm, size=5) > 0.15
        self.ctree = cKDTree(np.stack([course_cd["x"], course_cd["z"]], 1)) if course_cd is not None else None
        lat, lon = world_to_ll((x0 + x1) / 2, (z0 + z1) / 2)
        self.lon = float(lon)

    # samplers (world coords -> values)
    def at1(self, a, x, z):
        i = np.clip((np.asarray(x) - self.x0).astype(int), 0, self.n - 1); j = np.clip((np.asarray(z) - self.z0).astype(int), 0, self.n - 1)
        return a[j, i]

    def atk(self, a, x, z):
        k = a.shape[0] / NEAR_BLOCK
        i = np.clip(((np.asarray(x) - self.x0) * k).astype(int), 0, a.shape[1] - 1); j = np.clip(((np.asarray(z) - self.z0) * k).astype(int), 0, a.shape[0] - 1)
        return a[j, i]

    def height(self, x, z):
        from sources import bilinear
        return bilinear(self.H, (np.asarray(x) - self.x0) / self.hres, (np.asarray(z) - self.z0) / self.hres)

    def course_near(self, x, z):
        """distance to the course centreline, nearest point index"""
        if self.ctree is None:
            return np.full(len(x), 1e9), np.zeros(len(x), int)
        return self.ctree.query(np.stack([x, z], 1))


# ---------------------------------------------------------------- placement
def place_trees(B, rng, fill=True):
    """fill=False (Headlands windbreak region): CHM maxima only, as in segment 1"""
    n = B.n
    chs = B.chs
    # anchors: canopy-height maxima (window 7 m)
    pk = (chs == maximum_filter(chs, size=7)) & (chs > 3.0)
    zj, xi = np.nonzero(pk)
    ax = B.x0 + xi + 0.5 + rng.uniform(-0.4, 0.4, len(xi)); az = B.z0 + zj + 0.5 + rng.uniform(-0.4, 0.4, len(xi))
    ah = chs[zj, xi]
    X, Z, Hh, A = [ax], [az], [ah], [np.ones(len(ax), bool)]
    acc = np.stack([ax, az], 1)
    # fill: jittered grids from the widest spacing class to the narrowest
    for S in ((11.0, 8.6, 6.8, 5.4, 4.3, 3.5) if fill else ()):
        g = np.arange(S / 2, n, S)
        gx, gz = np.meshgrid(g, g)
        px = (gx + rng.uniform(-0.35, 0.35, gx.shape) * S).ravel(); pz = (gz + rng.uniform(-0.35, 0.35, gz.shape) * S).ravel()
        ok = (px >= 0) & (px < n) & (pz >= 0) & (pz < n)
        px, pz = px[ok], pz[ok]
        hh = chs[pz.astype(int), px.astype(int)]
        sp = spacing(hh)
        sel = (hh > 3.0) & (sp >= S * 0.82)
        px, pz, sp = px[sel] + B.x0, pz[sel] + B.z0, sp[sel]
        if not len(px):
            continue
        t = cKDTree(acc)
        dd, _ = t.query(np.stack([px, pz], 1))
        keep = dd > 0.72 * sp
        px, pz = px[keep], pz[keep]
        # thin points that are too close to each other within the new set
        if len(px) > 1:
            t2 = cKDTree(np.stack([px, pz], 1))
            pairs = t2.query_pairs(0.6 * S, output_type="ndarray")
            drop = np.zeros(len(px), bool); drop[pairs[:, 1]] = True
            px, pz = px[~drop], pz[~drop]
        hh = B.at1(B.chmax, px, pz) * rng.uniform(0.88, 1.02, len(px))
        X.append(px); Z.append(pz); Hh.append(hh); A.append(np.zeros(len(px), bool))
        acc = np.concatenate([acc, np.stack([px, pz], 1)])
    x = np.concatenate(X); z = np.concatenate(Z); h = np.concatenate(Hh) * (1.05 if fill else 1.08); anchor = np.concatenate(A)
    # crown radius: from spacing in closed canopy, from the CHM blob for isolated trees
    cov = B.at1(B.cover15, x, z)
    r = 0.62 * spacing(h) * rng.uniform(0.9, 1.15, len(x))
    iso = anchor & (cov < 0.45) if fill else anchor
    for k in np.nonzero(iso)[0]:
        i, j = int(x[k] - B.x0), int(z[k] - B.z0)
        win = B.chs[max(0, j - 9):j + 10, max(0, i - 9):i + 10]
        r[k] = math.sqrt((win > h[k] * 0.45).sum() / math.pi) * (0.9 if fill else 0.85)
    r = np.clip(r, 1.2, 9.0)
    return x, z, h, r, cov


def classify(B, x, z, h, cov, rng, windbreak):
    """species index into SPECIES for each tree"""
    N = len(x)
    y = B.height(x, z)
    conif = B.at1(B.conif_img, x, z)
    tpi, tpi2 = B.atk(B.tpi, x, z), B.atk(B.tpi2, x, z)
    north, east, slope = B.atk(B.north, x, z), B.atk(B.east, x, z), B.atk(B.slope, x, z)
    sd = B.atk(B.stream_d, x, z)
    built = B.atk(B.built, x, z)
    valley = _sig(-(0.6 * tpi + 0.4 * tpi2) / 6.0)           # 1 in canyons and hollows
    wet = np.exp(-sd / 40.0)                                   # near a stream
    asp = np.clip(slope * 2, 0, 1) * (0.8 * north + 0.4 * east)  # moist north/east aspects > 0
    # clumpy, low-frequency noise per species (stands rather than salt-and-pepper)
    def noise(seed, scale=60.0):
        g = np.random.default_rng(seed).normal(0, 1, (int(NEAR_BLOCK / scale) + 3,) * 2)
        g = gaussian_filter(g, 1.0) * 2.2
        from sources import bilinear
        return bilinear(g, (x - B.x0) / scale + 1, (z - B.z0) / scale + 1)
    lh = lambda a, b: _sig((h - a) / b)
    S = {}
    tallc = np.clip(0.55 * conif + 0.45 * lh(20, 4), 0, 1)     # conifer likelihood (imagery + height)
    S["r"] = (0.4 + 0.6 * tallc) * lh(15, 3) * (0.2 + 2.6 * valley + 2.0 * wet) * (0.6 + 0.6 * np.clip(asp, -0.5, 1)) * (0.6 + lh(30, 4)) * _sig((560 - y) / 40) * (cov > 0.5)
    S["d"] = tallc * lh(11, 3) * (0.45 + 1.0 * (1 - valley)) * (0.7 + 0.3 * (cov < 0.7))
    broad = (1 - tallc)
    S["b"] = broad * lh(6, 2) * _sig((22 - h) / 3) * (0.35 + cov) * (0.6 + 0.5 * valley + 0.3 * np.clip(asp, 0, 1))
    S["m"] = broad * lh(8, 2) * _sig((26 - h) / 3) * 0.45 * (0.5 + np.clip(-asp, 0, 1) + 0.5 * (1 - valley))
    S["o"] = broad * _sig((17 - h) / 3) * (0.25 + 1.4 * (1 - cov)) * (0.6 + 0.6 * np.clip(-asp, 0, 1))
    S["a"] = broad * lh(7, 2) * _sig((28 - h) / 3) * (wet * 1.8 + 0.5 * valley * (slope < 0.25)) * _sig((300 - y) / 50)
    S["w"] = broad * _sig((11 - h) / 2) * (wet * 1.2 + 0.6 * (y < 30)) * (valley > 0.5)
    S["e"] = lh(18, 3) * (0.15 * tallc + 0.6 * np.clip(built * 4, 0, 1)) * _sig((160 - y) / 30)
    S["c"] = 0.4 * np.clip(built * 4, 0, 1) * _sig((140 - y) / 30) * lh(6, 2)
    S["p"] = 0.3 * np.clip(built * 4, 0, 1) * _sig((200 - y) / 30) * lh(8, 2)
    names = list(SPECIES)
    sc = np.stack([S[k] * np.exp(0.45 * noise(100 + i)) * rng.lognormal(0, 0.35, N) for i, k in enumerate(names)], 1)
    sp = np.argmax(sc, 1)
    # Headlands windbreak region: the segment-1 classifier (eucalyptus / cypress / willow / oak)
    if windbreak:
        u = rng.random(N)
        old = np.where(h > 22, "e", np.where(h > 12, np.where(u < 0.6, "c", "e"), np.where((y < 25) & (h < 9), "w", np.where(h > 7, np.where(u < 0.5, "c", "o"), "o"))))
        sp = np.array([names.index(c) for c in old])
    return sp, y, valley, tpi2


def corridor(B, x, z, h, r, spc, rng):
    """Enforce the trail corridor: trunks >= 2.5 m from the centreline (pushed away, dropped if that
    fails), crowns of small trees narrowed, and larger crowns given a trail record so the renderer
    keeps their foliage >= 6 m above the corridor ground. Switchbacks (several course legs under one
    crown) cannot be described by one record: such crowns are narrowed or the tree dropped.
    Returns x, z, r, keep mask, trail records (index -> tuple)."""
    keep = np.ones(len(x), bool)
    rec = {}
    if B.ctree is None:
        return x, z, r, keep, rec
    cd = B.cd
    P = np.stack([cd["x"], cd["z"]], 1)
    ext_t = np.array([TRUNK_EXT[SPECIES[s]] for s in spc]); ext_c = np.array([CROWN_EXT[SPECIES[s]] for s in spc])
    cb = np.array([CROWN_BASE[SPECIES[s]] for s in spc])
    d, _ = B.course_near(x, z)
    cand = np.nonzero(d < CORR_CROWN + ext_c * r + 1.0)[0]
    for k in cand:
        need = CORR_TRUNK + ext_t[k] * r[k] + 0.15
        for it in range(4):
            dk, jj = B.ctree.query([x[k], z[k]])
            if dk >= need:
                break
            vx, vz = x[k] - P[jj, 0], z[k] - P[jj, 1]
            L = math.hypot(vx, vz)
            if L < 1e-3:
                vx, vz, L = 1.0, 0.0, 1.0
            x[k] = P[jj, 0] + vx / L * (need + 0.05); z[k] = P[jj, 1] + vz / L * (need + 0.05)
        dk, jj = B.ctree.query([x[k], z[k]])
        if dk < need:
            keep[k] = False; continue
        reach = ext_c[k] * r[k]
        if dk - reach >= CORR_CROWN:
            continue
        idx = np.array(B.ctree.query_ball_point([x[k], z[k]], reach + CORR_CROWN + 1.6))
        if not len(idx):
            continue
        # highest corridor ground under the crown: course points and +-3.5 m to each side
        a, b = max(0, jj - 3), min(len(P) - 1, jj + 3)
        ux, uz = P[b, 0] - P[a, 0], P[b, 1] - P[a, 1]; L = math.hypot(ux, uz) or 1.0; ux, uz = ux / L, uz / L
        off = np.array([-4.3, -2.15, 0.0, 2.15, 4.3])
        gx = (P[idx, 0][:, None] + (-uz) * off[None, :]).ravel(); gz = (P[idx, 1][:, None] + ux * off[None, :]).ravel()
        gy = float(B.height(gx, gz).max())
        ybase = float(B.height(x[k], z[k]))
        if ybase + h[k] * cb[k] >= gy + CORR_H + 0.3:
            continue  # crown already above the corridor
        legs = (idx.max() - idx.min()) * 0.5 > 2 * (reach + CORR_CROWN + 1.6) + 6
        # course curving away from the record's straight line under the crown (> 0.7 m) also counts
        legs = legs or float(np.abs((P[idx, 0] - P[jj, 0]) * uz - (P[idx, 1] - P[jj, 1]) * ux).max()) > 0.7
        if h[k] < 8.0 or legs:
            rr = (dk - CORR_CROWN - 0.15) / ext_c[k]
            if rr < (0.9 if h[k] < 8.0 else 1.4):
                keep[k] = False
            else:
                r[k] = min(r[k], rr)
            continue
        # tall enough: foliage over the corridor is lifted in the vertex shader
        rec[k] = (P[jj, 0] - x[k], P[jj, 1] - z[k], math.atan2(uz, ux), gy)
    return x, z, r, keep, rec
    cd = B.cd
    ext_t = np.array([TRUNK_EXT[SPECIES[s]] for s in spc]); ext_c = np.array([CROWN_EXT[SPECIES[s]] for s in spc])
    cb = np.array([CROWN_BASE[SPECIES[s]] for s in spc])
    d, j = B.course_near(x, z)
    cand = np.nonzero(d < CORR_CROWN + ext_c * r + 1.0)[0]
    for k in cand:
        jj = j[k]
        a, b = max(0, jj - 3), min(len(cd["x"]) - 1, jj + 3)
        ux, uz = cd["x"][b] - cd["x"][a], cd["z"][b] - cd["z"][a]
        L = math.hypot(ux, uz) or 1.0; ux, uz = ux / L, uz / L
        px, pz = cd["x"][jj], cd["z"][jj]
        # signed lateral offset of the trunk
        lat = (x[k] - px) * (-uz) + (z[k] - pz) * ux
        side = 1.0 if lat >= 0 else -1.0
        need = CORR_TRUNK + ext_t[k] * r[k] + 0.1
        if abs(lat) < need:
            if need - abs(lat) > 4.0:
                keep[k] = False; continue
            along = (x[k] - px) * ux + (z[k] - pz) * uz
            x[k] = px + (-uz) * side * need + ux * along
            z[k] = pz + ux * side * need + uz * along
            lat = side * need
        reach = ext_c[k] * r[k]
        if abs(lat) - reach >= CORR_CROWN:
            continue
        if h[k] * cb[k] >= CORR_H + 0.3:
            continue  # crown already above the corridor
        if h[k] < 8.0:
            # small tree: narrow the crown to clear the corridor, or drop it if it would be a stick
            rr = (abs(lat) - CORR_CROWN - 0.1) / ext_c[k]
            if rr < 0.9:
                keep[k] = False
            else:
                r[k] = rr
            continue
        # tall enough: foliage over the corridor is lifted in the vertex shader
        off = np.arange(-4, 5) * 0.875
        gy = B.height(px + (-uz) * off, pz + ux * off).max()
        rec[k] = (px - x[k], pz - z[k], math.atan2(uz, ux), float(gy))
    return x, z, r, keep, rec


def shrubs(B, trees_xz, rng):
    """Clumped shrubs (coastal scrub / chaparral) and forest understory near the course."""
    cd = B.cd
    if cd is None:
        return np.zeros((0, 6))
    out = []
    nseg = len(cd["x"])
    def sample(R, per_m2):
        m = int(nseg * 0.5 * 2 * R * per_m2)  # cd step is 0.5 m
        k = rng.integers(0, nseg, m)
        ang = rng.uniform(0, 2 * np.pi, m); rad = np.sqrt(rng.uniform(0, 1, m)) * R
        px = cd["x"][k] + np.cos(ang) * rad; pz = cd["z"][k] + np.sin(ang) * rad
        inb = (px > B.x0) & (px < B.x1) & (pz > B.z0) & (pz < B.z1)
        return px[inb], pz[inb]
    # ---- open shrubland: coastal scrub and chaparral, clumped
    px, pz = sample(SHRUB_R, 1 / 10.0)
    dd, _ = B.course_near(px, pz)
    ch = B.at1(B.chm, px, pz)
    y = B.height(px, pz)
    shrubby = np.maximum(B.at1(B.scrub_img, px, pz), 0.75 * B.atk(B.wcshrub.astype(np.float32), px, pz) * (ch > 0.4))
    north = B.atk(B.north, px, pz); tpi = B.atk(B.tpi, px, pz); slope = B.atk(B.slope, px, pz)
    # chaparral: dry, upper slopes of Mt Tam / serpentine ridges (south and west aspects, ridges, > 220 m)
    chap = _sig((y - 220) / 40) * _sig((-north * np.clip(slope * 2, 0, 1) + 0.25 * np.clip(tpi / 5, -1, 1) + 0.15) / 0.15)
    clump = np.exp(0.8 * gaussian_filter(np.random.default_rng(7).normal(0, 1, (260, 260)), 1.5)[np.clip(((pz - B.z0) / 8).astype(int), 0, 255), np.clip(((px - B.x0) / 8).astype(int), 0, 255)] * 2)
    built = (B.atk(B.wc, px, pz) == 50) | (B.atk(B.built, px, pz) > 0.25) | B.atk(B.paved, px, pz)
    prob = np.clip(shrubby * (0.8 + 0.8 * chap) * clump * 0.8, 0, 1) * (ch < 4.0) * (y > 0.5) * ~built
    sel = rng.uniform(0, 1, len(px)) < prob
    for x, z, c, yy, ch_ in zip(px[sel], pz[sel], chap[sel], y[sel], ch[sel]):
        isx = rng.random() < c
        hgt = float(np.clip(ch_ if ch_ > 0.6 else rng.uniform(0.6, 1.8), 0.5, 3.0))
        if isx:
            hgt = float(np.clip(max(hgt, rng.uniform(1.0, 2.4)), 0.8, 3.0))
        code = (2 if rng.random() < 0.18 else 1) if isx else 0
        w = min(hgt * rng.uniform(0.85, 1.5) * (1.2 if isx else 1.0), 2.6 if isx else 1.9)  # model radius ~1.2 w: clumps <= ~6 m wide
        out.append((x, z, yy, hgt, w, code))
    # ---- forest understory (under closed canopy only): sword fern, huckleberry / hazel / saplings
    px, pz = sample(UNDER_R, 1 / 10.0)
    cov = B.at1(B.cover5, px, pz); ch = B.at1(B.chs, px, pz)
    y = B.height(px, pz)
    north = B.atk(B.north, px, pz); valley = _sig(-B.atk(B.tpi, px, pz) / 4)
    prob = np.clip((cov - 0.45) * 2.5, 0, 1) * (ch > 8) * ~B.atk(B.paved, px, pz)
    sel = rng.uniform(0, 1, len(px)) < prob * 0.85
    for x, z, yy, nn, vv in zip(px[sel], pz[sel], y[sel], north[sel], valley[sel]):
        fern = rng.random() < 0.35 + 0.35 * vv + 0.15 * np.clip(nn, 0, 1)
        if fern:
            hgt = rng.uniform(0.55, 1.1); w = hgt * rng.uniform(1.0, 1.4); code = 3
        else:
            hgt = rng.uniform(0.7, 2.2); w = hgt * rng.uniform(0.6, 1.0); code = 4
        out.append((x, z, yy, hgt, w, code))
    a = np.array(out, np.float64).reshape(-1, 6)
    if len(a):
        # corridor: no shrub geometry within 3.5 m of the centreline
        dd, _ = B.course_near(a[:, 0], a[:, 1])
        a = a[dd - a[:, 4] * SHRUB_EXT >= CORR_CROWN]
        # not inside tree trunks
        if len(trees_xz):
            t = cKDTree(trees_xz)
            dd, _ = t.query(a[:, :2])
            a = a[dd > 0.9]
    return a


def canopy_cover_grid(B):
    c = ndzoom(B.cover5, CCN / B.n, order=1)
    return np.clip(np.round(c * 1.1 * 255), 0, 255).astype(np.uint8)


# ---------------------------------------------------------------- entry points
def build(x0, z0, x1, z1, H, cd, rng, name=None, course=None):
    """-> dict of f.json v2 vegetation fields, plus counts for the log"""
    B = Block(x0, z0, x1, z1, H, cd, name)
    windbreak = B.lon > WINDBREAK_LON
    x, z, h, r, cov = place_trees(B, rng, fill=not windbreak)
    sp, y, valley, tpi2 = classify(B, x, z, h, cov, rng, windbreak)
    # sub-canopy trees under tall closed forest near the course (seen only from below)
    sub = np.zeros(len(x), bool)
    if B.ctree is not None:
        d, _ = B.course_near(x, z)
        m = (d < SUBCANOPY_R) & (h > 20) & (cov > 0.6) & (rng.random(len(x)) < 0.5)
        k = np.nonzero(m)[0]
        if len(k):
            a = rng.uniform(0, 2 * np.pi, len(k)); dist = rng.uniform(2.5, 5.0, len(k))
            sx = x[k] + np.cos(a) * dist; sz = z[k] + np.sin(a) * dist
            ok = (sx > x0) & (sx < x1) & (sz > z0) & (sz < z1)
            k, sx, sz = k[ok], sx[ok], sz[ok]
            sh = np.minimum(rng.uniform(5, 15, len(k)), 0.45 * h[k])
            ssp = np.where((sp[k] == SPECIES.index("r")) & (rng.random(len(k)) < 0.35), SPECIES.index("r"), SPECIES.index("b"))
            x = np.concatenate([x, sx]); z = np.concatenate([z, sz]); h = np.concatenate([h, sh])
            r = np.concatenate([r, rng.uniform(1.6, 3.2, len(k))]); sp = np.concatenate([sp, ssp])
            y = np.concatenate([y, B.height(sx, sz)]); cov = np.concatenate([cov, np.ones(len(k))])
            tpi2 = np.concatenate([tpi2, np.zeros(len(k))]); sub = np.concatenate([sub, np.ones(len(k), bool)])
    x, z, r, keep, rec = corridor(B, x, z, h, r, sp, rng)
    y = B.height(x, z)
    keep &= (y > 0.3) & (x >= x0) & (x < x1) & (z >= z0) & (z < z1)
    flags = (cov < 0.6).astype(int) * 1 + (tpi2 > 12).astype(int) * 2 + sub.astype(int) * 4
    # far from the course (only ever seen from >= FAR_KEEP m) interior canopy trees are thinned with
    # keep probability (FAR_KEEP / D)^2, crowns widened by 1/sqrt(keep) to keep the canopy closed;
    # forest-edge and ridge trees are always kept (edges and skylines stay exact)
    if course is not None:
        cx, cz = course["X"][::5], course["Z"][::5]
        m = (cx > x0 - 4000) & (cx < x1 + 4000) & (cz > z0 - 4000) & (cz < z1 + 4000)
        if m.any():
            D, _ = cKDTree(np.stack([cx[m], cz[m]], 1)).query(np.stack([x, z], 1))
        else:
            D = np.full(len(x), 1e4)
        q = np.clip((FAR_KEEP / np.maximum(D, 1.0)) ** 2, 0.12, 1.0)
        thin = ((flags & 3) == 0) & (rng.random(len(x)) >= q)
        keep &= ~thin
        r = np.where((flags & 3) == 0, np.minimum(r / np.sqrt(q), 12.0), r)
    idx = np.nonzero(keep)[0]
    idx = idx[_cell_order(x[idx] - x0, z[idx] - z0)]
    remap = {int(k): i for i, k in enumerate(idx)}
    trail = []
    for k, (dx, dz, ang, gy) in sorted(rec.items()):
        if k in remap:
            flags[k] |= 8
            trail.append([remap[k], round(dx * 10), round(dz * 10), round(ang * 1000), round((gy - y[k]) * 10)])
    trail.sort()
    hr = (np.clip(np.round(h * 4), 0, 511) + np.clip(np.round(r * 10), 0, 127) * 512).astype(np.uint16)
    code = (sp + flags * 256).astype(np.uint16)
    S = shrubs(B, np.stack([x[idx], z[idx]], 1), rng)
    so = _cell_order(S[:, 0] - x0, S[:, 1] - z0) if len(S) else np.zeros(0, int)
    S = S[so]
    hw = (np.clip(np.round(S[:, 3] * 50), 1, 255) + np.clip(np.round(S[:, 4] * 50), 1, 255) * 256).astype(np.uint16)
    cc = canopy_cover_grid(B)
    counts = {c: int((sp[idx] == i).sum()) for i, c in enumerate(SPECIES)}
    counts.update({c: int((S[:, 5] == i).sum()) for i, c in enumerate(SHRUBS)})
    out = dict(v=3, species=SPECIES, shrub_species=SHRUBS, cell=CELL, tn=len(idx), sn=len(S),
               tz=_pack(x[idx] - x0, z[idx] - z0, [hr[idx], code[idx]]),
               sz=_pack(S[:, 0] - x0, S[:, 1] - z0, [hw, S[:, 5].astype(np.uint8)]),
               trail=trail, ccn=CCN, cc=base64.b64encode(cc.tobytes()).decode())
    return out, counts


def floor_colour(col, x0, z0, x1, z1):
    """Under-canopy ground colour baked into the near colour (sRGB uint8, NEAR_CRES^2): the aerial
    photo shows tree tops; where the canopy is closed the ground is brown duff (redwood and
    Douglas-fir needles, bay and oak leaf litter) with patches of sword fern and moss. Strongest
    under closed canopy, fading out at edges. Called from terrain.build_near (hook B)."""
    from sources import chm_grid
    n = col.shape[0]
    chm = np.nan_to_num(chm_grid(x0, z0, x1, z1, n, n)).astype(np.float32)
    cov = gaussian_filter((chm > 5.0).astype(np.float32), 3.0)
    tall = np.clip((gaussian_filter(chm, 2.0) - 5.0) / 10.0, 0, 1)
    w = np.clip((cov - 0.45) / 0.4, 0, 1) * tall
    w = w * w * (3 - 2 * w)
    if w.max() <= 0:
        return col
    rng = np.random.default_rng(12345)
    nz = lambda s, sig: gaussian_filter(rng.normal(0, 1, (n, n)).astype(np.float32), sig) * s
    n1, n2, n3 = nz(1, 3.0), nz(1, 12.0), nz(1, 1.6)
    n1 /= n1.std() + 1e-6; n2 /= n2.std() + 1e-6; n3 /= n3.std() + 1e-6
    # linear albedos: needle duff (redwood: reddish brown), leaf litter (tan), fern / moss (green)
    duff = np.array([0.095, 0.058, 0.034], np.float32)
    litter = np.array([0.13, 0.095, 0.058], np.float32)
    fern = np.array([0.045, 0.075, 0.028], np.float32)
    redw = np.clip(tall * 1.2 - 0.2, 0, 1)[..., None]
    base = duff * redw + litter * (1 - redw)
    g = np.clip(0.5 + 0.35 * n2 + 0.2 * n1, 0, 1)
    fernw = np.clip((g - 0.7) * 3.0, 0, 0.7)[..., None]
    floor = base * (1 + 0.2 * n1[..., None] + 0.06 * n3[..., None])
    floor = floor * (1 - fernw) + fern * (1 + 0.25 * n3[..., None]) * fernw
    # the terrain shader multiplies the decoded colour by 0.8 (NAIP brightness) -> pre-divide
    floor = np.clip(floor / 0.8, 0, 1)
    lin = (col.astype(np.float32) / 255) ** 2.2
    out = lin * (1 - w[..., None]) + floor * w[..., None]
    return np.clip(out ** (1 / 2.2) * 255 + 0.5, 0, 255).astype(np.uint8)


if __name__ == "__main__":
    # features-only rebuild: python3 pipeline/forest.py near_m04_p02 [...] | --km A B [--floor]
    import argparse, sys, time
    import track as trk, features, terrain, build as bld
    ap = argparse.ArgumentParser()
    ap.add_argument("blocks", nargs="*")
    ap.add_argument("--km", nargs=2, type=float)
    ap.add_argument("--floor", action="store_true", help="also rebuild the near terrain colour (floor bake)")
    a = ap.parse_args()
    c = trk.load_course()
    todo = []
    if a.km:
        s = (c["D"] >= a.km[0] * 1000) & (c["D"] <= a.km[1] * 1000)
        todo = bld.blocks_near(c["X"][s], c["Z"][s], NEAR_BLOCK, bld.NEAR_RADIUS)
    for nm in a.blocks:
        todo.append(bld._parse(nm))
    for ix, iz in todo:
        t = time.time()
        if not (terrain.TDIR / f"{block_name('near', ix, iz)}.h.png").exists():
            continue
        if a.floor:
            terrain.build_near(ix, iz, c, force=True)
        features.build_features(ix, iz, c, force=True)
        log(f"{block_name('near', ix, iz)} {time.time() - t:.0f}s")
    bld.write_manifest()
