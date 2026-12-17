"""Course track: smoothing, map-matching to Overture paths/roads, DEM snapping and
elevation-override spans. Output: data/out/course.json (whole course, deterministic).

The whole course is always processed (it's cheap), so every segment build writes an
identical course.json regardless of the --km range."""
import json, math
import numpy as np
from scipy.ndimage import gaussian_filter1d, median_filter
from scipy.spatial import cKDTree
from shapely import wkb
from common import ROOT, RAW, OUT, ll_to_world, world_to_ll, write_json, log
from overture import fetch
from sources import dem_grid, bilinear
import overrides

DEBUG = ROOT / "verification" / "tmp" / "track_debug.npz"
DS = 2.0  # node spacing along the course (m)
SNAP_R = 12.0
PATH_CLASSES = {"path", "footway", "bridleway", "steps", "cycleway", "track", "pedestrian"}
ROAD_CLASSES = {"primary", "secondary", "tertiary", "residential", "service", "unclassified", "living_street", "unknown"}
# surface codes used by runtime + terrain painter
SURF = {"paved": "p", "fireroad": "f", "single": "s", "steps": "t", "boardwalk": "b"}
WIDTH = {"p": 5.0, "f": 3.6, "s": 1.3, "t": 1.5, "b": 1.8}


def load_streams():
    return json.load(open(RAW / "strava_streams.json"))


def seg_surface(s):
    cls = s["class"]
    surf = None
    if s.get("road_surface"):
        surf = s["road_surface"][0]["value"]
    if cls == "steps":
        return "t"
    if cls == "track":
        return "p" if surf in ("paved", "asphalt", "concrete") else "f"
    if cls in PATH_CLASSES:
        if surf in ("paved", "asphalt", "concrete", "paving_stones"):
            return "p"
        if surf in ("gravel", "fine_gravel", "compacted", "unpaved", "dirt"):
            return "f" if cls in ("cycleway",) else "s"
        return "p" if cls in ("cycleway", "pedestrian") else "s"
    if cls in ROAD_CLASSES:
        return "f" if surf in ("unpaved", "gravel", "dirt", "compacted", "fine_gravel") else "p"
    return "s"


def flags_at(rules, frac, flag):
    for r in rules or []:
        if flag in (r.get("values") or []):
            b = r.get("between")
            if b is None or (b[0] - 1e-6 <= frac <= b[1] + 1e-6):
                return True
    return False


def candidate_lines(bbox):
    w, s, e, n = bbox
    segs = fetch("transportation/segment", w, s, e, n)
    lines = []
    for sg in segs:
        if sg["subtype"] != "road":
            continue
        cls = sg["class"]
        if cls not in PATH_CLASSES and cls not in ROAD_CLASSES:
            continue  # never snap to motorways / trunk / rail
        g = wkb.loads(sg["geometry"])
        lon, lat = np.array(g.coords).T
        x, z = ll_to_world(lat, lon)
        lines.append(dict(x=x, z=z, cls=cls, surf=seg_surface(sg), name=(sg["names"] or {}).get("primary"), flags=sg.get("road_flags"), id=sg["id"]))
    return lines


def densify(lines, step=1.0, near=None):
    """Points every `step` m along each candidate line: position, unit tangent, line index and
    along-line distance u (m). Lines with no point within 400 m of the track are skipped."""
    P, T, S, U = [], [], [], []
    for k, L in enumerate(lines):
        if near is not None:
            dd, _ = near.query(np.stack([L["x"], L["z"]], 1), distance_upper_bound=400)
            if not np.isfinite(dd).any():
                continue
        x, z = L["x"], L["z"]
        seglen = np.hypot(np.diff(x), np.diff(z))
        total = seglen.sum()
        if total < 1:
            continue
        cum = np.concatenate([[0], np.cumsum(seglen)])
        L["cum"] = cum
        u = np.arange(0, total, step)
        px = np.interp(u, cum, x); pz = np.interp(u, cum, z)
        i = np.clip(np.searchsorted(cum, u, side="right") - 1, 0, len(seglen) - 1)
        tx = np.diff(x)[i] / np.maximum(seglen[i], 1e-6); tz = np.diff(z)[i] / np.maximum(seglen[i], 1e-6)
        P.append(np.stack([px, pz], 1)); T.append(np.stack([tx, tz], 1)); S.append(np.full(len(u), k)); U.append(u)
    return np.concatenate(P), np.concatenate(T), np.concatenate(S), np.concatenate(U)


# map-matching model (costs are in units of -log likelihood)
MM_R = 30.0          # candidate search radius (m)
MM_SIGMA_OPEN = 3.0  # GPS lateral error on open ground (m)
MM_SIGMA_CANOPY = 9.0  # ... under full tree canopy (GPS wanders 10-20 m there)
MM_UNMATCHED = 5.0   # emission cost of "off every mapped line" (= a line 15 m away in the open, 45 m under canopy)
MM_K = 8             # candidate lines per node


