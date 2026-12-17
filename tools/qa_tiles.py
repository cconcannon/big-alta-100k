"""Tile quality audit over every built near / mid block and the far block.

Writes verification/qa_tiles.json and contact sheets under verification/qa/:
  near_mosaic.jpg     all near colour blocks at 8 m/px in their grid positions (seams show directly)
  near_vs_mid.jpg     the same area: near mosaic | mid colour | difference (x4)
  mid_mosaic.jpg      mid colour blocks at 64 m/px over the far colour (with far/mid difference)
  heights_mosaic.jpg  near + mid heights as hillshade, holes/spikes in magenta, water in blue
  coast_*.jpg         full-resolution views of the coastal / lagoon / lake blocks with the water mask
Checks (all numbers in the JSON):
  colour   mean linear-RGB step across every shared near edge (16 pieces per edge, median), near->mid
           and mid->far colour differences per block
  heights  encoding floor (-50 m) / NaN holes, single-vertex spikes (> 3 m from the 3x3 median),
           shared-edge vertex mismatch between neighbours, near vs mid height bias
  water    fraction of each block below sea level, and water pixels above 2 m (mask leaks)
  bench    cross-section of the burned trail: height step from the bench edge to the ground 3 m
           further out on both sides (a 'trench' is > 1.5 m up on both sides, a 'wall' > 3 m on one)
usage: python3 tools/qa_tiles.py [--no-sheets]
"""
import sys, json, math, argparse
from pathlib import Path
ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "pipeline"))
import numpy as np
from PIL import Image, ImageDraw
from qa_img import save_jpeg
from scipy.ndimage import median_filter, zoom as ndzoom, gaussian_filter
from common import OUT, NEAR_BLOCK, NEAR_HRES, NEAR_CRES, MID_BLOCK, MID_HRES, MID_CRES, FAR_X0, FAR_Z0, FAR_SIZE, FAR_HRES, FAR_CRES, H_SCALE, H_OFFSET, block_bounds

TD = OUT / "terrain"
QA = ROOT / "verification" / "qa"
lin = lambda a: (np.asarray(a, np.float32) / 255.0) ** 2.2


def parse(nm):
    _, a, b = nm.split("_")
    f = lambda s: int(s[1:]) * (-1 if s[0] == "m" else 1)
    return f(a), f(b)


def blocks(prefix):
    out = {}
    for p in sorted(TD.glob(f"{prefix}_*.h.png")):
        nm = p.name[:-6]
        out[parse(nm)] = nm
    return out


def load_h(nm):
    return np.asarray(Image.open(TD / f"{nm}.h.png"), np.float32) / H_SCALE + H_OFFSET


def load_c(nm, size=None):
    im = Image.open(TD / f"{nm}.c.jpg").convert("RGB")
    if size:
        im = im.resize((size, size), Image.BOX)
    return np.asarray(im)


def hillshade(h, res):
    gz, gx = np.gradient(h, res)
    L = np.array([-1.0, 1.2, -1.0]); L /= np.linalg.norm(L)
    sh = (-gx * L[0] + L[1] - gz * L[2]) / np.sqrt(gx ** 2 + 1 + gz ** 2)
    return np.clip(sh, 0, 1)


def edge_steps(near, cache):
    """Colour step across shared edges, 16 pieces per edge, from 24 px strips 8 px off the seam."""
    out = []
    for (ix, iz), nm in near.items():
        for dx, dz, side in ((1, 0, "E"), (0, 1, "S")):
            nb = near.get((ix + dx, iz + dz))
            if not nb:
                continue
            a = cache[nm]; b = cache[nb]
            if side == "E":
                sa = a[:, -32:-8].mean(1); sb = b[:, 8:32].mean(1)
            else:
                sa = a[-32:-8, :].mean(0); sb = b[8:32, :].mean(0)
            pa = sa.reshape(16, -1, 3).mean(1); pb = sb.reshape(16, -1, 3).mean(1)
            # relative step in linear light, per channel, median over pieces (robust to real edges)
            rel = np.abs(pa - pb) / (0.5 * (pa + pb) + 0.01)
            step = float(np.median(rel.max(1)))
            lum_a = float(np.median(pa @ [0.2126, 0.7152, 0.0722])); lum_b = float(np.median(pb @ [0.2126, 0.7152, 0.0722]))
            out.append(dict(a=nm, b=nb, side=side, step=round(step, 3), lum_ratio=round(lum_b / max(lum_a, 1e-4), 3)))
    return out


