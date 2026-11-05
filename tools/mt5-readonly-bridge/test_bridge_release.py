import json
import tempfile
import unittest
from pathlib import Path

from bridge_release import CODE_FILES, code_build_id, public_identity


class ReleaseIdentityTests(unittest.TestCase):
    def test_line_endings_and_private_configuration_do_not_change_code_identity(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            for name in CODE_FILES:
                (root / name).write_bytes(b"public code\n")
            first = code_build_id(root)
            for name in CODE_FILES:
                (root / name).write_bytes(b"public code\r\n")
            (root / "config.json").write_text('{"token": "private-test-only"}')
            self.assertEqual(first, code_build_id(root))
            (root / "bridge.py").write_bytes(b"changed code\n")
            self.assertNotEqual(first, code_build_id(root))

    def test_public_metadata_contains_no_configuration_or_credentials(self):
        identity = public_identity()
        self.assertEqual(set(identity), {
            "bridgeRelease", "bridgeBuildId", "bridgeProtocol", "bridgeCapabilities",
            "bridgeTimestampBasis",
        })
        self.assertEqual(identity["bridgeProtocol"], 2)
        self.assertEqual(identity["bridgeTimestampBasis"], "AXI_SERVER_EPOCH")
        self.assertNotIn("private-test-only", json.dumps(identity))
