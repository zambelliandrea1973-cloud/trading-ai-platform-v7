"""Build a credential-free Windows download from explicit source files."""
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED

root = Path(__file__).resolve().parents[1]
source = root / "tools" / "mt5-readonly-bridge"
target = root / "artifacts" / "trading-ai-platform" / "public" / "downloads" / "VectorAI-MT5-Bridge.zip"
files = (
    "bridge.py", "outbound_client.py", "AVVIA_BRIDGE.cmd",
    "INSTALLA_AVVIO_AUTOMATICO.cmd", "LEGGIMI.txt",
)
target.parent.mkdir(parents=True, exist_ok=True)
with ZipFile(target, "w", compression=ZIP_DEFLATED) as archive:
    for filename in files:
        contents = (source / filename).read_bytes()
        if filename.endswith(".cmd"):
            contents = contents.replace(b"\r\n", b"\n").replace(b"\n", b"\r\n")
        archive.writestr(f"VectorAI-MT5-Bridge/{filename}", contents)
print(f"Windows bridge package built: {target.relative_to(root)}")