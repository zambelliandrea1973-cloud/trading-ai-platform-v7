"""Build the credential-free, read-only MT4 bridge download from explicit source files."""
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED
import re
import sys

root = Path(__file__).resolve().parents[1]
source = root / "tools" / "mt4-readonly-bridge"
sys.path.insert(0, str(source))
from mt4_outbound_client import CODE_FILES  # noqa: E402

ea = (source / "VectorAI_MT4_Bridge.mq4").read_text(encoding="utf-8")
if re.search(r"\bOrder(Send|Close|CloseBy|Modify|Delete)\s*\(", ea):
    raise SystemExit("Refusing to package: the MT4 EA contains a trading function.")
target = root / "artifacts" / "trading-ai-platform" / "public" / "downloads" / "VectorAI-MT4-Bridge.zip"
target.parent.mkdir(parents=True, exist_ok=True)
release_root = "VectorAI-MT4-Bridge-1.0.4"
with ZipFile(target, "w", compression=ZIP_DEFLATED) as archive:
    for filename in (*CODE_FILES, "LEGGIMI.txt"):
        contents = (source / filename).read_bytes()
        if filename.endswith((".cmd", ".txt", ".mq4")):
            contents = contents.replace(b"\r\n", b"\n").replace(b"\n", b"\r\n")
        archive.writestr(f"{release_root}/{filename}", contents)
print(f"MT4 read-only bridge package built: {target.relative_to(root)}")
