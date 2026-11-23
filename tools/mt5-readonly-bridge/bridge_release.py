"""Public code identity only. Never hash configuration, logs or credentials."""
import hashlib
from pathlib import Path

RELEASE_VERSION = "1.7.8"
PROTOCOL_VERSION = 2
CAPABILITIES = (
    "account-scoped-financial-read-v1",
    "andrea10-dedicated-demo-v1",
    "outbound-lease-v2",
    "continuous-market-broadcast-v1",
    "numbered-native-h1-readonly-v1",
    "position-margin-readonly-v1",
    "tagged-position-readonly-v1",
    "statistical-h1-h4-risk-readonly-v1",
    "statistical-swap-currency-interest-v1",
    "account-cash-flows-readonly-v1",
    "numbered-strategies-readonly-v1",
    "berto-variants-demo-v1",
    "berto3-dax-demo-mt5-v1",
    "verified-dax-config-v1",
    "readonly-v1", "outbound-pairing-v1",
    "closed-m1-window-v1", "axi-server-epoch-v1", "berto-demo-orders-v1",
)
CODE_FILES = (
    "andrea10_demo.py", "andrea10_consent.py", "AUTORIZZA_ANDREA10_DEMO.cmd",
    "bridge.py", "outbound_client.py", "outbound_diagnostics.py", "bridge_release.py",
    "AVVIA_BRIDGE.cmd", "INSTALLA_AVVIO_AUTOMATICO.cmd",
    "berto_demo.py", "account_cash_flows.py", "simulation_data.py", "position_margins.py", "statistical_data.py", "statistical_swap.py", "market_broadcast.py", "AVVIA_BERTO_DEMO.cmd",
    "AVVIA_BERTO_DEMO_DIAGNOSTICA.cmd",
    "03_CONFIGURA_BERTO3_DAX.cmd",
    "ATTIVA_APERTURA_VECTOR_AI.cmd", "Install-VectorAI.ps1", "Launch-VectorAI.ps1",
    "Python-Preflight.cmd",
)


def code_build_id(directory: Path) -> str:
    digest = hashlib.sha256()
    for name in sorted(CODE_FILES):
        # The Windows ZIP uses CRLF for launchers; line endings are not code changes.
        contents = (directory / name).read_bytes().replace(b"\r\n", b"\n")
        digest.update(name.encode("ascii") + b"\0" + contents + b"\0")
    return "sha256:" + digest.hexdigest()


# Freeze at process start: replacing files without restarting cannot claim a
# newly installed copy is already the code running in this process.
try:
    BUILD_ID = code_build_id(Path(__file__).resolve().parent)
except OSError:
    BUILD_ID = None


def public_identity() -> dict:
    return {
        "bridgeRelease": RELEASE_VERSION,
        "bridgeBuildId": BUILD_ID,
        "bridgeProtocol": PROTOCOL_VERSION,
        "bridgeCapabilities": list(CAPABILITIES),
        "bridgeTimestampBasis": "AXI_SERVER_EPOCH",
    }
