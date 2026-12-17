"""Night lights derived from real geography: street lights sampled along Overture roads,
grouped per mid block -> data/out/terrain/mid_<ix>_<iz>.lights.json
({"n": count, "b64": base64 of little-endian Int16 quads [x*2, z*2 (block-centre relative), y*4, intensity | warmth<<8]})

Binary layout: Int16 quads [x, z, y, attr] per light (little endian)
  x, z: metres*2 relative to the block centre; y: metres*4 (absolute)
  attr: (intensity 0..255) | (warmth 0..255) << 8   (warmth 0 = 4000K LED, 255 = 2100K sodium)
"""
import math
import numpy as np
from PIL import Image
from shapely import wkb
from common import *
from overture import fetch
from terrain import to_world_geom, bbox_ll, TDIR
from sources import bilinear

SPACING = {"motorway": 38, "trunk": 40, "primary": 34, "secondary": 36, "tertiary": 40, "residential": 46,
           "unclassified": 60, "living_street": 50, "service": 70, "pedestrian": 40}
INTENS = {"motorway": 210, "trunk": 200, "primary": 190, "secondary": 170, "tertiary": 150, "residential": 120,
          "unclassified": 90, "living_street": 110, "service": 80, "pedestrian": 110}
SKIP_NAMES = ("Golden Gate Bridge",)  # modelled explicitly
BRIDGE_DECKS = {"San Francisco-Oakland Bay Bridge": 58.0, "Bay Bridge": 58.0, "Richmond-San Rafael Bridge": 40.0, "Richmond–San Rafael Bridge": 40.0}
# Parkland with no street lighting (Marin Headlands, Presidio trails, Mt Tam etc.) is handled implicitly: few roads.
DARK_ZONES = [  # world-frame boxes where Overture roads exist but are unlit at night (x0, z0, x1, z1)
    (-8000, 8000, 5400, 13800),   # Marin Headlands (Conzelman, Bunker Rd, Fort Cronkhite: very sparse lighting)
]


def build_lights(ix, iz, force=False):
    name = block_name("mid", ix, iz)
    fp = TDIR / f"{name}.lights.json"
    old = TDIR / f"{name}.lights.bin"
    if old.exists() and not fp.exists() and not force:   # migrate earlier binary output (byte-identical payload)
        raw = old.read_bytes(); write_lights(fp, raw); old.unlink()
        if not raw: (CACHE / "lights_empty").mkdir(parents=True, exist_ok=True); (CACHE / "lights_empty" / name).write_text("0")
        return
    empty = CACHE / "lights_empty" / name   # marker: block has no lights (no output file is written)
    if (fp.exists() or empty.exists()) and not force:
        return
    x0, z0, x1, z1 = block_bounds(MID_BLOCK, ix, iz)
    cx, cz = (x0 + x1) / 2, (z0 + z1) / 2
    H = np.asarray(Image.open(TDIR / f"{name}.h.png")).astype(np.float32) / H_SCALE + H_OFFSET
    res = MID_BLOCK / (MID_HRES - 1)
    segs = fetch("transportation/segment", *bbox_ll(x0, z0, x1, z1, 0))
    rng = np.random.default_rng(abs(ix * 7919 + iz * 104729))
    out = []
    for s in segs:
        if s["subtype"] != "road":
            continue
        cls = s["class"]
        if cls not in SPACING:
            continue
        nm = (s.get("names") or {}).get("primary") or ""
        if any(k in nm for k in SKIP_NAMES):
            continue
        g = to_world_geom(wkb.loads(s["geometry"]))
        L = g.length
        sp = SPACING[cls]
        if L < sp * 0.5:
            continue
        flags = s.get("road_flags") or []
        bridge = any("is_bridge" in (r.get("values") or []) for r in flags)
        tunnel = any("is_tunnel" in (r.get("values") or []) for r in flags)
        if tunnel:
            continue
        ts = np.arange(rng.uniform(0, sp), L, sp)
        for t in ts:
            p = g.interpolate(t)
            if not (x0 <= p.x < x1 and z0 <= p.y < z1):
                continue
            if any(a <= p.x < c and b <= p.y < d for a, b, c, d in DARK_ZONES) and rng.random() < 0.9:
                continue
            ground = float(bilinear(H, np.array([(p.x - x0) / res]), np.array([(p.y - z0) / res]))[0])
            y = ground + 7.0
            if bridge:
                deck = next((v for k, v in BRIDGE_DECKS.items() if k in nm), None)
                if deck is not None:
                    y = deck + 8
                elif ground < 1:
                    y = 10
            warm = 255 if rng.random() < 0.28 else int(rng.uniform(0, 60))
            inten = int(np.clip(INTENS[cls] * rng.uniform(0.7, 1.15), 20, 255))
            out.append((round((p.x - cx) * 2), round((p.y - cz) * 2), round(y * 4), inten | (warm << 8)))
    arr = np.array(out, np.int32).reshape(-1, 4) if out else np.zeros((0, 4), np.int32)
    attr = arr[:, 3].astype(np.uint16).view(np.int16)
    a16 = np.stack([arr[:, 0], arr[:, 1], arr[:, 2]], 1).astype(np.int16)
    a16 = np.concatenate([a16, attr[:, None]], 1)
    write_lights(fp, a16.astype("<i2").tobytes())
    if not len(a16): empty.parent.mkdir(parents=True, exist_ok=True); empty.write_text("0")
    log(f"lights {name}: {len(a16)} lights ({(fp.stat().st_size if fp.exists() else 0)/1e6:.2f} MB)")


def write_lights(fp, raw):
    """JSON + base64 container (the artifact host only serves a fixed set of file types; no .bin)."""
    import base64
    n = len(raw) // 8
    if n == 0:
        if fp.exists(): fp.unlink()
        return
    write_json(fp, {"n": n, "b64": base64.b64encode(raw).decode("ascii")})
