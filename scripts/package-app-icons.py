"""Prepare app/browser/home-screen icons from the creator's shared artwork."""
from pathlib import Path
from PIL import Image

root = Path(__file__).resolve().parents[1]
out = root / "artifacts" / "trading-ai-platform" / "public" / "icons"
source = Image.open(out / "brand-source.jpg").convert("RGB")
side = min(source.size)
left = (source.width - side) // 2
top = (source.height - side) // 2
square = source.crop((left, top, left + side, top + side))
resample = Image.Resampling.LANCZOS
square.resize((512, 512), resample).save(out / "bz-app-logo.png")
for size in (16, 32, 180, 192, 512):
    square.resize((size, size), resample).save(out / f"bz-app-icon-{size}.png")
square.resize((256, 256), resample).save(
    out / "bz-app-favicon.ico", sizes=[(16, 16), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)],
)
maskable = Image.new("RGB", (512, 512), "#050908")
maskable.paste(square.resize((384, 384), resample), (64, 64))
maskable.save(out / "bz-app-maskable-512.png")
for obsolete in out.glob("vector-ai-*.png"):
    obsolete.unlink()
(out / "vector-ai-favicon.ico").unlink(missing_ok=True)
print("Prepared logo, browser favicon, Apple touch icon and Android/desktop app icons.")