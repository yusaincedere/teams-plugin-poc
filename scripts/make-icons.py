"""Generate reproducible solid-color and white-on-transparent lab icons."""
import struct
import zlib
from pathlib import Path

PACKAGE = Path(__file__).resolve().parents[1] / "appPackage"


def chunk(kind, data):
    return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))


def icon(name, size, background):
    # Lab waveform mark on a normalized 32 px canvas.
    columns = [(6, 13, 16), (10, 10, 21), (14, 6, 25),
               (18, 9, 22), (22, 12, 19), (26, 14, 17)]
    rows = bytearray()
    for y in range(size):
        rows.append(0)
        for x in range(size):
            nx, ny = x * 32 / size, y * 32 / size
            mark = any(left <= nx < left + 2 and top <= ny < bottom
                       for left, top, bottom in columns)
            rows.extend((255, 255, 255, 255) if mark else background)
    header = struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0)
    png = (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", header)
           + chunk(b"IDAT", zlib.compress(rows, 9)) + chunk(b"IEND", b""))
    (PACKAGE / name).write_bytes(png)


if __name__ == "__main__":
    icon("color.png", 192, (66, 59, 176, 255))
    icon("outline.png", 32, (0, 0, 0, 0))
