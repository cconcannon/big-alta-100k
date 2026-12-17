"""Top-down registration check: rendered near-block colour (NAIP, ghost bridge inpainted)
+ course track + modelled bridge axis/towers/bents + Overture GGB centreline + ground-truth
tower centres. Writes verification/registration.jpg and prints offsets (metres).
usage: python3 tools/registration.py                 (Golden Gate Bridge check, segment 1)
       python3 tools/registration.py --sites         (course-wide sites -> verification/registration/*.jpg)
       python3 tools/registration.py --km 37.7 51.6  (ad-hoc crops -> verification/tmp/reg/)
       options: --size 300 (crop side, m)  --compare old_course.json (draw an older line in blue)"""
import sys, json, math, subprocess
from pathlib import Path
ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "pipeline"))
import argparse
import numpy as np
from PIL import Image, ImageDraw
from shapely import wkb
from common import ll_to_world, world_to_ll, NEAR_BLOCK
from track import load_course
from overture import fetch
from terrain import to_world_geom


def ggb():
    TRUTH = {"N": (37.82551, -122.47931), "S": (37.81402, -122.47799)}
    VIADUCT = (37.8304, -122.4802)
    # model geometry straight from the runtime code
    js = subprocess.run(["node", "-e", """
    import('%s/src/segments/seg01_bridge.js').then(m => { const F = m.bridgeFrame(); const P = s => { const p = F.P(s); return [p.x, p.z]; };
    console.log(JSON.stringify({ S: P(0), N: P(1280), anchorN: P(1623), end: P(1990), south: P(-720) })); });""" % ROOT],
        capture_output=True, text=True, cwd=ROOT)
    model = json.loads(js.stdout.strip().splitlines()[-1])

    # view window: x 4096..7168, z 10240..14336 (bridge north end, Horseshoe Bay, start)
    X0, Z0, X1, Z1 = 4096, 10752, 7168, 13824
    img = Image.new("RGB", (X1 - X0, Z1 - Z0))
    td = ROOT / "data/out/terrain"
    for f in td.glob("near_*.c.jpg"):
        n = f.name.split(".")[0].split("_")
        ix = int(n[1][1:]) * (1 if n[1][0] == "p" else -1); iz = int(n[2][1:]) * (1 if n[2][0] == "p" else -1)
        bx, bz = ix * NEAR_BLOCK, iz * NEAR_BLOCK
        if bx >= X1 or bx + NEAR_BLOCK <= X0 or bz >= Z1 or bz + NEAR_BLOCK <= Z0: continue
        im = Image.open(f).convert("RGB")
        img.paste(im.resize((int(NEAR_BLOCK), int(NEAR_BLOCK))), (int(bx - X0), int(bz - Z0)))
    img = Image.eval(img, lambda v: int(v * 0.8))
    d = ImageDraw.Draw(img)
    P = lambda x, z: (x - X0, z - Z0)

    # Overture GGB segments
    w, s, e, n = -122.49, 37.80, -122.47, 37.84
    ov = []
    for r in fetch("transportation/segment", w, s, e, n):
        nm = ((r.get("names") or {}).get("primary") or "")
        if "Golden Gate Bridge" in nm:
            g = to_world_geom(wkb.loads(r["geometry"]))
            xs, zs = g.xy
            pts = list(zip(xs, zs)); ov.append(pts)
            d.line([P(*p) for p in pts], fill=(255, 220, 0), width=3)
    # track
    c = load_course()
    k = c["D"] <= 10400
    d.line([P(x, z) for x, z in zip(c["X"][k][::2], c["Z"][k][::2])], fill=(255, 40, 40), width=4)
    # model axis + towers
    d.line([P(*model["south"]), P(*model["end"])], fill=(0, 230, 255), width=2)
    for key in ("S", "N"):
        x, z = model[key]; d.rectangle([P(x - 14, z - 8), P(x + 14, z + 8)], outline=(0, 230, 255), width=3)
    for key, (la, lo) in TRUTH.items():
        x, z = ll_to_world(la, lo); d.ellipse([P(x - 22, z - 22), P(x + 22, z + 22)], outline=(255, 255, 255), width=3)
    vx, vz = ll_to_world(*VIADUCT); d.ellipse([P(vx - 15, vz - 15), P(vx + 15, vz + 15)], outline=(255, 0, 255), width=3)

    out = {}
    for key, (la, lo) in TRUTH.items():
        x, z = ll_to_world(la, lo); out[f"tower_{key}_model_vs_truth_m"] = round(math.hypot(model[key][0] - x, model[key][1] - z), 2)
    # Overture centreline offset from the model axis (signed, + = east of axis)
    S = np.array(model["S"]); N = np.array(model["N"]); u = (N - S) / np.linalg.norm(N - S); wv = np.array([-u[1], u[0]])
    offs = [float(np.dot(np.array(p) - S, wv)) for pts in ov for p in pts if 0 < np.dot(np.array(p) - S, u) < 1280]
    out["overture_ggb_lines_offset_from_axis_m"] = [round(min(offs), 1), round(max(offs), 1)] if offs else None
    dd = np.hypot(c["X"] - vx, c["Z"] - vz); i = int(np.argmin(dd[:1000]))
    out["track_min_dist_to_viaduct_point_m"] = round(float(dd[i]), 1); out["track_km_at_viaduct"] = round(float(c["D"][i]) / 1000, 3)
    # along-axis position of that crossing (should be on the north approach viaduct, s = 1623..1990)
    out["viaduct_crossing_s_m"] = round(float(np.dot(np.array([c["X"][i], c["Z"][i]]) - S, u)), 1)
    img = img.resize((img.width // 2, img.height // 2), Image.LANCZOS)
    dr = ImageDraw.Draw(img)
    dr.text((10, 10), "red: course  cyan: modelled bridge axis/towers  white: ground-truth tower centres  yellow: Overture GGB  magenta: viaduct crossing", fill=(255, 255, 255))
    (ROOT / "verification").mkdir(exist_ok=True)
    img.convert("RGB").save(ROOT / "verification/registration.jpg", quality=85)
    print(json.dumps(out, indent=1))


# ---------------------------------------------------------------- course-wide NAIP registration crops
# (name, km) - every aid station, both beaches, the high point, forested switchbacks, road
# crossings, out-and-backs and the finish. Crops are centred on the course node at that km.
SITES = [
    ("k10.4_rodeo_beach", 10.35), ("k13.1_coastal_trail_road", 13.1), ("k16.9_coastal_steps", 16.9),
    ("k19.8_muir_beach_aid", 19.85), ("k21.2_dias_ridge_switchbacks", 21.2), ("k26.9_miwok_redwood_creek", 26.9),
    ("k31.6_dipsea_forest", 31.65), ("k33.5_dipsea_steps", 33.5), ("k35.9_stinson_beach_aid", 35.9),
    ("k37.5_matt_davis_switchbacks", 37.5), ("k43.7_pantoll_road_crossing", 43.73), ("k49.4_high_point", 49.37),
    ("k52.0_eldridge_grade_forest", 52.0), ("k57.4_lake_lagunitas_aid", 57.4), ("k61.2_azalea_hill_trail", 61.2),
    ("k62.5_azalea_hill_aid", 62.5), ("k73.2_white_hill_sfd_crossing", 73.2), ("k76.9_aid_out_and_back", 76.8),
    ("k84.7_big_rock_aid", 84.7), ("k94.4_queenstone", 94.4), ("k98.65_finish", 98.6),
]


def naip_crop(cx, cz, size, mpp=0.5):
    """NAIP exactly on a square world box (pixel aspect = ground aspect, so the ImageServer does not
    silently enlarge the box), snapped to a 2 m grid so crops cache across runs."""
    from sources import naip_grid
    x0 = math.floor((cx - size / 2) / 2) * 2; z0 = math.floor((cz - size / 2) / 2) * 2
    n = int(round(size / mpp))
    return naip_grid(x0, z0, x0 + size, z0 + size, n, n), x0, z0, mpp


HILLSHADE = False


def hillshade_crop(cx, cz, size, mpp=0.5):
    """1 m lidar bare-earth relief: local relief (height minus its 6 m blur) over a soft hillshade,
    so cut-and-fill trail benches and road cuts show up under canopy."""
    from sources import dem_grid
    from scipy.ndimage import gaussian_filter
    x0 = math.floor((cx - size / 2) / 2) * 2; z0 = math.floor((cz - size / 2) / 2) * 2
    n = int(round(size / mpp))
    h = np.nan_to_num(dem_grid(x0, z0, x0 + size, z0 + size, n, n), nan=0.0)
    gz, gx = np.gradient(h, mpp)
    L = np.array([-1.0, 1.0, -1.0]); L /= np.linalg.norm(L)
    sh = (-gx * L[0] + L[1] - gz * L[2]) / np.sqrt(gx ** 2 + 1 + gz ** 2)
    lrm = gaussian_filter(h, 0.7) - gaussian_filter(h, 4 / mpp)
    g = np.clip(128 + 25 * (sh - np.median(sh)) / (sh.std() + 1e-6) + lrm * 260, 0, 255).astype(np.uint8)
    return np.stack([g, g, g], -1), x0, z0, mpp


def site_crop(name, km, size, out_dir, old=None):
    from track import DEBUG
    c = load_course()
    i = int(np.clip(round(km * 1000 / c["ds"]), 0, c["n"] - 1))
    cx, cz = c["X"][i], c["Z"][i]
    im, x0, z0, mpp = (hillshade_crop if HILLSHADE else naip_crop)(cx, cz, size)
    img = Image.fromarray(im).convert("RGB")
    d = ImageDraw.Draw(img)
    P = lambda x, z: ((x - x0) / mpp, (z - z0) / mpp)
    near = np.hypot(c["X"] - cx, c["Z"] - cz) < size
    def poly(X, Z, m, col, w):
        idx = np.nonzero(m)[0]
        if not len(idx):
            return
        # split where the selection is discontinuous (other passes)
        br = np.nonzero(np.diff(idx) > 1)[0] + 1
        for part in np.split(idx, br):
            if len(part) > 1:
                d.line([P(X[k], Z[k]) for k in part], fill=col, width=w)
    if old is not None:
        poly(old[0], old[1], near, (60, 160, 255), 2)
    poly(c["X"], c["Z"], near, (255, 40, 40), 2)
    if DEBUG.exists():
        dbg = np.load(DEBUG)
        poly(dbg["px"], dbg["pz"], near, (255, 230, 0), 1)
    # km ticks every 100 m
    for k in np.nonzero(near)[0][::50]:
        x, y = P(c["X"][k], c["Z"][k]); d.ellipse([x - 3, y - 3, x + 3, y + 3], outline=(255, 255, 255))
        d.text((x + 5, y - 5), f"{c['D'][k] / 1000:.1f}", fill=(255, 255, 255))
    lat, lon = world_to_ll(cx, cz)
    d.rectangle([0, 0, img.width, 16], fill=(0, 0, 0))
    d.text((4, 2), f"{name}  km {km:.2f}  {lat:.5f},{lon:.5f}  {size:.0f} m  red final, yellow raw GPS" + (", blue previous" if old is not None else ""), fill=(255, 255, 255))
    out_dir.mkdir(parents=True, exist_ok=True)
    p = out_dir / f"{name}.jpg"
    img.save(p, quality=80)
    return p


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--sites", action="store_true")
    ap.add_argument("--km", nargs="*", type=float)
    ap.add_argument("--size", type=float, default=300)
    ap.add_argument("--compare")
    ap.add_argument("--hillshade", action="store_true", help="lidar hillshade instead of NAIP (names get an _hs suffix)")
    a = ap.parse_args()
    global HILLSHADE
    HILLSHADE = a.hillshade
    old = None
    if a.compare:
        oc = json.load(open(a.compare)); u = lambda v: np.cumsum(np.asarray(v, np.int64))
        old = (u(oc["x"]) / 10.0, u(oc["z"]) / 10.0)
    if a.sites:
        for nm, km in SITES:
            print(site_crop(nm, km, a.size, ROOT / "verification" / "registration", old))
    elif a.km:
        for km in a.km:
            print(site_crop(f"km{km:06.2f}" + ("_hs" if a.hillshade else ""), km, a.size, ROOT / "verification" / "tmp" / "reg", old))
    else:
        ggb()


if __name__ == "__main__":
    main()
