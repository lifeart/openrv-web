#!/usr/bin/env python3
"""Write test/fixtures/exrHTReferenceFiles.ts with the official OpenEXR library (3.4 or later).

Usage: pip install OpenEXR numpy && python3 scripts/generate-exr-ht-fixtures.py
       npx prettier --write test/fixtures/exrHTReferenceFiles.ts
"""

import base64
import os
import tempfile

import numpy as np
import OpenEXR

OUT = os.path.join(os.path.dirname(__file__), '..', 'test', 'fixtures', 'exrHTReferenceFiles.ts')
W, H = 21, 40
ys, xs = np.mgrid[0:H, 0:W]


def values(k, dtype=np.float16):
    """Channel number k, with negative values. The test computes the same."""
    return (((xs * 7 + ys * 3 + k * 5) % 23 - 8) * 2.0 ** (k - 3)).astype(dtype)


def rgba():
    return {c: values(i) for i, c in enumerate('RGBA')}


def special():
    channels = {'Y': values(0)}
    channels['Y'][0, :4] = [np.nan, np.inf, -np.inf, 65504]
    return channels


HT32 = OpenEXR.HTJ2K32_COMPRESSION
HT256 = OpenEXR.HTJ2K256_COMPRESSION
FILES = {
    'rgba32': (HT32, rgba(), {}),
    'rgba256': (HT256, rgba(), {}),
    'tiled': (HT32, rgba(), {'type': OpenEXR.tiledimage, 'tiles': OpenEXR.TileDescription()}),
    'special': (HT256, special(), {}),
    # Without R, G and B there is no color transform, which changes the order inside the codestream
    'motion': (HT32, {'motion.X': values(0), 'motion.Y': values(1)}, {}),
    'depth': (HT32, dict(rgba(), Z=values(4, np.float32)), {}),
}

with open(OUT, 'w') as out:
    out.write('/** Written by scripts/generate-exr-ht-fixtures.py with the OpenEXR library. Do not edit. */\n')
    out.write('export const EXR_HT_FILES = {\n')
    for name, (compression, channels, extra) in FILES.items():
        header = {'compression': compression, 'type': OpenEXR.scanlineimage, **extra}
        if 'tiles' in header:
            header['tiles'].xSize = header['tiles'].ySize = 16
        with tempfile.NamedTemporaryFile(suffix='.exr') as tmp:
            OpenEXR.File(header, channels).write(tmp.name)
            data = open(tmp.name, 'rb').read()
        out.write(f"  {name}: '{base64.b64encode(data).decode()}',\n")
    out.write('} as const;\n')
