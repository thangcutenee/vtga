"""
Read-only reference dumper for AoV Poster Studio parity testing.
Imports modules from e:\\aov-poster-studio WITHOUT modifying anything there.
"""
import difflib
import json
import os
import sys
from pathlib import Path
from PIL import Image, ImageChops, ImageEnhance, ImageFilter, ImageOps

PY_ROOT = Path(r"e:\aov-poster-studio")
OUT_PATH = Path(__file__).resolve().parent / "python_reference.json"


def make_synthetic_rgb(w=53, h=41):
    buf = bytearray(w * h * 3)
    idx = 0
    for y in range(h):
        for x in range(w):
            buf[idx] = (x * 7 + y * 13 + (x * y) % 29) & 0xFF
            buf[idx + 1] = (x * 11 + y * 5 + 37) & 0xFF
            buf[idx + 2] = (x * 3 + y * 19 + 91) & 0xFF
            idx += 3
    return Image.frombytes("RGB", (w, h), bytes(buf))


def main():
    im = make_synthetic_rgb(53, 41)
    im2 = make_synthetic_rgb(53, 41).point(lambda v: (v * 3 + 17) & 0xFF)

    resize_refs = {}
    for fname, filt in [
        ("NEAREST", Image.Resampling.NEAREST),
        ("BILINEAR", Image.Resampling.BILINEAR),
        ("BICUBIC", Image.Resampling.BICUBIC),
        ("LANCZOS", Image.Resampling.LANCZOS),
    ]:
        for tw, th in [(16, 16), (24, 12), (80, 60)]:
            key = f"{fname}_{tw}x{th}"
            resize_refs[key] = list(im.resize((tw, th), filt).tobytes())

    ops_refs = {
        "convert_L": list(im.convert("L").tobytes()),
        "box_blur_2": list(im.filter(ImageFilter.BoxBlur(2)).tobytes()),
        "sharpen": list(im.filter(ImageFilter.SHARPEN).tobytes()),
        "contrast_1.65": list(ImageEnhance.Contrast(im).enhance(1.65).tobytes()),
        "color_1.25": list(ImageEnhance.Color(im).enhance(1.25).tobytes()),
        "autocontrast_2": list(ImageOps.autocontrast(im.convert("L"), cutoff=2).tobytes()),
        "invert_L": list(ImageOps.invert(im.convert("L")).tobytes()),
        "darker": list(ImageChops.darker(im, im2).tobytes()),
    }

    seq_pairs = [
        ("Nakroth Thứ Nguyên Vệ Thần", "Nakroth Thu Nguyen Ve Than"),
        ("Violet Thứ Nguyên Vệ Thần", "Violet Vệ Thần"),
        ("Murad Tuyệt Thế Thần Binh", "Murad Tuyet The Than Binh"),
        ("Điêu Thuyền Tiệc Bãi Biển", "Dieu Thuyen Tiec Bai Bien"),
        ("abcdef", "abxdef"),
        ("", ""),
        ("a", ""),
        ("Krixi", "Krixi"),
        ("A" * 250 + "xyz", "A" * 240 + "xyw"),
        ("Hiệu ứng hạ địch đặc biệt", "Hieu ung ha dich dac biet"),
    ]
    seq_refs = [
        {"a": a, "b": b, "ratio": difflib.SequenceMatcher(None, a, b).ratio()}
        for a, b in seq_pairs
    ]

    round_vals = [0.5, 1.5, 2.5, 3.5, -0.5, -1.5, -2.5, 2.49, 2.51, 3.14159]
    round_refs = [{"x": x, "r0": round(x), "r2": round(x, 2)} for x in round_vals]

    out = {
        "synthetic_w": 53,
        "synthetic_h": 41,
        "synthetic_rgb": list(im.tobytes()),
        "synthetic_rgb2": list(im2.tobytes()),
        "resize": resize_refs,
        "ops": ops_refs,
        "seq_matcher": seq_refs,
        "round": round_refs,
    }
    OUT_PATH.write_text(json.dumps(out), encoding="utf-8")
    print(f"Wrote Python reference to {OUT_PATH} ({OUT_PATH.stat().st_size} bytes)")


if __name__ == "__main__":
    main()
