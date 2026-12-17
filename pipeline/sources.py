"""Raster sources: DEMs (1 m lidar, 10 m seamless, Terrarium), NAIP, Sentinel-2, WorldCover, canopy height.
Everything is cached under data/cache. All readers return arrays on a world-frame grid:
grid(x0, z0, x1, z1, nx, nz) -> pixel centres at x0 + (i+0.5)*dx, z0 + (j+0.5)*dz, row j = z (south-ward)."""
import io, math, os, time, json, hashlib
from pathlib import Path
import numpy as np
import requests
import rasterio
from rasterio.warp import reproject, Resampling
from rasterio.transform import from_bounds
from rasterio.crs import CRS
from PIL import Image
from common import CACHE, SRC, E0, N0, log

UTM = CRS.from_epsg(26910)
SESSION = requests.Session()


def http_get(url, path=None, timeout=120, tries=6):
    if path and Path(path).exists():
        return Path(path).read_bytes()
    for k in range(tries):
        try:
            r = SESSION.get(url, timeout=timeout)
            if r.status_code == 404:
                return None
            r.raise_for_status()
            data = r.content
            if path:
                Path(path).parent.mkdir(parents=True, exist_ok=True)
                part = f"{path}.{os.getpid()}.part"   # per-process temp name: parallel builds share this cache
                Path(part).write_bytes(data)
                os.replace(part, path)
            return data
        except Exception as ex:
            wait = 5 * (k + 1)
            log(f"GET failed ({ex.__class__.__name__}: {str(ex)[:80]}), retry in {wait}s: {url[:100]}")
            time.sleep(wait)
    raise RuntimeError("download failed: " + url)


def download(url, name):
    """Download a whole file once into data/cache/src."""
    p = SRC / name
    if not p.exists():
        log("downloading", url)
        with SESSION.get(url, stream=True, timeout=300) as r:
            if r.status_code == 404:
                return None
            r.raise_for_status()
            part = f"{p}.{os.getpid()}.part"   # per-process temp name: parallel builds share this cache
            with open(part, "wb") as f:
                for chunk in r.iter_content(1 << 20):
                    f.write(chunk)
        os.replace(part, p)
    return p


def world_transform(x0, z0, x1, z1, nx, nz):
    # world z grows south; UTM north = N0 - z. Top row (row 0) is z0 (northernmost).
    return from_bounds(x0 + E0, N0 - z1, x1 + E0, N0 - z0, nx, nz)


def warp_to_grid(src_path, x0, z0, x1, z1, nx, nz, band=1, resampling=Resampling.bilinear, dtype=np.float32, nodata=None):
    dst = np.full((nz, nx), np.nan if np.issubdtype(dtype, np.floating) else 0, dtype=dtype)
    with rasterio.open(src_path) as s:
        src_nodata = s.nodata if nodata is None else nodata
        reproject(source=rasterio.band(s, band), destination=dst, src_transform=s.transform, src_crs=s.crs,
                  src_nodata=src_nodata, dst_transform=world_transform(x0, z0, x1, z1, nx, nz), dst_crs=UTM,
                  dst_nodata=np.nan if np.issubdtype(dtype, np.floating) else 0, resampling=resampling)
    return dst

# ---------------------------------------------------------------- elevation
# 1 m bare-earth lidar projects, in priority order. Tiles are 10 km UTM cells named x{E//10000}y{N//10000+1}.
LIDAR_PROJECTS = [
    ("CA_NoCal_Wildfires_B5b_QL1_2018", "USGS_1m_{t}_CA_NoCal_Wildfires_B5b_QL1_2018.tif"),  # all of southern Marin
    ("CA_SanFrancisco_B23", "USGS_1M_10_{t}_CA_SanFrancisco_B23.tif"),                      # SF + Golden Gate Bridge corridor
]
LIDAR_BASE = "https://prd-tnm.s3.amazonaws.com/StagedProducts/Elevation/1m/Projects/{p}/TIFF/{f}"


