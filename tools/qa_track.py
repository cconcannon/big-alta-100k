"""Automated audit of the whole course line and the ground under it.

Reads data/out/course.json, the map-matching diagnostics that pipeline/track.py writes to
verification/tmp/track_debug.npz (rebuilt here if missing or stale), the raw Strava streams and the
bare-earth DEM. Writes:
  verification/qa_track.json         per-100 m table + flagged problems + totals
  verification/qa/track_overview.jpg course on mid-level colour, coloured by worst flag per 100 m
  verification/qa/track_profile.jpg  DEM profile, device grade vs line grade, cross-slope, offsets

usage: python3 tools/qa_track.py [--rebuild]
"""
import sys, json, math, argparse
from pathlib import Path
ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "pipeline"))
import numpy as np
from PIL import Image, ImageDraw
from qa_img import save_jpeg
from scipy.ndimage import median_filter, gaussian_filter1d
from scipy.spatial import cKDTree
from common import OUT, RAW, MID_BLOCK, block_bounds, world_to_ll
import track as trk

BIN = 100.0
QA = ROOT / "verification" / "qa"

# thresholds for flags (documented in the JSON)
TH = dict(offset_med_m=8.0, offset_max_m=18.0, grade_diff_pct=8.0, cross_slope_pct=35.0, dem_step_m=1.0,
          spike_m=1.2, jump_m=6.0, unmatched_min_m=20.0, curvature_deg_per_2m=60.0)


def perp(x, z, sm=3):
    tx = np.gradient(gaussian_filter1d(x, sm, mode="nearest")); tz = np.gradient(gaussian_filter1d(z, sm, mode="nearest"))
    n = np.hypot(tx, tz) + 1e-9
    return tx / n, tz / n, -tz / n, tx / n  # tangent, normal (left)


def runs(mask, d, min_len=0.0):
    out = []; i = 0; n = len(mask)
    while i < n:
        if mask[i]:
            j = i
            while j + 1 < n and mask[j + 1]:
                j += 1
            if d[j] - d[i] + (d[1] - d[0]) >= min_len:
                out.append((i, j))
            i = j + 1
        else:
            i += 1
    return out


def gain(y, smooth_m=0.0, ds=2.0, hyst=0.0):
    if smooth_m:
        y = gaussian_filter1d(y, smooth_m / ds, mode="nearest")
    if not hyst:
        dy = np.diff(y)
        return float(dy[dy > 0].sum()), float(-dy[dy < 0].sum())
    up = dn = 0.0; ref = y[0]
    for v in y[1:]:
        if v - ref >= hyst:
            up += v - ref; ref = v
        elif ref - v >= hyst:
            dn += ref - v; ref = v
    return up, dn