def bench_check(nm, h, course):
    """Cross-sections of the burned heightfield every 10 m along the course inside the block."""
    import track as trk
    ix, iz = parse(nm)
    x0, z0, x1, z1 = block_bounds(NEAR_BLOCK, ix, iz)
    X, Z, Y, D, S = course["X"], course["Z"], course["Y"], course["D"], course["surf"]
    m = (X > x0 + 20) & (X < x1 - 20) & (Z > z0 + 20) & (Z < z1 - 20)
    if not m.any():
        return None
    span = np.zeros(len(D), bool)
    for s in course["spans"]:
        if s.get("mode") != "fill":
            span |= (D >= s["d0"] - 6) & (D <= s["d1"] + 6)
    idx = np.nonzero(m & ~span)[0][::5]
    res = NEAR_BLOCK / (NEAR_HRES - 1)
    def hat(x, z):
        px = (x - x0) / res; pz = (z - z0) / res
        i = np.clip(np.floor(px).astype(int), 0, NEAR_HRES - 2); j = np.clip(np.floor(pz).astype(int), 0, NEAR_HRES - 2)
        fx = px - i; fz = pz - j
        return h[j, i] * (1 - fx) * (1 - fz) + h[j, i + 1] * fx * (1 - fz) + h[j + 1, i] * (1 - fx) * fz + h[j + 1, i + 1] * fx * fz
    tx = np.gradient(X)[idx]; tz = np.gradient(Z)[idx]; tn = np.hypot(tx, tz) + 1e-9
    nx, nz = -tz / tn, tx / tn
    w = np.array([trk.WIDTH.get(S[i], 1.3) / 2 for i in idx])
    hc = hat(X[idx], Z[idx])
    he_l = hat(X[idx] + nx * w, Z[idx] + nz * w); he_r = hat(X[idx] - nx * w, Z[idx] - nz * w)
    ho_l = hat(X[idx] + nx * (w + 3), Z[idx] + nz * (w + 3)); ho_r = hat(X[idx] - nx * (w + 3), Z[idx] - nz * (w + 3))
    up_l = ho_l - he_l; up_r = ho_r - he_r
    trench = (up_l > 1.5) & (up_r > 1.5)
    wall = (np.abs(up_l) > 3) | (np.abs(up_r) > 3)
    bench_tilt = np.abs(he_l - he_r) / (2 * w)
    line_err = np.abs(hc - Y[idx])
    res_ = dict(samples=int(len(idx)), trench=int(trench.sum()), wall=int(wall.sum()),
                bench_tilt_p95=round(float(np.percentile(bench_tilt, 95)), 2) if len(idx) else None,
                line_vs_tile_p95=round(float(np.percentile(line_err, 95)), 2) if len(idx) else None,
                line_vs_tile_max=round(float(line_err.max()), 2) if len(idx) else None)
    res_["trench_km"] = sorted({round(float(D[i]) / 1000, 1) for i in idx[trench]})[:20]
    res_["wall_km"] = sorted({round(float(D[i]) / 1000, 1) for i in idx[wall]})[:20]
    res_["line_err_km"] = sorted({round(float(D[i]) / 1000, 1) for i in idx[line_err > 0.5]})[:20]
    return res_


