"""Shared constants and helpers for the Big Alta 100K data pipeline.

World frame (shared by pipeline and runtime, for the whole course):
  UTM zone 10N (EPSG:26910) metres relative to E0=540000, N0=4200000.
  three.js coords: x = E - E0, y = elevation (m, NAVD88 ~ MSL), z = -(N - N0).
"""
import json, os, math
from pathlib import Path
import numpy as np
from pyproj import Transformer

ROOT = Path(__file__).resolve().parent.parent
CACHE = ROOT / "data" / "cache"
SRC = CACHE / "src"
OUT = ROOT / "data" / "out"          # pipeline output, copied into dist/data by `npm run build`
RAW = ROOT / "data" / "raw"
for p in (CACHE, SRC, OUT):
    p.mkdir(parents=True, exist_ok=True)

E0, N0 = 540000.0, 4200000.0
RACE_T0_UTC = "2026-03-21T13:00:00Z"

_to_utm = Transformer.from_crs(4326, 26910, always_xy=True)
_to_ll = Transformer.from_crs(26910, 4326, always_xy=True)


def ll_to_world(lat, lon):
    E, N = _to_utm.transform(np.asarray(lon, float), np.asarray(lat, float))
    return E - E0, -(N - N0)


def world_to_ll(x, z):
    lon, lat = _to_ll.transform(np.asarray(x, float) + E0, N0 - np.asarray(z, float))
    return lat, lon


def world_to_EN(x, z):
    return np.asarray(x, float) + E0, N0 - np.asarray(z, float)


# ---- Global tile grids (world frame, x/z metres). Never change these: every
# segment build writes into the same grid so boundary tiles are identical.
NEAR_BLOCK = 2048.0      # near blocks: 2 m heights (1025^2), 1 m colour (2048^2)
NEAR_HRES = 1025
NEAR_CRES = 2048
MID_BLOCK = 16384.0      # mid blocks: 32 m heights (513^2), 8 m colour (2048^2)
MID_HRES = 513
MID_CRES = 2048
FAR_X0, FAR_Z0, FAR_SIZE = -81920.0, -81920.0, 163840.0   # one far block, 160 m heights, 80 m colour
FAR_HRES = 1025
FAR_CRES = 2048

# Height PNG encoding (16-bit grey): h = v / H_SCALE + H_OFFSET
H_SCALE = 40.0
H_OFFSET = -50.0


def enc_height(h):
    return np.clip(np.round((h - H_OFFSET) * H_SCALE), 0, 65535).astype(np.uint16)


def block_bounds(size, ix, iz):
    """x0, z0, x1, z1 of block (ix, iz) on a grid with the given size."""
    return ix * size, iz * size, (ix + 1) * size, (iz + 1) * size


def block_name(prefix, ix, iz):
    return f"{prefix}_{ix:+03d}_{iz:+03d}".replace("+", "p").replace("-", "m")


def write_json(path, obj, compact=True):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    with open(tmp, "w") as f:
        if compact:
            json.dump(obj, f, separators=(",", ":"), sort_keys=True)
        else:
            json.dump(obj, f, indent=1, sort_keys=True)
    os.replace(tmp, path)


def log(*a):
    print("[pipeline]", *a, flush=True)
