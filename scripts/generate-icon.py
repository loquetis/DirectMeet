#!/usr/bin/env python3
"""Generate a simple DirectMeet PNG icon without third-party imaging libraries."""
from __future__ import annotations

import struct
import zlib
from pathlib import Path


def chunk(tag: bytes, data: bytes) -> bytes:
    return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)


def write_png(path: Path, width: int, height: int, rgba_rows: list[bytes]) -> None:
    raw = b"".join(b"\x00" + row for row in rgba_rows)
    ihdr = struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)
    png = b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", zlib.compress(raw, 9)) + chunk(b"IEND", b"")
    path.write_bytes(png)


def lerp(a: int, b: int, t: float) -> int:
    return int(a + (b - a) * t)


def main() -> None:
    size = 1024
    rows: list[bytes] = []
    cx, cy = size / 2, size / 2
    for y in range(size):
        row = bytearray()
        for x in range(size):
            # Rounded-square background with a blue gradient.
            nx = (x + 0.5) / size
            ny = (y + 0.5) / size
            margin = 0.06
            radius = 0.18
            inside = True
            dx = min(nx - margin, 1 - margin - nx)
            dy = min(ny - margin, 1 - margin - ny)
            if dx < 0 or dy < 0:
                inside = False
            elif dx < radius and dy < radius:
                inside = (radius - dx) ** 2 + (radius - dy) ** 2 <= radius ** 2
            if not inside:
                row.extend((0, 0, 0, 0))
                continue
            t = (nx + ny) / 2
            r = lerp(18, 36, t)
            g = lerp(78, 140, t)
            b = lerp(196, 230, t)
            # Camera body
            px, py = x - cx, y - cy
            in_body = abs(px) < 250 and abs(py) < 150
            in_lens = px * px + py * py < 78 ** 2
            in_lens_inner = px * px + py * py < 42 ** 2
            in_viewfinder = 150 < px < 250 and -70 < py < 70 and (px - 150) > abs(py) * 0.35
            if in_viewfinder:
                row.extend((232, 242, 255, 255))
            elif in_lens_inner:
                row.extend((18, 78, 196, 255))
            elif in_lens:
                row.extend((232, 242, 255, 255))
            elif in_body:
                row.extend((245, 248, 255, 255))
            else:
                row.extend((r, g, b, 255))
        rows.append(bytes(row))
    out_dir = Path(__file__).resolve().parents[1] / "build"
    out_dir.mkdir(parents=True, exist_ok=True)
    write_png(out_dir / "icon.png", size, size, rows)
    print(f"Wrote {out_dir / 'icon.png'}")


if __name__ == "__main__":
    main()