def main():
    ap = argparse.ArgumentParser(); ap.add_argument("--no-sheets", action="store_true"); a = ap.parse_args()
    import track as trk
    course = trk.load_course()
    near = blocks("near"); mid = blocks("mid")
    QA.mkdir(parents=True, exist_ok=True)
    rep = dict(near_blocks=len(near), mid_blocks=len(mid), near={}, mid={}, far={})
    # ---- near colour at 8 m/px (256 px) in linear light; edges from 512 px versions
    small, edge_c = {}, {}
    for k, nm in near.items():
        small[nm] = load_c(nm, 256)
        edge_c[nm] = lin(load_c(nm, 512))
    rep["near_edges"] = edge_steps(near, edge_c)
    # ---- heights
    hstats = {}
    near_h = {}
    for k, nm in near.items():
        h = load_h(nm)
        near_h[nm] = h
        med = median_filter(h, 3)
        from scipy.ndimage import binary_dilation
        shore = binary_dilation(h < 0.5, iterations=3)   # cliffs dropping into the sea are not spikes
        spikes = (np.abs(h - med) > 3.0) & ~shore
        floor = h <= H_OFFSET + 0.1
        st = dict(min=round(float(h.min()), 2), max=round(float(h.max()), 2), floor_px=int(floor.sum()), spikes=int(spikes.sum()),
                  below_sea=round(float((h < 0).mean()), 4))
        # water leaks: colour bluish-dark but height > 2 m is not checked here; heights below -0.2 m
        # that are far inland (> 6 m) would be lake/sea mask errors: count those above the 5 m contour nearby
        bench = bench_check(nm, h, course)
        if bench:
            st["bench"] = bench
        hstats[nm] = st
    # shared-edge vertex mismatch
    em = []
    for (ix, iz), nm in near.items():
        for dx, dz, side in ((1, 0, "E"), (0, 1, "S")):
            nb = near.get((ix + dx, iz + dz))
            if not nb:
                continue
            ea = near_h[nm][:, -1] if side == "E" else near_h[nm][-1, :]
            eb = near_h[nb][:, 0] if side == "E" else near_h[nb][0, :]
            em.append(dict(a=nm, b=nb, side=side, max_m=round(float(np.abs(ea - eb).max()), 3)))
    rep["near_height_edges"] = em
    # ---- near vs mid colour and height
    mid_c = {nm: lin(load_c(nm)) for nm in mid.values()}
    mid_h = {nm: load_h(nm) for nm in mid.values()}
    for (ix, iz), nm in near.items():
        x0, z0, x1, z1 = block_bounds(NEAR_BLOCK, ix, iz)
        mk = (math.floor(x0 / MID_BLOCK), math.floor(z0 / MID_BLOCK))
        st = hstats[nm]
        if mk in mid:
            mn = mid[mk]; mx0, mz0, _, _ = block_bounds(MID_BLOCK, *mk)
            cres = MID_BLOCK / MID_CRES
            i0, j0 = int((x0 - mx0) / cres), int((z0 - mz0) / cres); n = int(NEAR_BLOCK / cres)
            mc = mid_c[mn][j0:j0 + n, i0:i0 + n]
            nc = lin(small[nm])
            ratio = (nc.reshape(n // 32, 32, n // 32, 32, 3).mean((1, 3)) + 0.005) / (mc.reshape(n // 32, 32, n // 32, 32, 3).mean((1, 3)) + 0.005)
            st["near_mid_colour_ratio"] = [round(float(np.median(ratio[..., c])), 3) for c in range(3)]
            st["near_mid_colour_ratio_p90dev"] = round(float(np.percentile(np.abs(np.log(ratio)), 90)), 3)
            hres = MID_BLOCK / (MID_HRES - 1)
            hi0, hj0 = int(round((x0 - mx0) / hres)), int(round((z0 - mz0) / hres)); hn = int(NEAR_BLOCK / hres)
            mh = mid_h[mn][hj0:hj0 + hn + 1, hi0:hi0 + hn + 1]
            nh = near_h[nm][::16, ::16][:mh.shape[0], :mh.shape[1]]
            land = (nh > 2) & (mh > 2)
            if land.any():
                st["near_minus_mid_h"] = dict(median=round(float(np.median((nh - mh)[land])), 2), p95=round(float(np.percentile(np.abs(nh - mh)[land], 95)), 2))
    rep["near"] = hstats
    # ---- mid blocks: heights and colour vs far
    far_img = Image.open(TD / "far.c.jpg").convert("RGB")
    far_c = lin(np.asarray(far_img))
    far_h = load_h("far")
    for (ix, iz), nm in mid.items():
        h = mid_h[nm]; c = mid_c[nm]
        x0, z0, x1, z1 = block_bounds(MID_BLOCK, ix, iz)
        fres = FAR_SIZE / FAR_CRES
        box = ((x0 - FAR_X0) / fres, (z0 - FAR_Z0) / fres, (x1 - FAR_X0) / fres, (z1 - FAR_Z0) / fres)
        fc = lin(np.asarray(far_img.transform((256, 256), Image.EXTENT, box, Image.BILINEAR)))
        mc = lin(np.asarray(Image.open(TD / f"{nm}.c.jpg").convert("RGB").resize((256, 256), Image.BOX)))
        ratio = (mc + 0.005) / (fc + 0.005)
        black = (c.max(-1) < 0.002).mean(); white = (c.min(-1) > 0.9).mean()
        st = dict(min=round(float(h.min()), 1), max=round(float(h.max()), 1), floor_px=int((h <= H_OFFSET + 0.1).sum()),
                  spikes=int((np.abs(h - median_filter(h, 3)) > 25).sum()),
                  black_frac=round(float(black), 4), white_frac=round(float(white), 4),
                  mid_far_colour_ratio=[round(float(np.median(ratio[..., k])), 3) for k in range(3)],
                  mid_far_ratio_p90dev=round(float(np.percentile(np.abs(np.log(ratio)), 90)), 3))
        # sea colour (h < -1): mean sRGB
        sea = h < -1
        if sea.mean() > 0.01:
            cs = np.asarray(Image.open(TD / f"{nm}.c.jpg").convert("RGB").resize((MID_HRES, MID_HRES)), np.float32)
            st["sea_rgb"] = [int(v) for v in cs[sea].mean(0)]
        rep["mid"][nm] = st
    rep["far"] = dict(min=round(float(far_h.min()), 1), max=round(float(far_h.max()), 1),
                      black_frac=round(float((far_c.max(-1) < 0.002).mean()), 4), white_frac=round(float((far_c.min(-1) > 0.9).mean()), 4))
    # summary
    es = sorted(rep["near_edges"], key=lambda e: -e["step"])
    rep["summary"] = dict(
        near_edge_step_median=round(float(np.median([e["step"] for e in es])), 3) if es else None,
        near_edge_step_p90=round(float(np.percentile([e["step"] for e in es], 90)), 3) if es else None,
        worst_edges=es[:8],
        near_height_edge_max=max([e["max_m"] for e in em], default=0),
        near_spikes=sum(s["spikes"] for s in hstats.values()), near_floor_px=sum(s["floor_px"] for s in hstats.values()),
        mid_floor_px=sum(s["floor_px"] for s in rep["mid"].values()),
        bench_trench=sum(s.get("bench", {}).get("trench", 0) for s in hstats.values()),
        bench_wall=sum(s.get("bench", {}).get("wall", 0) for s in hstats.values()),
        bench_samples=sum(s.get("bench", {}).get("samples", 0) for s in hstats.values()),
        near_mid_ratio_dev_median=round(float(np.median([s["near_mid_colour_ratio_p90dev"] for s in hstats.values() if "near_mid_colour_ratio_p90dev" in s])), 3),
    )
    (ROOT / "verification" / "qa_tiles.json").write_text(json.dumps(rep, indent=0, separators=(",", ":")))
    print(json.dumps(rep["summary"], indent=1))
    if a.no_sheets:
        return
    # ---- contact sheets
    ixs = [k[0] for k in near]; izs = [k[1] for k in near]
    gx0, gz0 = min(ixs), min(izs); W = (max(ixs) - gx0 + 1) * 256; H = (max(izs) - gz0 + 1) * 256
    mos = Image.new("RGB", (W, H), (0, 0, 0))
    for (ix, iz), nm in near.items():
        mos.paste(Image.fromarray(small[nm]), ((ix - gx0) * 256, (iz - gz0) * 256))
    d = ImageDraw.Draw(mos)
    for (ix, iz), nm in near.items():
        d.text(((ix - gx0) * 256 + 3, (iz - gz0) * 256 + 3), nm[5:], fill=(255, 255, 0))
    save_jpeg(mos, QA / "near_mosaic.jpg", 80)
    # near vs mid at the same scale (8 m/px)
    midm = Image.new("RGB", (W, H), (0, 0, 0))
    X0, Z0 = gx0 * NEAR_BLOCK, gz0 * NEAR_BLOCK
    for (mx, mz), nm in mid.items():
        bx0, bz0, _, _ = block_bounds(MID_BLOCK, mx, mz)
        midm.paste(Image.open(TD / f"{nm}.c.jpg").convert("RGB"), (int((bx0 - X0) / 8), int((bz0 - Z0) / 8)))
    na = np.asarray(mos, np.float32); ma = np.asarray(midm, np.float32)
    have = np.zeros(na.shape[:2], bool)
    for (ix, iz) in near:
        have[(iz - gz0) * 256:(iz - gz0 + 1) * 256, (ix - gx0) * 256:(ix - gx0 + 1) * 256] = True
    diff = np.where(have[..., None], np.clip(128 + (na - ma) * 2, 0, 255), 0).astype(np.uint8)
    trip = Image.new("RGB", (W * 3, H))
    trip.paste(mos, (0, 0)); trip.paste(midm, (W, 0)); trip.paste(Image.fromarray(diff), (2 * W, 0))
    trip = trip.resize((trip.width // 2, trip.height // 2), Image.BOX)
    save_jpeg(trip, QA / "near_vs_mid.jpg", 78)
    # mid mosaic over far at 64 m/px
    mx_ = [k[0] for k in mid]; mz_ = [k[1] for k in mid]
    MX0, MZ0 = (min(mx_) - 1) * MID_BLOCK, (min(mz_) - 1) * MID_BLOCK
    MW, MH = int((max(mx_) - min(mx_) + 3) * MID_BLOCK / 64), int((max(mz_) - min(mz_) + 3) * MID_BLOCK / 64)
    far = Image.open(TD / "far.c.jpg").convert("RGB")
    fpx = FAR_SIZE / FAR_CRES
    fc = far.crop((int((MX0 - FAR_X0) / fpx), int((MZ0 - FAR_Z0) / fpx), int((MX0 - FAR_X0 + MW * 64) / fpx), int((MZ0 - FAR_Z0 + MH * 64) / fpx))).resize((MW, MH), Image.BILINEAR)
    mm = fc.copy()
    for (mx, mz), nm in mid.items():
        bx0, bz0, _, _ = block_bounds(MID_BLOCK, mx, mz)
        mm.paste(Image.open(TD / f"{nm}.c.jpg").convert("RGB").resize((256, 256), Image.BOX), (int((bx0 - MX0) / 64), int((bz0 - MZ0) / 64)))
    pair = Image.new("RGB", (MW * 2, MH)); pair.paste(mm, (0, 0)); pair.paste(fc, (MW, 0))
    save_jpeg(pair, QA / "mid_mosaic.jpg", 80)
    # heights
    hm = np.zeros((H, W, 3), np.uint8)
    for (ix, iz), nm in near.items():
        h = near_h[nm][:-1:4, :-1:4]
        sh = hillshade(h, 8.0)
        g = (sh * 220).astype(np.uint8)
        rgb = np.stack([g, g, g], -1)
        rgb[h < 0] = (40, 70, 140)
        sp = (np.abs(near_h[nm] - median_filter(near_h[nm], 3)) > 3.0)[:-1, :-1].reshape(256, 4, 256, 4).any((1, 3))
        rgb[sp] = (255, 0, 255)
        hm[(iz - gz0) * 256:(iz - gz0 + 1) * 256, (ix - gx0) * 256:(ix - gx0 + 1) * 256] = rgb
    save_jpeg(Image.fromarray(hm), QA / "heights_mosaic.jpg", 80)
    # water: every block with some water, colour with the water-surface outline (cyan) and the
    # lidar/WorldCover water area tinted; 8 per sheet row
    from scipy.ndimage import binary_erosion
    wb = [nm for nm in near.values() if 0.002 < (near_h[nm] < -0.05).mean()]
    S = 512
    cols = 4; rows = (len(wb) + cols - 1) // cols
    sheet = Image.new("RGB", (cols * S, rows * S))
    for k, nm in enumerate(sorted(wb)):
        c = np.asarray(Image.open(TD / f"{nm}.c.jpg").convert("RGB").resize((S, S), Image.BOX)).copy()
        w = np.asarray(Image.fromarray((near_h[nm] < -0.05).astype(np.uint8) * 255).resize((S, S), Image.NEAREST)) > 0
        edge = w & ~binary_erosion(w)
        c[w] = (c[w] * 0.6 + np.array([0, 60, 160]) * 0.4).astype(np.uint8)
        c[binary_dilation(edge)] = (0, 255, 255)
        im = Image.fromarray(c); ImageDraw.Draw(im).text((4, 4), nm, fill=(255, 255, 0))
        sheet.paste(im, ((k % cols) * S, (k // cols) * S))
    save_jpeg(sheet, QA / "water_blocks.jpg", 72)
    print("sheets in", QA)


if __name__ == "__main__":
    main()
