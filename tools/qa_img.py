"""Shared helper for QA tools: save a JPEG no larger than the repo's 300 kB limit."""
import io
from PIL import Image

MAX_BYTES = 300_000


def save_jpeg(img, path, quality=82, max_bytes=MAX_BYTES):
    """Lower quality first (down to 55), then shrink the image, until it fits."""
    img = img.convert("RGB")
    while True:
        for q in range(quality, 54, -6):
            buf = io.BytesIO()
            img.save(buf, "JPEG", quality=q, optimize=True)
            if buf.tell() <= max_bytes:
                with open(path, "wb") as f:
                    f.write(buf.getvalue())
                return q, img.size
        img = img.resize((int(img.width * 0.85), int(img.height * 0.85)), Image.LANCZOS)
