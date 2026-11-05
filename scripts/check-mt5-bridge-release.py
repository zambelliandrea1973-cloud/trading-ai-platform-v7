"""Read-only check: source, published ZIP and API expectation must agree."""
import json
import sys
import tempfile
from pathlib import Path
from zipfile import ZipFile

root = Path(__file__).resolve().parents[1]
source = root / "tools/mt5-readonly-bridge"
sys.path.insert(0, str(source))
from bridge_release import CODE_FILES, CAPABILITIES, PROTOCOL_VERSION, RELEASE_VERSION, code_build_id

expected = json.loads((root / "artifacts/api-server/src/lib/broker/bridge-release.json").read_text())
assert expected == {
    "release": RELEASE_VERSION, "buildId": code_build_id(source),
    "protocol": PROTOCOL_VERSION, "capabilities": list(CAPABILITIES),
}, "Bridge release expectation is stale. Run scripts/package-mt5-bridge.py."
with ZipFile(root / "artifacts/trading-ai-platform/public/downloads/VectorAI-MT5-Bridge.zip") as archive:
    prefix = "VectorAI-MT5-Bridge/"
    allowed = {prefix + name for name in (*CODE_FILES, "LEGGIMI.txt")}
    assert set(archive.namelist()) == allowed, "Unexpected files in bridge package."
    diagnostic_launcher = archive.read(prefix + "AVVIA_BERTO_DEMO_DIAGNOSTICA.cmd").decode("utf-8")
    standard_launcher = archive.read(prefix + "AVVIA_BERTO_DEMO.cmd").decode("utf-8")
    assert "--berto-demo --diagnostics" in diagnostic_launcher, "Diagnostic launcher lost the opt-in flag."
    assert "--diagnostics" not in standard_launcher, "Diagnostics must stay off in the standard launcher."
    with tempfile.TemporaryDirectory() as folder:
        extracted = Path(folder)
        for name in CODE_FILES:
            (extracted / name).write_bytes(archive.read(prefix + name))
        assert code_build_id(extracted) == expected["buildId"], "Bridge package code differs from the API expectation."
print("Bridge source, credential-free file allowlist, package and API identity agree.")