def canopy_along(x, z, chunk=500):
    """Fraction of ground under >5 m canopy within ~15 m of each node (Meta/WRI canopy height)."""
    from sources import chm_grid
    out = np.zeros(len(x), np.float32)
    for a in range(0, len(x), chunk):
        b = min(len(x), a + chunk)
        x0, x1 = math.floor(x[a:b].min() - 20), math.ceil(x[a:b].max() + 20)
        z0, z1 = math.floor(z[a:b].min() - 20), math.ceil(z[a:b].max() + 20)
        nx, nz = max(2, (x1 - x0) // 5), max(2, (z1 - z0) // 5)
        g = np.nan_to_num(chm_grid(x0, z0, x1, z1, nx, nz), nan=0.0)
        from scipy.ndimage import uniform_filter
        cov = uniform_filter((g > 5).astype(np.float32), 7)
        out[a:b] = bilinear(cov, (x[a:b] - x0) / ((x1 - x0) / nx) - 0.5, (z[a:b] - z0) / ((z1 - z0) / nz) - 0.5)
    return gaussian_filter1d(out, 5, mode="nearest")


def map_match(px, pz, lines, canopy=None, exclude=None):
    """Viterbi map matching of resampled track nodes onto candidate lines.
    States per node: the nearest point of up to MM_K distinct lines within MM_R, plus 'unmatched'.
    Emission: Gaussian in the GPS-to-line distance plus a heading term. Transition: along the same
    line the projected progress must match the 2 m node step in the direction of travel (no
    back-steps, no skipping ahead); switching lines costs a constant plus the gap between the two
    points (junctions are free-ish, jumping to a parallel line is not); entering or leaving
    'unmatched' costs a constant. Returns matched positions, line index, along-line u and the
    direction of travel along the line (+1 / -1) per node."""
    P, T, S, U = densify(lines, near=cKDTree(np.stack([px[::10], pz[::10]], 1)))
    tree = cKDTree(P)
    n = len(px)
    tx = np.gradient(gaussian_filter1d(px, 3)); tz = np.gradient(gaussian_filter1d(pz, 3))
    tn = np.hypot(tx, tz) + 1e-9; tx /= tn; tz /= tn
    K = MM_K + 1
    sig = MM_SIGMA_OPEN + (MM_SIGMA_CANOPY - MM_SIGMA_OPEN) * (np.zeros(n) if canopy is None else np.clip(canopy, 0, 1))
    cj = np.full((n, K), -1, np.int64); cs = np.full((n, K), -1, np.int64); ce = np.full((n, K), 1e9)
    cdir = np.ones((n, K))
    nbrs = tree.query_ball_point(np.stack([px, pz], 1), MM_R)
    for i in range(n):
        idx = np.asarray(nbrs[i], np.int64)
        cj[i, -1] = -1; ce[i, -1] = MM_UNMATCHED; cs[i, -1] = -1
        if not len(idx):
            continue
        d = np.hypot(P[idx, 0] - px[i], P[idx, 1] - pz[i])
        dot = T[idx, 0] * tx[i] + T[idx, 1] * tz[i]
        ang = np.degrees(np.arccos(np.clip(np.abs(dot), 0, 1)))
        # Gaussian core, linear tail beyond 2 sigma (robust to canopy wander)
        sg = sig[i]
        c = np.where(d < 2 * sg, 0.5 * (d / sg) ** 2, 2.0 + (d - 2 * sg) / sg) + (ang / 35.0) ** 2
        c[ang > 75] = 1e9
        if exclude and i in exclude:
            c[np.isin(S[idx], list(exclude[i]))] = 1e9
        order = np.lexsort((c, S[idx]))
        sv = S[idx][order]; first = np.ones(len(order), bool); first[1:] = sv[1:] != sv[:-1]
        best = order[first]
        best = best[np.argsort(c[best])][:MM_K]
        best = best[c[best] < 1e8]
        m = len(best)
        cj[i, :m] = idx[best]; cs[i, :m] = S[idx[best]]; ce[i, :m] = c[best]; cdir[i, :m] = np.sign(dot[best]) + (dot[best] == 0)
    # viterbi
    cost = ce[0].copy(); back = np.zeros((n, K), np.int64)
    for i in range(1, n):
        ps, pj = cs[i - 1], cj[i - 1]
        s, j = cs[i], cj[i]
        same = (ps[None, :] == s[:, None]) & (s[:, None] >= 0)
        un_a = ps[None, :] < 0; un_b = s[:, None] < 0
        gap = np.hypot(P[j, 0][:, None] - P[pj, 0][None, :], P[j, 1][:, None] - P[pj, 1][None, :])
        prog = (U[j][:, None] - U[pj][None, :]) * cdir[i][:, None]
        tr_same = np.maximum(0, np.abs(prog - DS) - 1.5) * 0.7
        tr_switch = 2.0 + 0.5 * np.maximum(0, gap - 2.0) + 0.05 * np.maximum(0, gap - 2.0) ** 2
        tr = np.where(same, tr_same, tr_switch)
        # entering / leaving 'unmatched': a constant plus the jump between the matched point and the GPS
        # (otherwise a single unmatched node would make any jump between lines cheap)
        jb = np.hypot(P[pj, 0] - px[i], P[pj, 1] - pz[i])[None, :]          # matched -> unmatched
        ja = np.hypot(P[j, 0] - px[i - 1], P[j, 1] - pz[i - 1])[:, None]    # unmatched -> matched
        tr = np.where(un_a & un_b, 0.0, np.where(un_b & ~un_a, 3.0 + 0.3 * np.maximum(0, jb - 4.0),
                      np.where(un_a & ~un_b, 3.0 + 0.3 * np.maximum(0, ja - 4.0), tr)))
        tot = cost[None, :] + tr
        bi = np.argmin(tot, 1)
        back[i] = bi
        cost = tot[np.arange(K), bi] + ce[i]
    k = int(np.argmin(cost)); path = np.zeros(n, np.int64); path[-1] = k
    for i in range(n - 1, 0, -1):
        k = int(back[i, k]); path[i - 1] = k
    jj = cj[np.arange(n), path]; seg = cs[np.arange(n), path]; dirn = cdir[np.arange(n), path]
    mx, mz = px.copy(), pz.copy(); u = np.zeros(n)
    ok = seg >= 0
    mx[ok], mz[ok] = P[jj[ok]].T; u[ok] = U[jj[ok]]
    return mx, mz, seg, u, dirn


def pass_consistency(px, pz, d, seg, lines, r=12.0, min_dd=100.0):
    """Repeated passes over the same ground (out-and-backs, loops) must use the same mapped line.
    Where two passes whose GPS tracks lie within r m are matched to two different parallel lines
    (duplicate digitisations of one road), keep the line closer to the GPS of both passes and exclude
    the other for those nodes. Returns {node: {excluded line ids}} for a second matching pass."""
    from shapely.geometry import LineString, Point
    tree = cKDTree(np.stack([px, pz], 1))
    pairs = tree.query_pairs(r, output_type="ndarray")
    pairs = pairs[np.abs(d[pairs[:, 0]] - d[pairs[:, 1]]) > min_dd]
    pairs = pairs[(seg[pairs[:, 0]] >= 0) & (seg[pairs[:, 1]] >= 0) & (seg[pairs[:, 0]] != seg[pairs[:, 1]])]
    if not len(pairs):
        return {}
    geo = {}
    def dist(k, i):
        if k not in geo:
            geo[k] = LineString(np.stack([lines[k]["x"], lines[k]["z"]], 1))
        return geo[k].distance(Point(px[i], pz[i]))
    groups = {}
    for i, j in pairs:
        a, b = sorted((int(seg[i]), int(seg[j])))
        groups.setdefault((a, b), set()).update((int(i), int(j)))
    excl = {}
    for (a, b), nodes in groups.items():
        nodes = sorted(nodes)
        if len(nodes) < 10:
            continue
        # parallel duplicates: both lines near every paired node
        da = np.array([dist(a, i) for i in nodes]); db = np.array([dist(b, i) for i in nodes])
        if np.median(np.abs(da - db)) > 15 or max(np.median(da), np.median(db)) > 20:
            continue
        lose = b if da.mean() <= db.mean() else a
        for i in nodes:
            for k in range(max(0, i - 15), min(len(px), i + 16)):   # and 30 m around, so no switch back
                excl.setdefault(k, set()).add(lose)
        log(f"repeated pass: lines {a}/{b} ({lines[a]['name']}/{lines[b]['name']}): keep {a if lose == b else b} for {len(nodes)} nodes")
    return excl


MISDRAWN_OPEN = 0.35    # canopy fraction below which GPS is trusted over a mapped line
MISDRAWN_OFFSET = 5.0   # m: sustained GPS-to-line offset that means the mapped line is drawn off the trail
MISDRAWN_LEN = 60.0     # m: ... sustained over at least this distance
SHORT_RATIO = 0.6       # matched line length / distance travelled over 100 m below which the map lacks switchbacks


def reject_misdrawn(px, pz, mx, mz, seg, canopy):
    """On open ground the watch is good to 2-4 m. Where the matched line stays > MISDRAWN_OFFSET m
    from the GPS for > MISDRAWN_LEN m there, the map line is misdrawn (or the runner left it): drop the
    match so the GPS shape is used (shifted to meet the matched line at both ends)."""
    off = np.hypot(px - mx, pz - mz)
    w = int(MISDRAWN_LEN / DS) | 1
    med = median_filter(np.where(seg >= 0, off, 0.0), size=w, mode="nearest")
    openg = median_filter(canopy, size=w, mode="nearest") < MISDRAWN_OPEN
    bad = (seg >= 0) & openg & (med > MISDRAWN_OFFSET)
    # grow to the full run of large offset so the transition starts where the line departs
    from scipy.ndimage import binary_dilation
    bad = binary_dilation(bad, iterations=w // 2) & (off > 3.0) & (seg >= 0)
    seg = seg.copy(); seg[bad] = -1
    if bad.any():
        log(f"misdrawn map lines: {int(bad.sum())} nodes unmatched")
    return seg


def _pava(y):
    """Isotonic (non-decreasing) least-squares fit, pool-adjacent-violators."""
    vals, wts, cnt = [], [], []
    for v in y:
        vals.append(float(v)); wts.append(1.0); cnt.append(1)
        while len(vals) > 1 and vals[-2] > vals[-1]:
            w = wts[-2] + wts[-1]; v2 = (vals[-2] * wts[-2] + vals[-1] * wts[-1]) / w
            c2 = cnt[-2] + cnt[-1]
            vals[-2:] = [v2]; wts[-2:] = [w]; cnt[-2:] = [c2]
    return np.repeat(vals, cnt)


def runs_of(a):
    """(start, end_inclusive, value) for runs of equal values."""
    out = []; i = 0; n = len(a)
    while i < n:
        j = i
        while j + 1 < n and a[j + 1] == a[i]:
            j += 1
        out.append((i, j, a[i])); i = j + 1
    return out


def regularise_match(px, pz, mx, mz, seg, u, dirn, lines, gap_sigma=2.0):
    """Turn the Viterbi state sequence into a clean line:
    * within each run on one line, the along-line position is made monotone in the direction of
      travel (isotonic fit) and lightly smoothed, then re-projected onto the line, so the line
      never folds back on itself (projection reversals on tight bends) and nodes are evenly spread;
    * unmatched runs keep the shape of the (more strongly smoothed) GPS but are shifted by an offset
      that blends linearly from the matched line at one end to the matched line at the other, so
      there is no lateral jump where matching drops out."""
    n = len(px); fx = mx.copy(); fz = mz.copy()
    for i0, i1, s in runs_of(seg):
        if s < 0:
            continue
        L = lines[s]
        # split the run where the direction of travel along the line reverses (out-and-back on one
        # line): the per-node direction from the heading, majority-filtered over 30 m
        dv = median_filter(dirn[i0:i1 + 1], size=min(15, 2 * ((i1 - i0) // 2) + 1), mode="nearest") if i1 > i0 else dirn[i0:i1 + 1]
        for a0, a1, sgn in runs_of(dv):
            a0 += i0; a1 += i0
            uu = u[a0:a1 + 1].copy()
            if a1 > a0:
                sg = 1.0 if uu[-1] >= uu[0] else -1.0
                uu = _pava(uu * sg)
                if a1 - a0 >= 4:
                    uu = gaussian_filter1d(uu, 1.0, mode="nearest")
                uu *= sg
            fx[a0:a1 + 1] = np.interp(uu, L["cum"], L["x"]); fz[a0:a1 + 1] = np.interp(uu, L["cum"], L["z"])
    sx = gaussian_filter1d(px, gap_sigma, mode="nearest"); sz = gaussian_filter1d(pz, gap_sigma, mode="nearest")
    for i0, i1, s in runs_of(seg):
        if s >= 0:
            continue
        a, b = i0 - 1, i1 + 1
        da = (fx[a] - sx[a], fz[a] - sz[a]) if a >= 0 else (0.0, 0.0)   # course ends: decay to the raw GPS
        db = (fx[b] - sx[b], fz[b] - sz[b]) if b < n else (0.0, 0.0)
        t = (np.arange(i0, i1 + 1) - a) / max(1, b - a)
        fx[i0:i1 + 1] = sx[i0:i1 + 1] + da[0] * (1 - t) + db[0] * t
        fz[i0:i1 + 1] = sz[i0:i1 + 1] + da[1] * (1 - t) + db[1] * t
    return fx, fz


def sample_dem_along(x, z, pad=30.0, chunk=400):
    """Bilinear DEM samples at 1 m resolution for track nodes, in chunks."""
    h = np.zeros(len(x), np.float32)
    for a in range(0, len(x), chunk):
        b = min(len(x), a + chunk)
        x0, x1 = math.floor(x[a:b].min() - pad), math.ceil(x[a:b].max() + pad)
        z0, z1 = math.floor(z[a:b].min() - pad), math.ceil(z[a:b].max() + pad)
        g = dem_grid(x0, z0, x1, z1, x1 - x0, z1 - z0)
        h[a:b] = bilinear(g, x[a:b] - x0 - 0.5, z[a:b] - z0 - 0.5)
    return h


def build_course():
    st = load_streams()
    ll = np.array(st["location"], float)
    dist = np.array(st["distance"], float)
    gx, gz = ll_to_world(ll[:, 0], ll[:, 1])
    total = float(dist[-1])
    # 1) collapse stationary samples, then resample on a uniform distance grid
    ud, inv = np.unique(dist, return_inverse=True)
    sx = np.bincount(inv, gx) / np.bincount(inv); sz = np.bincount(inv, gz) / np.bincount(inv)
    d = np.arange(0, total + 1e-6, DS)
    px = np.interp(d, ud, sx); pz = np.interp(d, ud, sz)
    px = gaussian_filter1d(px, 1.5, mode="nearest"); pz = gaussian_filter1d(pz, 1.5, mode="nearest")
    # 2) map-match against Overture paths/roads
    lat, lon = world_to_ll(px, pz)
    bbox = (lon.min() - 0.01, lat.min() - 0.01, lon.max() + 0.01, lat.max() + 0.01)
    lines = candidate_lines(bbox)
    log(f"map-matching {len(d)} nodes against {len(lines)} lines")
    canopy = canopy_along(px, pz)
    mx, mz, seg, u, dirn = map_match(px, pz, lines, canopy)
    excl = pass_consistency(px, pz, d, seg, lines)
    if excl:
        mx, mz, seg, u, dirn = map_match(px, pz, lines, canopy, excl)
    matched = seg >= 0
    log(f"matched {matched.mean()*100:.1f}% of nodes")
    seg = reject_misdrawn(px, pz, mx, mz, seg, canopy)
    frac = np.array([u[i] / lines[s]["cum"][-1] if s >= 0 else 0.0 for i, s in enumerate(seg)])
    fx, fz = regularise_match(px, pz, mx, mz, seg, u, dirn, lines)
    # map line much shorter than the distance the watch measured along it (switchbacks that the map
    # simplifies away): use the GPS shape there
    w2 = int(100 / DS)
    box = lambda v: np.convolve(v, np.ones(w2) / w2, mode="same")
    ratio = box(np.concatenate([[DS], np.hypot(np.diff(fx), np.diff(fz))])) / DS
    rawr = box(np.concatenate([[DS], np.hypot(np.diff(px), np.diff(pz))])) / DS
    short = (seg >= 0) & (ratio < SHORT_RATIO) & (rawr > 0.75)
    if short.any():
        from scipy.ndimage import binary_dilation
        short = binary_dilation(short, iterations=w2 // 2) & (seg >= 0)
        log(f"map line too short for the distance run (missing switchbacks): {int(short.sum())} nodes unmatched")
        seg = seg.copy(); seg[short] = -1
    # matched islands shorter than 20 m between unmatched stretches carry no information: drop them
    for i0, i1, sv in runs_of(seg >= 0):
        if sv and i0 > 0 and i1 < len(seg) - 1 and (i1 - i0 + 1) * DS < 20:
            seg[i0:i1 + 1] = -1
    fx, fz = regularise_match(px, pz, mx, mz, seg, u, dirn, lines)
    # smooth lightly to remove junction kinks
    fx = gaussian_filter1d(fx, 1.0, mode="nearest"); fz = gaussian_filter1d(fz, 1.0, mode="nearest")
    # stops: hold the runner still at aid stations (the GPS knot there is replaced by a clean line)
    fx, fz = hold_stops(d, fx, fz, dist, np.array([1 if v else 0 for v in st["moving"]]))
    # 3) manual position overrides (e.g. GPS wander) from overrides.py
    fx, fz = overrides.apply_position_overrides(d, fx, fz)
    fx, fz = overrides.apply_approved_lines(d, fx, fz)
    # 4) per-node attributes
    surf = np.array([lines[s]["surf"] if s >= 0 else "s" for s in seg])
    # short unmatched gaps (junctions, car-park corners) take the surface of the nearer matched side
    for i0, i1, sv in runs_of(seg < 0):
        if sv and (i1 - i0 + 1) * DS <= 60 and i0 > 0 and i1 < len(seg) - 1:
            mid = (i0 + i1) // 2
            surf[i0:mid + 1] = surf[i0 - 1]; surf[mid + 1:i1 + 1] = surf[i1 + 1]
    names = [lines[s]["name"] if s >= 0 else None for s in seg]
    on_bridge = np.array([s >= 0 and flags_at(lines[s]["flags"], frac[i], "is_bridge") for i, s in enumerate(seg)])
    in_tunnel = np.array([s >= 0 and flags_at(lines[s]["flags"], frac[i], "is_tunnel") for i, s in enumerate(seg)])
    # 5) heights from bare-earth DEM
    log("sampling DEM along track")
    y = sample_dem_along(fx, fz)
    y_dem = y.copy()
    y = median_filter(y, size=5, mode="nearest")
    # on steep side slopes a 1-2 m lateral error of the line is a 1-2 m height error: smooth more there
    # (natural cross-slope from the DEM 3 m either side; 30 % -> 3 m sigma ... 70 % -> 10 m sigma)
    ex, ez = np.gradient(gaussian_filter1d(fx, 3, mode="nearest")), np.gradient(gaussian_filter1d(fz, 3, mode="nearest"))
    en = np.hypot(ex, ez) + 1e-9; nx_, nz_ = -ez / en, ex / en
    cross = np.abs(sample_dem_along(fx + 3 * nx_, fz + 3 * nz_) - sample_dem_along(fx - 3 * nx_, fz - 3 * nz_)) / 6.0
    wsteep = gaussian_filter1d(np.clip((cross - 0.3) / 0.4, 0, 1), 5, mode="nearest")
    y = gaussian_filter1d(y, 1.5, mode="nearest") * (1 - wsteep) + gaussian_filter1d(y, 5.0, mode="nearest") * wsteep
    spans = overrides.elevation_spans(d, on_bridge, in_tunnel, surf, y=y)
    y = overrides.apply_elevation_spans(d, y, spans)
    surf = auto_stairs(d, y, surf)
    surf = overrides.apply_surface_overrides(d, surf)
    # name runs
    runs = []
    for i, nm in enumerate(names):
        if runs and runs[-1][2] == nm:
            runs[-1][1] = float(d[i])
        else:
            runs.append([float(d[i]), float(d[i]), nm])
    runs = [r for r in runs if r[2] and r[1] - r[0] >= 30]
    # streams at 1 Hz
    s = dict(
        dist=np.round(dist * 10).astype(int),
        hr=np.array([v or 0 for v in st["heart_rate"]]),
        cad=np.array([v or 0 for v in st["cadence"]]),
        vel=np.round(np.array(st["velocity_smooth"], float) * 100).astype(int),
        grade=np.round(np.array(st["grade_smooth"], float) * 10).astype(int),
        moving=np.array([1 if v else 0 for v in st["moving"]]),
    )
    out = dict(
        version=1,
        frame="UTM10N rel E0=540000 N0=4200000; x=E-E0, y=h, z=-(N-N0)",
        t0_utc="2026-03-21T13:00:00Z", duration=len(dist) - 1, total_m=total,
        ds=DS, n=len(d),
        # delta-encoded integers: x,z in dm, y in cm
        x=delta(np.round(fx * 10).astype(int)), z=delta(np.round(fz * 10).astype(int)), y=delta(np.round(y * 100).astype(int)),
        surf="".join(surf), names=runs, spans=spans,
        streams={k: delta(v) for k, v in s.items()},
        stream_scale=dict(dist=0.1, hr=1, cad=1, vel=0.01, grade=0.1, moving=1),
    )
    write_json(OUT / "course.json", out)
    # diagnostics for tools/qa_track.py (git-ignored, never shipped)
    DEBUG.parent.mkdir(parents=True, exist_ok=True)
    np.savez_compressed(DEBUG, d=d, px=px, pz=pz, mx=mx, mz=mz, fx=fx, fz=fz, seg=seg, frac=frac,
                        y_dem=y_dem, y=y, canopy=canopy, surf=surf, on_bridge=on_bridge, in_tunnel=in_tunnel,
                        seg_cls=np.array([lines[s]["cls"] if s >= 0 else "" for s in seg]),
                        seg_name=np.array([lines[s]["name"] or "" if s >= 0 else "" for s in seg]),
                        seg_id=np.array([lines[s]["id"] if s >= 0 else "" for s in seg]))
    log(f"course.json: {len(d)} nodes, {len(spans)} elevation spans, matched {(seg >= 0).mean()*100:.1f}% (after map-line checks)")
    return dict(d=d, x=fx, z=fz, y=y, surf=surf, raw=(px, pz))


STOP_MIN_S = 45        # same definition as Course.computeStops (src/engine/course.js)
STOP_MERGE_M = 30
STOP_R = 12.0          # m: the line within this radius of the standing point is replaced
STOP_SHUFFLE = 0.15    # m of line per 2 m node of distance recorded while stopped (keeps the node
                       # headings defined after the dm rounding of course.json; the runner moves
                       # only while the watch's distance advances)
STOP_RETIME_M = 80.0  # m: longest stretch of line re-timed on either side
STOP_RATIO = 1.3      # allowed ground speed / watch speed on the legs
STOP_TURN_D = 8.0     # m of distance before an out-and-back stop at which the runner turns at the tip
STOP_TURN_P = 1.0     # m stepped back out from the tip after the turn
STOP_FROZEN_M = 10400  # km 0-10.4 is signed off: never touched


def compute_stops(moving, dist, min_s=STOP_MIN_S, merge_m=STOP_MERGE_M):
    """Port of Course.computeStops: not-moving runs of >= min_s seconds, merged within merge_m metres.
    Returns [(t0, t1)] with t1 exclusive."""
    runs = []; a = -1
    for i in range(len(moving) + 1):
        still = i < len(moving) and moving[i] < 0.5
        if still and a < 0:
            a = i
        elif not still and a >= 0:
            runs.append([a, i]); a = -1
    stops = []
    for r in runs:
        if r[1] - r[0] < min_s:
            continue
        if stops and abs(dist[r[0]] - dist[stops[-1][1] - 1]) <= merge_m:
            stops[-1][1] = r[1]
        else:
            stops.append([r[0], r[1]])
    return [tuple(s) for s in stops]


def _hermite(p0, m0, p1, m1, n=200):
    s = np.linspace(0, 1, n)[:, None]
    h00 = 2 * s**3 - 3 * s**2 + 1; h10 = s**3 - 2 * s**2 + s; h01 = -2 * s**3 + 3 * s**2; h11 = s**3 - s**2
    return h00 * p0 + h10 * m0 + h01 * p1 + h11 * m1


def _arclen(P):
    return np.concatenate([[0], np.cumsum(np.hypot(*np.diff(P, axis=0).T))])


def hold_stops(d, x, z, dist, moving, log_fn=log):
    """At each stop the watch keeps logging GPS wander (and a few metres of distance) while the runner
    stands, which ties the 2 m line into a knot. Per stop: the standing point S is the median of the
    runtime positions over the stop's seconds; the line from where it last enters a STOP_R ball around
    S (dA) to where it finally leaves it (dB) is replaced by two Hermite legs (course tangents at the
    ball, a straight through-direction at S) joined by a short straight 'shuffle' of STOP_SHUFFLE m per
    node over the distance recorded while stopped. The d grid and d(t) are untouched; only x, z(d)
    inside [dA, dB] change, re-spaced so arc length is linear in d on each leg. An out-and-back to the
    station (the line leaves the ball heading back the way it came) turns at S."""
    x = x.copy(); z = z.copy()
    out = []
    for t0, t1 in compute_stops(moving, dist):
        ds0, ds1 = float(dist[t0]), float(dist[t1 - 1])
        if ds0 < STOP_FROZEN_M + 2 * STOP_R:
            continue
        tt = np.arange(t0, t1)
        rx = np.interp(dist[tt], d, x); rz = np.interp(dist[tt], d, z)
        S = np.array([np.median(rx), np.median(rz)])
        r = np.hypot(x - S[0], z - S[1])
        i0 = int(np.searchsorted(d, ds0)); i1 = int(np.searchsorted(d, ds1))
        a = i0
        while a > 0 and r[a] < STOP_R:
            a -= 1
        b = min(len(d) - 1, i1)
        while b < len(d) - 1 and r[b] < STOP_R:
            b += 1
        A = np.array([x[a], z[a]]); B = np.array([x[b], z[b]])
        tA = np.array([x[a] - x[a - 3], z[a] - z[a - 3]]); tA /= np.hypot(*tA) + 1e-9
        tB = np.array([x[b + 3] - x[b], z[b + 3] - z[b]]); tB /= np.hypot(*tB) + 1e-9
        turn = float(tA @ tB) < -0.5   # out-and-back: leaves the ball heading back the way it came
        u_in = S - A; u_in /= np.hypot(*u_in) + 1e-9
        if turn:
            u = u_in; u_out = -u_in
        else:
            u = B - A; u /= np.hypot(*u) + 1e-9; u_out = u
        k = max(1, int(round((ds1 - ds0) / DS)))
        h = STOP_SHUFFLE * k
        S1 = S - 0.5 * h * u; S2 = S + 0.5 * h * u
        if turn:
            # turn at the tip S STOP_TURN_D m of distance before the stop, then step STOP_TURN_P m back out, so
            # every node within the +-6 m heading window of the standing point lies on the way out: the runner
            # stands facing the way they leave
            S1 = S + STOP_TURN_P * u_out; S2 = S1 + h * u_out
            L1 = _hermite(A, tA * np.hypot(*(S - A)), S, u * np.hypot(*(S - A)))
            L1 = np.concatenate([L1, (S + np.linspace(0, 1, 6)[1:, None] * (S1 - S))])
        else:
            L1 = _hermite(A, tA * np.hypot(*(S1 - A)), S1, u * np.hypot(*(S1 - A)))
        L2 = _hermite(S2, u_out * np.hypot(*(B - S2)), B, tB * np.hypot(*(B - S2)))
        # the new legs are shorter (knot cut out) or longer than the distance the watch logged over them;
        # spread that difference over up to STOP_RETIME_M m of the original line beyond the ball, so the
        # runner's ground speed stays within STOP_RATIO of the watch's (the line there keeps its shape)
        x0 = x.copy(); z0 = z.copy()
        def leg_ratio(e, inbound):
            if inbound:
                g = _arclen(L1)[-1] + _arclen(np.stack([x0[a - e:a + 1], z0[a - e:a + 1]], 1))[-1]
                return g / max(1e-6, ds0 - d[a - e])
            g = _arclen(L2)[-1] + _arclen(np.stack([x0[b:b + e + 1], z0[b:b + e + 1]], 1))[-1]
            return g / max(1e-6, d[b + e] - ds1)
        ext = []
        for inbound in (True, False):
            e = 0
            lim = (a - 3) if inbound else (len(d) - 4 - b)
            while e < min(lim, int(STOP_RETIME_M / DS)) and not (1 / STOP_RATIO <= leg_ratio(e, inbound) <= STOP_RATIO):
                e += 1
            ext.append(e)
        ea, eb = ext
        W1 = np.concatenate([np.stack([x0[a - ea:a], z0[a - ea:a]], 1), L1])
        W2 = np.concatenate([L2, np.stack([x0[b + 1:b + eb + 1], z0[b + 1:b + eb + 1]], 1)])
        c1 = _arclen(W1); c2 = _arclen(W2)
        aa, bb = a - ea, b + eb
        # arc length along the new line as a function of d: leg 1, shuffle, leg 2
        kd = [d[aa], ds0, ds1, d[bb]]; ks = [0.0, c1[-1], c1[-1] + h, c1[-1] + h + c2[-1]]
        if turn:
            kd.insert(1, ds0 - STOP_TURN_D); ks.insert(1, c1[-1] - STOP_TURN_P)
        for i in range(aa + 1, bb):
            sv = np.interp(d[i], kd, ks)
            if sv <= c1[-1]:
                x[i] = np.interp(sv, c1, W1[:, 0]); z[i] = np.interp(sv, c1, W1[:, 1])
            elif sv <= c1[-1] + h:
                f = (sv - c1[-1]) / max(h, 1e-9); P = S1 + (S2 - S1) * f; x[i], z[i] = P
            else:
                sv2 = sv - c1[-1] - h
                x[i] = np.interp(sv2, c2, W2[:, 0]); z[i] = np.interp(sv2, c2, W2[:, 1])
        out.append(dict(t0=int(t0), t1=int(t1), d0=ds0, d1=ds1, dA=float(d[a]), dB=float(d[b]),
                        d_retime=[float(d[aa]), float(d[bb])], S=[float(S[0]), float(S[1])], turn=bool(turn),
                        speed_in=float(c1[-1] / max(1e-6, ds0 - d[aa])), speed_out=float(c2[-1] / max(1e-6, d[bb] - ds1))))
        log_fn(f"stop t {t0}-{t1} km {ds0/1000:.2f}: line replaced over d {d[a]:.0f}-{d[b]:.0f}, re-timed over "
               f"{d[aa]:.0f}-{d[bb]:.0f}{' (out-and-back turn)' if turn else ''}, ground/watch speed in "
               f"{out[-1]['speed_in']:.2f} out {out[-1]['speed_out']:.2f}")
    hold_stops.last = out
    return x, z


STAIR_GRADE = 0.33  # sustained single-track grade (over 20 m) above which Marin trails are built as steps
STAIR_MIN_LEN = 16.0


def auto_stairs(d, y, surf):
    """Single-track steeper than STAIR_GRADE for at least STAIR_MIN_LEN m -> steps ('t'); e.g. the lower
    Matt Davis Trail above Stinson and the Dipsea steps, where Overture has no 'steps' class."""
    k = int(10 / DS)
    g = np.zeros_like(y); g[k:-k] = (y[2 * k:] - y[:-2 * k]) / (2 * k * DS)
    steep = (np.abs(g) > STAIR_GRADE) & (surf == "s")
    surf = surf.copy()
    for a, b, v in runs_of(steep):
        if v and (b - a + 1) * DS >= STAIR_MIN_LEN and d[a] > 10400:   # km 0-10.4 surfaces are signed off
            surf[a:b + 1] = "t"
    return surf


def delta(a):
    a = np.asarray(a, np.int64)
    return [int(a[0])] + np.diff(a).astype(int).tolist()


def load_course():
    c = json.load(open(OUT / "course.json"))
    undelta = lambda v: np.cumsum(np.asarray(v, np.int64))
    c["X"] = undelta(c["x"]) / 10.0; c["Z"] = undelta(c["z"]) / 10.0; c["Y"] = undelta(c["y"]) / 100.0
    c["D"] = np.arange(c["n"]) * c["ds"]
    return c


if __name__ == "__main__":
    build_course()
