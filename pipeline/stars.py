"""Bright-star catalogue (Yale BSC5, V <= 6.0) -> data/out/stars.json [[ra_deg, dec_deg, V, K], ...] (J2000)."""
import json, re
from common import SRC, OUT, write_json, log
from sources import download

URL = "https://raw.githubusercontent.com/brettonw/YaleBrightStarCatalog/master/bsc5-short.json"


def build_stars():
    p = download(URL, "bsc5-short.json")
    out = []
    for s in json.load(open(p)):
        try:
            v = float(s["V"])
        except (KeyError, ValueError):
            continue
        if v > 6.0:
            continue
        h, m, sec = [float(x) for x in re.findall(r"[\d.]+", s["RA"])]
        ra = (h + m / 60 + sec / 3600) * 15
        dd = [float(x) for x in re.findall(r"[\d.]+", s["Dec"])]
        dec = dd[0] + dd[1] / 60 + dd[2] / 3600
        if s["Dec"].strip().startswith("-"):
            dec = -dec
        k = float(s.get("K") or 6000)
        out.append([round(ra, 4), round(dec, 4), v, int(k)])
    write_json(OUT / "stars.json", out)
    log(f"stars.json: {len(out)} stars")


if __name__ == "__main__":
    build_stars()
