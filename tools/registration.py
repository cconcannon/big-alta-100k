"""Top-down registration check: rendered near-block colour (NAIP, ghost bridge inpainted)
+ course track + modelled bridge axis/towers/bents + Overture GGB centreline + ground-truth
tower centres. Writes verification/registration.jpg and prints offsets (metres).
usage: python3 tools/registration.py"""
import sys, json, math, subprocess
from pathlib import Path
ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "pipeline"))
import numpy as np
from PIL import Image, ImageDraw
from shapely import wkb
from common import ll_to_world, NEAR_BLOCK
from track import load_course
from overture import fetch
from terrain import to_world_geom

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
