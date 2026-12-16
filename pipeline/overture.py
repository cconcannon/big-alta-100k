"""Overture Maps fetcher with a fixed 0.1-degree cell cache (data/cache/overture)."""
import os, math, time, urllib.parse
from pathlib import Path
import pyarrow as pa, pyarrow.parquet as pq, pyarrow.dataset as ds, pyarrow.compute as pc, pyarrow.fs as pafs
from common import CACHE, log

RELEASE = "2026-12-16.0"
OVC = CACHE / "overture"
OVC.mkdir(parents=True, exist_ok=True)

COLUMNS = {
    "transportation/segment": ["id", "names", "subtype", "class", "subclass", "road_surface", "road_flags", "level_rules", "width_rules", "geometry", "bbox"],
    "buildings/building": ["id", "names", "height", "num_floors", "class", "subtype", "roof_shape", "roof_color", "facade_color", "roof_material", "geometry", "bbox", "is_underground", "min_height"],
    "buildings/building_part": ["id", "building_id", "height", "min_height", "num_floors", "roof_shape", "roof_color", "facade_color", "geometry", "bbox"],
    "base/water": ["id", "names", "subtype", "class", "is_salt", "level", "geometry", "bbox"],
    "base/infrastructure": ["id", "names", "subtype", "class", "height", "level", "surface", "geometry", "bbox"],
    "base/land_cover": ["id", "subtype", "geometry", "bbox"],
    "base/land_use": ["id", "names", "subtype", "class", "geometry", "bbox"],
    "base/land": ["id", "subtype", "class", "geometry", "bbox"],
    "places/place": ["id", "names", "categories", "geometry", "bbox"],
}

_fs = None


def fs():
    global _fs
    if _fs is None:
        p = urllib.parse.urlparse(os.environ["HTTPS_PROXY"])
        po = {"scheme": p.scheme, "host": p.hostname, "port": p.port}
        if p.username:
            po |= {"username": urllib.parse.unquote(p.username), "password": urllib.parse.unquote(p.password or "")}
        _fs = pafs.S3FileSystem(anonymous=True, region="us-west-2", proxy_options=po, connect_timeout=20, request_timeout=120)
    return _fs


def _cell_ids(w, s, e, n, step=0.1):
    out = []
    for i in range(math.floor(w / step + 1e-9), math.ceil(e / step - 1e-9)):
        for j in range(math.floor(s / step + 1e-9), math.ceil(n / step - 1e-9)):
            out.append((i, j))
    return out


def fetch_cell(theme, i, j, step=0.1):
    t, ty = theme.split("/")
    path = OVC / f"{t}_{ty}_{i}_{j}.parquet"
    if path.exists():
        return pq.read_table(path)
    W, S, E, N = i * step, j * step, (i + 1) * step, (j + 1) * step
    d = ds.dataset(f"overturemaps-us-west-2/release/{RELEASE}/theme={t}/type={ty}/", filesystem=fs(), format="parquet")
    cols = [c for c in COLUMNS[theme] if c in d.schema.names]
    # assign each feature to the cell containing its bbox min corner -> no duplicates across cells
    f = (pc.field("bbox", "xmin") >= W) & (pc.field("bbox", "xmin") < E) & (pc.field("bbox", "ymin") >= S) & (pc.field("bbox", "ymin") < N)
    for attempt in range(5):
        try:
            t0 = time.time()
            tb = d.to_table(filter=f, columns=cols)
            break
        except Exception as ex:  # network hiccup
            log("overture retry", theme, i, j, ex)
            time.sleep(5 * (attempt + 1))
    else:
        raise RuntimeError(f"overture fetch failed {theme} {i} {j}")
    log(f"overture {theme} cell {i},{j}: {tb.num_rows} rows in {time.time()-t0:.0f}s")
    pq.write_table(tb, str(path) + ".tmp")
    os.replace(str(path) + ".tmp", path)
    return tb


def fetch(theme, w, s, e, n, pad=0.1):
    """All features of `theme` whose bbox intersects (w,s,e,n). Pads the cell search
    so features starting in neighbouring cells are found."""
    tabs = [fetch_cell(theme, i, j) for (i, j) in _cell_ids(w - pad, s - pad, e, n)]
    tabs = [t for t in tabs if t.num_rows]
    if not tabs:
        return []
    tb = pa.concat_tables(tabs, promote_options="permissive")
    bb = tb.column("bbox").to_pylist()
    rows = tb.to_pylist()
    return [r for r, b in zip(rows, bb) if b["xmax"] > w and b["xmin"] < e and b["ymax"] > s and b["ymin"] < n]


if __name__ == "__main__":
    import sys
    theme = sys.argv[1]
    w, s, e, n = map(float, sys.argv[2:6])
    print(len(fetch(theme, w, s, e, n)))
