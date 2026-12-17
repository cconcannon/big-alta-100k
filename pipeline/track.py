"""Course track: smoothing, map-matching to Overture paths/roads, DEM snapping and
elevation-override spans. Output: data/out/course.json (whole course, deterministic).

The whole course is always processed (it's cheap), so every segment build writes an
identical course.json regardless of the --km range."""
import json, math
import numpy as np
from scipy.ndimage import gaussian_filter1d, median_filter
from scipy.spatial import cKDTree
from shapely import wkb
from common import RAW, OUT, ll_to_world, world_to_ll, write_json, log
from overture import fetch
from sources import dem_grid, bilinear
import overrides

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
    P, T, S, F = [], [], [], []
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
        u = np.arange(0, total, step)
        px = np.interp(u, cum, x); pz = np.interp(u, cum, z)
        i = np.clip(np.searchsorted(cum, u, side="right") - 1, 0, len(seglen) - 1)
        tx = np.diff(x)[i] / np.maximum(seglen[i], 1e-6); tz = np.diff(z)[i] / np.maximum(seglen[i], 1e-6)
        P.append(np.stack([px, pz], 1)); T.append(np.stack([tx, tz], 1)); S.append(np.full(len(u), k)); F.append(u / total)
    return np.concatenate(P), np.concatenate(T), np.concatenate(S), np.concatenate(F)


def map_match(px, pz, lines):
    """Viterbi map matching of resampled track nodes onto candidate lines.
    States per node: up to 6 nearest line points (distinct lines) + 'unmatched'."""
    P, T, S, F = densify(lines, near=cKDTree(np.stack([px[::10], pz[::10]], 1)))
    tree = cKDTree(P)
    n = len(px)
    tx = np.gradient(gaussian_filter1d(px, 3)); tz = np.gradient(gaussian_filter1d(pz, 3))
    tn = np.hypot(tx, tz) + 1e-9; tx /= tn; tz /= tn
    cands = []
    for i in range(n):
        idx = tree.query_ball_point([px[i], pz[i]], SNAP_R)
        best = {}
        for j in idx:
            d = math.hypot(P[j, 0] - px[i], P[j, 1] - pz[i])
            cosang = abs(T[j, 0] * tx[i] + T[j, 1] * tz[i])
            ang = math.degrees(math.acos(min(1, cosang)))
            if ang > 50:
                continue
            c = d + ang / 8.0
            s = S[j]
            if s not in best or c < best[s][0]:
                best[s] = (c, j)
        lst = sorted(best.items(), key=lambda kv: kv[1][0])[:6]
        cands.append([(s, j, c) for s, (c, j) in lst] + [(-1, -1, 8.5)])
    # viterbi
    cost = np.array([c for _, _, c in cands[0]]); back = []
    for i in range(1, n):
        prev = cands[i - 1]; cur = cands[i]
        newc = np.zeros(len(cur)); bp = np.zeros(len(cur), int)
        for a, (s, j, c) in enumerate(cur):
            best = 1e18; bi = 0
            for b, (ps, pj, _) in enumerate(prev):
                tr = 0.0 if ps == s else (3.0 if (ps == -1 or s == -1) else 4.0)
                if ps == s and s != -1:
                    jump = math.hypot(P[j, 0] - P[pj, 0], P[j, 1] - P[pj, 1])
                    tr += max(0, jump - 3.5 * DS)
                v = cost[b] + tr
                if v < best:
                    best = v; bi = b
            newc[a] = best + c; bp[a] = bi
        cost = newc; back.append(bp)
    k = int(np.argmin(cost)); path = [k]
    for bp in reversed(back):
        k = int(bp[k]); path.append(k)
    path.reverse()
    mx, mz = px.copy(), pz.copy(); seg = np.full(n, -1); frac = np.zeros(n)
    for i, a in enumerate(path):
        s, j, _ = cands[i][a]
        if s >= 0:
            mx[i], mz[i] = P[j]; seg[i] = s; frac[i] = F[j]
    return mx, mz, seg, frac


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
    mx, mz, seg, frac = map_match(px, pz, lines)
    matched = seg >= 0
    log(f"matched {matched.mean()*100:.1f}% of nodes")
    # blend: matched nodes take line position; smooth lightly to remove junction kinks
    fx = gaussian_filter1d(mx, 1.0, mode="nearest"); fz = gaussian_filter1d(mz, 1.0, mode="nearest")
    # 3) manual position overrides (e.g. GPS wander) from overrides.py
    fx, fz = overrides.apply_position_overrides(d, fx, fz)
    # 4) per-node attributes
    surf = np.array([lines[s]["surf"] if s >= 0 else "s" for s in seg])
    names = [lines[s]["name"] if s >= 0 else None for s in seg]
    on_bridge = np.array([s >= 0 and flags_at(lines[s]["flags"], frac[i], "is_bridge") for i, s in enumerate(seg)])
    in_tunnel = np.array([s >= 0 and flags_at(lines[s]["flags"], frac[i], "is_tunnel") for i, s in enumerate(seg)])
    # 5) heights from bare-earth DEM
    log("sampling DEM along track")
    y = sample_dem_along(fx, fz)
    y = median_filter(y, size=5, mode="nearest")
    y = gaussian_filter1d(y, 1.5, mode="nearest")
    spans = overrides.elevation_spans(d, on_bridge, in_tunnel, surf)
    y = overrides.apply_elevation_spans(d, y, spans)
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
    log(f"course.json: {len(d)} nodes, {len(spans)} elevation spans, matched {matched.mean()*100:.1f}%")
    return dict(d=d, x=fx, z=fz, y=y, surf=surf, raw=(px, pz))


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