def main():
    ap = argparse.ArgumentParser(); ap.add_argument("--rebuild", action="store_true"); a = ap.parse_args()
    if a.rebuild or not trk.DEBUG.exists() or trk.DEBUG.stat().st_mtime < (OUT / "course.json").stat().st_mtime - 5:
        trk.build_course()
    dbg = np.load(trk.DEBUG, allow_pickle=False)
    c = trk.load_course()
    st = trk.load_streams()
    D, X, Z, Y = c["D"], c["X"], c["Z"], c["Y"]
    n = len(D); ds = c["ds"]
    px, pz = dbg["px"], dbg["pz"]; seg = dbg["seg"]; cls = dbg["seg_cls"]; nm = dbg["seg_name"]; sid = dbg["seg_id"]
    surf = np.array(list(c["surf"]))
    # --- lateral offset raw GPS (resampled, lightly smoothed) -> final line
    tx, tz, nx_, nz_ = perp(X, Z)
    lat_off = (px - X) * nx_ + (pz - Z) * nz_
    off = np.hypot(px - X, pz - Z)
    # --- device grade by distance
    dist = np.array(st["distance"], float); grade = np.array(st["grade_smooth"], float)
    ud, ui = np.unique(dist, return_index=True)
    g_dev = np.interp(D, ud, grade[ui])
    alt = np.array(st["altitude"], float)
    a_dev = np.interp(D, ud, alt[ui])
    # final line grade over +-10 m
    k = int(10 / ds)
    yp = np.pad(Y, k, mode="edge")
    g_line = (yp[2 * k:] - yp[:-2 * k]) / (2 * k * ds) * 100
    # --- natural ground (DEM before bench) under and beside the line: cross-slope from +-3 m and +-6 m
    log = lambda *s: print("[qa]", *s, flush=True)
    log("sampling DEM across the line")
    cross = {}
    for o in (-6, -3, 3, 6):
        cross[o] = trk.sample_dem_along(X + nx_ * o, Z + nz_ * o)
    h0 = dbg["y_dem"]
    cs3 = (cross[3] - cross[-3]) / 6 * 100
    cs6 = (cross[6] - cross[-6]) / 12 * 100
    # a bench line on the real trail: the ground at the line is close to the mean of the two sides
    # (a cut-and-fill bench lies on the slope); a line off the trail is the same, so use the
    # longitudinal curvature of the DEM under the line and the cross-slope as indicators.
    # --- DEM steps / spikes along the raw DEM profile at the line (1 m lidar, before smoothing)
    spike = h0 - median_filter(h0, 9, mode="nearest")
    step = np.abs(np.diff(h0, prepend=h0[0]))
    step_resid = np.abs(np.diff(h0 - gaussian_filter1d(h0, 4, mode="nearest"), prepend=0))
    # final-profile spikes (after smoothing and spans)
    fspike = Y - median_filter(Y, 15, mode="nearest")
    # --- position jumps and kinks in the final line
    seglen = np.hypot(np.diff(X), np.diff(Z)); seglen = np.concatenate([[ds], seglen])
    hd = np.degrees(np.arctan2(np.diff(Z), np.diff(X))); turn = np.abs((np.diff(hd, prepend=hd[0]) + 180) % 360 - 180)
    turn = np.concatenate([[0], turn])
    # --- stationary samples (aid stations, jitter) per node
    mov = np.array([1 if v else 0 for v in st["moving"]])
    stopped_t = np.bincount(np.clip(np.searchsorted(D, dist), 0, n - 1), weights=1 - mov, minlength=n)
    # --- repeated passes: nodes within 12 m of a node > 300 m away along the course
    tree = cKDTree(np.stack([X, Z], 1))
    rtree = cKDTree(np.stack([px, pz], 1))
    pairs = rtree.query_pairs(12.0, output_type="ndarray")
    pairs = pairs[np.abs(D[pairs[:, 0]] - D[pairs[:, 1]]) > 300]
    rep = np.zeros(n, bool); rep[pairs[:, 0]] = True; rep[pairs[:, 1]] = True
    # separation of the final lines where the raw passes overlap: nearest final node of the other pass
    sep = np.full(n, np.nan)
    for i, j in pairs:
        dd = math.hypot(X[i] - X[j], Z[i] - Z[j])
        # nearest final node of the other pass around j
        lo, hi = max(0, j - 15), min(n, j + 16)
        dmin = np.min(np.hypot(X[lo:hi] - X[i], Z[lo:hi] - Z[i]))
        sep[i] = dmin if np.isnan(sep[i]) else min(sep[i], dmin)
    # spans
    span_mask = np.zeros(n, bool)
    for s in c["spans"]:
        span_mask |= (D >= s["d0"]) & (D <= s["d1"])
    # --- bins
    nb = int(math.ceil(D[-1] / BIN))
    bins = []
    flags_all = []
    for b in range(nb):
        m = (D >= b * BIN) & (D < (b + 1) * BIN)
        if not m.any():
            continue
        ii = np.nonzero(m)[0]
        names, counts = np.unique(nm[m], return_counts=True)
        top = names[np.argmax(counts)] if len(names) else ""
        cl, cc = np.unique(cls[m], return_counts=True)
        topc = cl[np.argmax(cc)]
        sf, sc = np.unique(surf[m], return_counts=True)
        nseg = len(set(sid[m][seg[m] >= 0].tolist()))
        row = dict(km=round(b * BIN / 1000, 1),
                   matched=round(float((seg[m] >= 0).mean()), 2),
                   trail=str(top) or None, cls=str(topc) or None,
                   surf="".join(f"{s}{int(k)}" for s, k in zip(sf, sc)), n_lines=nseg,
                   off_med=round(float(np.median(off[m])), 1), off_max=round(float(off[m].max()), 1),
                   lat_bias=round(float(np.median(lat_off[m])), 1),
                   grade_line=round(float(np.mean(g_line[m])), 1), grade_dev=round(float(np.mean(g_dev[m])), 1),
                   grade_diff=round(float(np.mean(np.abs(g_line[m] - g_dev[m]))), 1),
                   cross3=round(float(np.median(np.abs(cs3[m]))), 0), cross3_max=round(float(np.abs(cs3[m]).max()), 0),
                   cross6=round(float(np.median(np.abs(cs6[m]))), 0),
                   dem_step=round(float(step_resid[m].max()), 2), spike=round(float(np.abs(spike[m]).max()), 2),
                   fspike=round(float(np.abs(fspike[m]).max()), 2),
                   jump=round(float(seglen[m].max()), 1), turn_max=round(float(turn[m].max()), 0),
                   y0=round(float(Y[ii[0]]), 1), y1=round(float(Y[ii[-1]]), 1),
                   stopped_s=int(stopped_t[m].sum()), repeat=bool(rep[m].any()),
                   pass_sep=(round(float(np.nanmax(sep[m])), 1) if np.isfinite(sep[m]).any() else None),
                   span=bool(span_mask[m].any()))
        fl = []
        if row["matched"] < 0.9: fl.append("unmatched")
        if row["off_med"] > TH["offset_med_m"] or row["off_max"] > TH["offset_max_m"]: fl.append("offset")
        if row["grade_diff"] > TH["grade_diff_pct"]: fl.append("grade")
        if row["cross3"] > TH["cross_slope_pct"]: fl.append("cross_slope")
        if row["dem_step"] > TH["dem_step_m"] and not row["span"]: fl.append("dem_step")
        if row["fspike"] > TH["spike_m"]: fl.append("spike")
        if row["jump"] > TH["jump_m"]: fl.append("jump")
        if row["turn_max"] > TH["curvature_deg_per_2m"] and row["stopped_s"] < 20: fl.append("kink")
        if row["pass_sep"] is not None and row["pass_sep"] > 3.0: fl.append("pass_split")
        if row["stopped_s"] >= 20: fl.append("stopped")
        row["flags"] = fl
        bins.append(row)
    # unmatched stretches
    unm = [dict(km0=round(D[i] / 1000, 3), km1=round(D[j] / 1000, 3), len_m=round(D[j] - D[i] + ds, 0),
                off_med=round(float(np.median(off[i:j + 1])), 1),
                prev=str(nm[max(0, i - 1)]) or None, next=str(nm[min(n - 1, j + 1)]) or None)
           for i, j in runs(seg < 0, D, TH["unmatched_min_m"])]
    # totals
    y_dev = a_dev
    tot = dict(
        km=round(D[-1] / 1000, 3), nodes=int(n), matched_pct=round(float((seg >= 0).mean() * 100), 1),
        gain_final_raw_m=round(gain(Y)[0]), loss_final_raw_m=round(gain(Y)[1]),
        gain_final_hyst1m=round(gain(Y, hyst=1.0)[0]),
        gain_final_hyst3m=round(gain(Y, hyst=3.0)[0]),
        gain_final_smooth20m=round(gain(Y, smooth_m=20)[0]),
        gain_device_alt_raw_m=round(gain(np.array(st["altitude"], float), ds=1)[0]),
        gain_device_alt_hyst3m=round(gain(np.array(st["altitude"], float), hyst=3.0)[0]),
        gain_device_grade_m=round(float(np.sum(np.clip(np.diff(dist) * grade[1:] / 100, 0, None)))),
        gain_strava_reported_m=3813,
        start_y=round(float(Y[0]), 1), finish_y=round(float(Y[-1]), 1),
        max_y=round(float(Y.max()), 1), max_y_km=round(float(D[np.argmax(Y)] / 1000), 2),
        device_alt_offset_median_m=round(float(np.median(a_dev - Y)), 1),
        device_alt_offset_p10_p90_m=[round(float(np.percentile(a_dev - Y, 10)), 1), round(float(np.percentile(a_dev - Y, 90)), 1)],
        offset_median_m=round(float(np.median(off)), 2), offset_p95_m=round(float(np.percentile(off, 95)), 1),
        spans=len(c["spans"]),
    )
    flagged = {}
    for r in bins:
        for f in r["flags"]:
            flagged.setdefault(f, []).append(r["km"])
    out = dict(thresholds=TH, totals=tot, flagged=flagged, unmatched=unm, spans=c["spans"], bins=bins,
               columns=dict(matched="fraction of 2 m nodes map-matched", trail="most common matched name", cls="Overture class",
                            surf="surface codes and node counts", n_lines="distinct Overture segments", off_med="median |raw GPS - final| m",
                            lat_bias="median signed lateral raw-final (+ = raw left of travel)", grade_line="mean final grade % (+-10 m)",
                            grade_dev="mean device grade_smooth %", cross3="median |natural cross-slope| % from DEM at +-3 m",
                            dem_step="max 2 m step of the DEM-under-line residual m", spike="max raw DEM spike vs 9-node median m",
                            fspike="max final-profile spike vs 30 m median", jump="max node spacing m", turn_max="max heading change between 2 m nodes deg",
                            stopped_s="non-moving seconds", repeat="raw GPS within 12 m of another pass", pass_sep="max separation of final lines where raw passes overlap"))
    (ROOT / "verification").mkdir(exist_ok=True)
    (ROOT / "verification" / "qa_track.json").write_text(json.dumps(out, indent=0, separators=(",", ":")))
    log("totals", json.dumps(tot))
    log("flagged", json.dumps({k: len(v) for k, v in flagged.items()}))
    QA.mkdir(parents=True, exist_ok=True)
    draw_overview(c, bins)
    draw_profile(D, Y, a_dev, g_line, g_dev, cs3, off, seg, bins)


