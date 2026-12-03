"""生成 PWA 图标（192 / 512 PNG）。Pillow 绘制，字体缺失时退化为几何标记。"""
import sys
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

GREEN_TOP = (21, 138, 107)
GREEN_BOTTOM = (10, 77, 59)
PAPER = (253, 251, 243)
GOLD = (216, 180, 95)

FONT_CANDIDATES = [
    r"C:\Windows\Fonts\simhei.ttf",
    r"C:\Windows\Fonts\msyh.ttc",
    r"C:\Windows\Fonts\simsun.ttc",
    "/usr/share/fonts/opentype/noto/NotoSerifCJK-Bold.ttc",
    "/System/Library/Fonts/PingFang.ttc",
]


def font(size):
    for path in FONT_CANDIDATES:
        if Path(path).exists():
            try:
                return ImageFont.truetype(path, size)
            except OSError:
                continue
    return None


def gradient(size):
    img = Image.new("RGB", (size, size))
    top, bottom = GREEN_TOP, GREEN_BOTTOM
    for y in range(size):
        t = y / max(1, size - 1)
        row = tuple(int(top[i] + (bottom[i] - top[i]) * t) for i in range(3))
        ImageDraw.Draw(img).line([(0, y), (size, y)], fill=row)
    return img


def rounded_mask(size, radius):
    mask = Image.new("L", (size, size), 0)
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, size - 1, size - 1], radius=radius, fill=255)
    return mask


def build(size: int) -> Image.Image:
    base = gradient(size)
    draw = ImageDraw.Draw(base)
    # 装饰圆环
    m = int(size * 0.17)
    draw.ellipse([m, m, size - m, size - m], outline=(244, 241, 232), width=max(1, size // 260))
    # 字
    f = font(int(size * 0.43))
    if f is not None:
        text = "运"
        box = draw.textbbox((0, 0), text, font=f)
        tw, th = box[2] - box[0], box[3] - box[1]
        draw.text(((size - tw) / 2 - box[0], (size - th) / 2 - box[1] - size * 0.06), text, font=f, fill=PAPER)
    else:
        r = int(size * 0.22)
        c = size // 2
        draw.ellipse([c - r, c - r, c + r, c + r], fill=PAPER)
        draw.ellipse([c - r // 2, c - r // 2, c + r // 2, c + r // 2], fill=GREEN_BOTTOM)
    # 金色底线
    bar_w, bar_h = int(size * 0.41), max(2, size // 52)
    draw.rounded_rectangle(
        [(size - bar_w) / 2, int(size * 0.805), (size + bar_w) / 2, int(size * 0.805) + bar_h],
        radius=bar_h // 2,
        fill=GOLD,
    )
    out = Image.new("RGBA", (size, size))
    out.paste(base, (0, 0), rounded_mask(size, int(size * 0.22)))
    return out


def main(out_dir: str) -> None:
    d = Path(out_dir)
    d.mkdir(parents=True, exist_ok=True)
    for size in (192, 512):
        build(size).save(d / f"icon-{size}.png")
    print("icons written to", d)


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else "src/web")

