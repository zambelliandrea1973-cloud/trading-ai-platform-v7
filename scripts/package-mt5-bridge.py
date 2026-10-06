"""Build a credential-free Windows download from explicit source files."""
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED
import json
import sys

root = Path(__file__).resolve().parents[1]
source = root / "tools" / "mt5-readonly-bridge"
sys.path.insert(0, str(source))
from bridge_release import RELEASE_VERSION, PROTOCOL_VERSION, CAPABILITIES, code_build_id
target = root / "artifacts" / "trading-ai-platform" / "public" / "downloads" / "VectorAI-MT5-Bridge.zip"
files = (
    "bridge.py", "outbound_client.py", "bridge_release.py", "AVVIA_BRIDGE.cmd",
    "INSTALLA_AVVIO_AUTOMATICO.cmd", "LEGGIMI.txt",
)
target.parent.mkdir(parents=True, exist_ok=True)
with ZipFile(target, "w", compression=ZIP_DEFLATED) as archive:
    for filename in files:
        contents = (source / filename).read_bytes()
        if filename.endswith(".cmd"):
            contents = contents.replace(b"\r\n", b"\n").replace(b"\n", b"\r\n")
        archive.writestr(f"VectorAI-MT5-Bridge/{filename}", contents)
manifest = root / "artifacts/api-server/src/lib/broker/bridge-release.json"
manifest.write_text(json.dumps({
    "release": RELEASE_VERSION,
    "buildId": code_build_id(source),
    "protocol": PROTOCOL_VERSION,
    "capabilities": list(CAPABILITIES),
}, indent=2) + "\n")
print(f"Windows bridge package built: {target.relative_to(root)}")