FLAG_COL = {"unmatched": (255, 0, 255), "offset": (255, 140, 0), "jump": (255, 0, 0), "spike": (255, 255, 0), "dem_step": (255, 255, 0),
            "cross_slope": (0, 200, 255), "grade": (160, 80, 255), "pass_split": (255, 60, 160), "kink": (255, 200, 200)}


def draw_overview(c, bins):
    X, Z, D = c["X"], c["Z"], c["D"]
    pad = 800
    x0, x1, z0, z1 = X.min() - pad, X.max() + pad, Z.min() - pad, Z.max() + pad
    sc = 1600 / max(x1 - x0, z1 - z0)
    W, H = int((x1 - x0) * sc), int((z1 - z0) * sc)
    img = Image.new("RGB", (W, H), (20, 30, 40))
    td = OUT / "terrain"
    for f in sorted(td.glob("mid_*.c.jpg")):
        _, a, b = f.name.split(".")[0].split("_")
        ix = int(a[1:]) * (-1 if a[0] == "m" else 1); iz = int(b[1:]) * (-1 if b[0] == "m" else 1)
        bx0, bz0, bx1, bz1 = block_bounds(MID_BLOCK, ix, iz)
        if bx1 < x0 or bx0 > x1 or bz1 < z0 or bz0 > z1:
            continue
        im = Image.open(f).convert("RGB").resize((int(MID_BLOCK * sc) + 1,) * 2)
        img.paste(im, (int((bx0 - x0) * sc), int((bz0 - z0) * sc)))
    img = Image.eval(img, lambda v: int(v * 0.7))
    d = ImageDraw.Draw(img)
    P = lambda x, z: ((x - x0) * sc, (z - z0) * sc)
    d.line([P(x, z) for x, z in zip(X[::10], Z[::10])], fill=(255, 255, 255), width=2)
    prio = ["jump", "unmatched", "pass_split", "offset", "spike", "dem_step", "kink", "cross_slope", "grade"]
    for r in bins:
        fl = [f for f in prio if f in r["flags"]]
        if not fl:
            continue
        m = (D >= r["km"] * 1000) & (D < r["km"] * 1000 + BIN)
        d.line([P(x, z) for x, z in zip(X[m][::5], Z[m][::5])], fill=FLAG_COL[fl[0]], width=6)
    for km in range(0, int(D[-1] / 1000) + 1, 5):
        i = min(len(D) - 1, int(km * 1000 / c["ds"]))
        x, z = P(X[i], Z[i]); d.ellipse([x - 4, z - 4, x + 4, z + 4], fill=(0, 0, 0)); d.text((x + 6, z - 6), str(km), fill=(255, 255, 255))
    yy = 10
    for k, v in FLAG_COL.items():
        d.rectangle([10, yy, 24, yy + 10], fill=v); d.text((30, yy - 1), k, fill=(255, 255, 255)); yy += 16
    save_jpeg(img, QA / "track_overview.jpg", 82)


