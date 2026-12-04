"""Іконки 180/192/512 з одного квадратного PNG або з кольору й літери.
  python3 templates/new-app/icons.py <папка> --from logo.png
  python3 templates/new-app/icons.py <папка> --letter А --bg "#000000" --fg "#91AA8C"
"""
import sys
from PIL import Image, ImageDraw, ImageFont

def main():
    a = sys.argv[1:]
    if not a: sys.exit(__doc__)
    folder = a[0]; opt = dict(zip(a[1::2], a[2::2]))
    if "--from" in opt:
        src = Image.open(opt["--from"]).convert("RGBA")
    else:
        src = Image.new("RGBA", (1024, 1024), opt.get("--bg", "#000000"))
        d = ImageDraw.Draw(src)
        try: f = ImageFont.truetype("DejaVuSans-Bold.ttf", 600)
        except OSError: f = ImageFont.load_default()
        d.text((512, 540), opt.get("--letter", "A"), fill=opt.get("--fg", "#ffffff"), font=f, anchor="mm")
    for s in (180, 192, 512):
        src.resize((s, s), Image.LANCZOS).convert("RGB").save(f"{folder}/icon-{s}.png")
        print(f"{folder}/icon-{s}.png")

if __name__ == "__main__":
    main()
