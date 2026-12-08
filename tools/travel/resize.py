"""把 Notion 相册里的原图压成手机友好的 JPEG。
用法：python resize.py <src> <dest> <maxPx> <quality>
"""
import sys

from PIL import Image, ImageOps


def main() -> int:
    src, dest, max_px, quality = sys.argv[1], sys.argv[2], int(sys.argv[3]), int(sys.argv[4])
    image = Image.open(src)
    image = ImageOps.exif_transpose(image)

    if image.mode in ("RGBA", "LA", "P"):
        image = image.convert("RGBA")
        background = Image.new("RGB", image.size, (255, 255, 255))
        background.paste(image, mask=image.split()[-1])
        image = background
    else:
        image = image.convert("RGB")

    image.thumbnail((max_px, max_px), Image.LANCZOS)
    image.save(dest, "JPEG", quality=quality, optimize=True, progressive=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