def lidar_paths(x0, z0, x1, z1, fetch=True):
    """Lidar tiles touching the world box, by priority (missing tiles are skipped and remembered).
    fetch=False: only tiles already in the cache (no downloads)."""
    E0_, E1_ = x0 + E0, x1 + E0
    Ns, Nn = N0 - z1, N0 - z0
    neg = SRC / "lidar_missing.json"
    missing = set(json.loads(neg.read_text())) if neg.exists() else set()
    out = []
    for proj, pat in LIDAR_PROJECTS:
        for tx in range(int(E0_ // 10000), int(E1_ // 10000) + 1):
            for ty in range(int(Ns // 10000) + 1, int(Nn // 10000) + 2):
                f = pat.format(t=f"x{tx}y{ty}")
                if f in missing:
                    continue
                if not fetch:
                    if (SRC / f).exists():
                        out.append(SRC / f)
                    continue
                p = download(LIDAR_BASE.format(p=proj, f=f), f)
                if p is None:
                    missing.add(f)
                    neg.write_text(json.dumps(sorted(missing)))
                    continue
                out.append(p)
    return out


def dem10_paths():
    out = []
    for t in ["n38w123", "n39w123"]:  # course lies within lon -123..-122; far field uses Terrarium
        p = download(f"https://prd-tnm.s3.amazonaws.com/StagedProducts/Elevation/13/TIFF/current/{t}/USGS_13_{t}.tif", f"USGS_13_{t}.tif")
        if p:
            out.append(p)
    return out


def _bounds_world(path):
    from rasterio.warp import transform_bounds
    with rasterio.open(path) as s:
        l, b, r, t = transform_bounds(s.crs, UTM, *s.bounds)
    return l - E0, N0 - t, r - E0, N0 - b


def dem_grid(x0, z0, x1, z1, nx, nz, use_lidar=True, return_mask=False, lidar_fetch=True):
    """Best-available bare-earth elevation on a world grid (pixel centres).
    1 m lidar (if present) over 10 m seamless DEM, with a feathered blend at the lidar edge."""
    h = np.full((nz, nx), np.nan, np.float32)
    for p in dem10_paths():
        bx0, bz0, bx1, bz1 = _bounds_world(p)
        if bx1 < x0 or bx0 > x1 or bz1 < z0 or bz0 > z1:
            continue
        a = warp_to_grid(p, x0, z0, x1, z1, nx, nz, resampling=Resampling.cubic)
        h = np.where(np.isnan(h), a, h)
    ok = np.zeros(h.shape, bool)
    if use_lidar:
        lid = np.full_like(h, np.nan)
        res = (x1 - x0) / nx
        for p in lidar_paths(x0, z0, x1, z1, fetch=lidar_fetch):
            bx0, bz0, bx1, bz1 = _bounds_world(p)
            if bx1 < x0 or bx0 > x1 or bz1 < z0 or bz0 > z1:
                continue
            a = warp_to_grid(p, x0, z0, x1, z1, nx, nz, resampling=Resampling.average if res > 1.5 else Resampling.bilinear)
            a[a < -50] = np.nan
            lid = np.where(np.isnan(lid), a, lid)
        if (~np.isnan(lid)).any():
            ok = ~np.isnan(lid)
            # feather: distance (in px) from the no-lidar region, blend over ~60 m
            from scipy.ndimage import distance_transform_edt
            res = (x1 - x0) / nx
            # only feather against 10 m *land*; lidar voids over water need no blending
            far = ok | (np.nan_to_num(h, nan=0) < 1.5)
            # NB distance_transform_edt of an array with no zeros measures from a virtual zero just
            # outside the top-left corner: a fully covered grid must get weight 1 everywhere
            d = distance_transform_edt(far) * res if (~far).any() else np.full(h.shape, 1e9)
            w = np.clip(d / 60.0, 0, 1)
            base = np.where(np.isnan(h), lid, h)
            h = np.where(ok, base * (1 - w) + np.nan_to_num(lid) * w, h)
    return (h, ok) if return_mask else h


# ---------------------------------------------------------------- terrarium (far field)
def terrarium_tile(z, x, y):
    p = CACHE / "terrarium" / f"{z}_{x}_{y}.png"
    data = http_get(f"https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png", p)
    a = np.asarray(Image.open(io.BytesIO(data)).convert("RGB")).astype(np.float64)
    return (a[..., 0] * 256 + a[..., 1] + a[..., 2] / 256 - 32768).astype(np.float32)


def terrarium_grid(x0, z0, x1, z1, nx, nz, zoom=11):
    """Resample Terrarium web-mercator tiles onto a world grid."""
    from common import world_to_ll
    xs = x0 + (np.arange(nx) + 0.5) * (x1 - x0) / nx
    zs = z0 + (np.arange(nz) + 0.5) * (z1 - z0) / nz
    X, Z = np.meshgrid(xs, zs)
    lat, lon = world_to_ll(X, Z)
    n = 2 ** zoom
    fx = (lon + 180) / 360 * n
    fy = (1 - np.log(np.tan(np.radians(lat)) + 1 / np.cos(np.radians(lat))) / np.pi) / 2 * n
    out = np.zeros((nz, nx), np.float32)
    tx0, tx1 = int(fx.min()), int(fx.max()); ty0, ty1 = int(fy.min()), int(fy.max())
    mosaic = np.zeros(((ty1 - ty0 + 1) * 256, (tx1 - tx0 + 1) * 256), np.float32)
    for ty in range(ty0, ty1 + 1):
        for tx in range(tx0, tx1 + 1):
            mosaic[(ty - ty0) * 256:(ty - ty0 + 1) * 256, (tx - tx0) * 256:(tx - tx0 + 1) * 256] = terrarium_tile(zoom, tx, ty)
    px = (fx - tx0) * 256 - 0.5; py = (fy - ty0) * 256 - 0.5
    return bilinear(mosaic, px, py)


def bilinear(img, px, py):
    h, w = img.shape[:2]
    px = np.clip(px, 0, w - 1.001); py = np.clip(py, 0, h - 1.001)
    i0 = np.floor(px).astype(int); j0 = np.floor(py).astype(int)
    fx = px - i0; fy = py - j0
    if img.ndim == 3:
        fx = fx[..., None]; fy = fy[..., None]
    return (img[j0, i0] * (1 - fx) * (1 - fy) + img[j0, i0 + 1] * fx * (1 - fy) + img[j0 + 1, i0] * (1 - fx) * fy + img[j0 + 1, i0 + 1] * fx * fy)


# ---------------------------------------------------------------- NAIP
NAIP_URL = "https://imagery.nationalmap.gov/arcgis/rest/services/USGSNAIPPlus/ImageServer/exportImage"


def naip_grid(x0, z0, x1, z1, nx, nz):
    """NAIP RGB (uint8) exactly on the world grid (requested in UTM 10N)."""
    key = f"{x0:.0f}_{z0:.0f}_{x1:.0f}_{z1:.0f}_{nx}x{nz}"
    p = CACHE / "naip" / f"naip_{key}.jpg"
    if not p.exists():
        E_w, E_e = x0 + E0, x1 + E0
        N_s, N_n = N0 - z1, N0 - z0
        url = f"{NAIP_URL}?bbox={E_w},{N_s},{E_e},{N_n}&bboxSR=26910&imageSR=26910&size={nx},{nz}&format=jpg&f=image&interpolation=RSP_BilinearInterpolation"
        for k in range(8):
            try:
                log("NAIP request", key)
                r = SESSION.get(url, timeout=180)
                if r.status_code == 200 and r.headers.get("content-type", "").startswith("image"):
                    p.parent.mkdir(parents=True, exist_ok=True)
                    part = f"{p}.{os.getpid()}.part"
                    Path(part).write_bytes(r.content)
                    os.replace(part, p)
                    break
                log("NAIP status", r.status_code, r.text[:120])
            except Exception as ex:
                log("NAIP error", ex.__class__.__name__)
            time.sleep(10 * (k + 1))
        else:
            raise RuntimeError("NAIP failed " + key)
        time.sleep(1.0)  # be gentle
    im = Image.open(p).convert("RGB")
    assert im.size == (nx, nz), im.size
    return np.asarray(im)


# ---------------------------------------------------------------- Sentinel-2
S2_SCENES = {  # MGRS tile -> scene id (race week, low cloud)
    "10SEG": "S2C_10SEG_20260324_0_L2A",
    "10SEH": "S2C_10SEH_20260324_0_L2A",  # same pass, 0.001% cloud
}
S2_BASE = "https://sentinel-cogs.s3.us-west-2.amazonaws.com/sentinel-s2-l2a-cogs/10/S/{sq}/{y}/{m}/{scene}/{band}.tif"


def s2_path(tile, band):
    scene = S2_SCENES.get(tile)
    if not scene:
        return None
    sq = tile[3:]
    y, m = int(scene.split("_")[2][:4]), int(scene.split("_")[2][4:6])
    url = S2_BASE.format(sq=sq, y=y, m=m, scene=scene, band=band)
    name = f"{scene.rsplit('_',2)[0]}_{band}.tif".replace("S2C_10SEG_20260324", "S2C_10SEG_20260324")
    return download(url, f"{scene[:4]}{tile}_{scene.split('_')[2]}_{band}.tif")


def s2_grid(x0, z0, x1, z1, nx, nz, bands=("TCI",)):
    """Sentinel-2 bands on the world grid; TCI returns HxWx3 uint8-valued float, others reflectance*1e4."""
    out = {}
    for b in bands:
        acc = None
        for tile in S2_SCENES:
            p = s2_path(tile, b)
            if p is None:
                continue
            if b == "TCI":
                a = np.stack([warp_to_grid(p, x0, z0, x1, z1, nx, nz, band=k, resampling=Resampling.bilinear, nodata=0) for k in (1, 2, 3)], -1)
                valid = ~np.isnan(a[..., 0])
            else:
                a = warp_to_grid(p, x0, z0, x1, z1, nx, nz, resampling=Resampling.bilinear, nodata=0)
                valid = ~np.isnan(a)
            if acc is None:
                acc = a
            else:
                m = np.isnan(acc[..., 0] if acc.ndim == 3 else acc) & valid
                acc[m] = a[m]
        out[b] = acc
    return out


# ---------------------------------------------------------------- WorldCover
def worldcover_grid(x0, z0, x1, z1, nx, nz):
    out = np.zeros((nz, nx), np.uint8)
    for t in ["N36W123"]:  # 3x3 degree tile covers lat 36-39
        p = download(f"https://esa-worldcover.s3.eu-central-1.amazonaws.com/v200/2021/map/ESA_WorldCover_10m_2021_v200_{t}_Map.tif", f"ESA_WorldCover_10m_2021_v200_{t}_Map.tif")
        if p is None:
            continue
        a = warp_to_grid(p, x0, z0, x1, z1, nx, nz, resampling=Resampling.nearest, dtype=np.uint8, nodata=0)
        out = np.where(out == 0, a, out)
    return out


# ---------------------------------------------------------------- canopy height (Meta/WRI 1 m)
CHM_BASE = "https://dataforgood-fb-data.s3.amazonaws.com/forests/v1/alsgedi_global_v6_float/chm/"


def quadkey(tx, ty, z):
    q = ""
    for i in range(z, 0, -1):
        d = 0; m = 1 << (i - 1)
        if tx & m: d += 1
        if ty & m: d += 2
        q += str(d)
    return q


def chm_grid(x0, z0, x1, z1, nx, nz):
    """Canopy height (m) on the world grid. Tiles are zoom-9 quadkeys in EPSG:3857."""
    from common import world_to_ll
    lat0, lon0 = world_to_ll(x0, z1); lat1, lon1 = world_to_ll(x1, z0)
    lats = [lat0, lat1]; lons = [lon0, lon1]
    z = 9; n = 2 ** z
    def tile(lat, lon):
        fx = (lon + 180) / 360 * n
        fy = (1 - math.log(math.tan(math.radians(lat)) + 1 / math.cos(math.radians(lat))) / math.pi) / 2 * n
        return int(fx), int(fy)
    xs = sorted({tile(la, lo)[0] for la in lats for lo in lons}); ys = sorted({tile(la, lo)[1] for la in lats for lo in lons})
    out = np.full((nz, nx), np.nan, np.float32)
    for tx in range(xs[0], xs[-1] + 1):
        for ty in range(ys[0], ys[-1] + 1):
            qk = quadkey(tx, ty, z)
            p = download(CHM_BASE + qk + ".tif", f"chm_{qk}.tif")
            if p is None:
                continue
            a = warp_to_grid(p, x0, z0, x1, z1, nx, nz, resampling=Resampling.bilinear, nodata=255 if False else None)
            out = np.where(np.isnan(out), a, out)
    return out