def draw_profile(D, Y, a_dev, g_line, g_dev, cs3, off, seg, bins):
    W, rows = 2400, 4
    km_total = D[-1] / 1000
    # two halves stacked to keep it legible
    halves = [(0, 50), (50, math.ceil(km_total))]
    H1 = 520
    img = Image.new("RGB", (W, H1 * len(halves)), (255, 255, 255))
    d = ImageDraw.Draw(img)
    for hi, (ka, kb) in enumerate(halves):
        oy = hi * H1
        m = (D >= ka * 1000) & (D <= kb * 1000)
        XP = lambda dd: 40 + (dd / 1000 - ka) / (kb - ka) * (W - 60)
        # elevation panel 0..800 m
        def pan(y0, h, vals, lo, hi_, col, step=4):
            pts = [(XP(dd), oy + y0 + h - (np.clip(v, lo, hi_) - lo) / (hi_ - lo) * h) for dd, v in zip(D[m][::step], vals[m][::step])]
            d.line(pts, fill=col, width=1)
        d.rectangle([40, oy + 10, W - 20, oy + 210], outline=(180, 180, 180))
        for e in range(0, 801, 100):
            yy = oy + 210 - e / 800 * 200; d.line([40, yy, W - 20, yy], fill=(235, 235, 235)); d.text((5, yy - 5), str(e), fill=(0, 0, 0))
        pan(10, 200, a_dev - 57, 0, 800, (180, 180, 255))
        pan(10, 200, Y, 0, 800, (0, 0, 0), step=2)
        # grade panel -40..40
        d.rectangle([40, oy + 220, W - 20, oy + 340], outline=(180, 180, 180))
        d.line([40, oy + 280, W - 20, oy + 280], fill=(220, 220, 220))
        pan(220, 120, g_dev, -40, 40, (0, 150, 255))
        pan(220, 120, g_line, -40, 40, (200, 0, 0))
        # cross-slope 0..100 and offset 0..30
        d.rectangle([40, oy + 350, W - 20, oy + 420], outline=(180, 180, 180))
        pan(350, 70, np.abs(cs3), 0, 100, (0, 160, 0))
        d.rectangle([40, oy + 430, W - 20, oy + 500], outline=(180, 180, 180))
        pan(430, 70, off, 0, 30, (255, 120, 0))
        um = (seg < 0) & m
        for dd in D[um][::3]:
            d.line([XP(dd), oy + 495, XP(dd), oy + 500], fill=(255, 0, 255))
        for km in range(ka, kb + 1):
            d.line([XP(km * 1000), oy + 500, XP(km * 1000), oy + 506], fill=(0, 0, 0))
            if km % 5 == 0:
                d.text((XP(km * 1000) - 6, oy + 506), str(km), fill=(0, 0, 0))
        d.text((50, oy + 12), "elevation: black final line, blue device altitude - 57 m (0-800 m)", fill=(0, 0, 0))
        d.text((50, oy + 222), "grade %: red final line (+-10 m), blue device grade_smooth (-40..40)", fill=(0, 0, 0))
        d.text((50, oy + 352), "natural cross-slope % at +-3 m (0..100)", fill=(0, 0, 0))
        d.text((50, oy + 432), "raw GPS to final line offset m (0..30); magenta ticks = unmatched", fill=(0, 0, 0))
    save_jpeg(img, QA / "track_profile.jpg", 85)


if __name__ == "__main__":
    main()
