import tempfile
import re
import unittest
from pathlib import Path
from unittest.mock import MagicMock, patch

import outbound_client as client
from bridge_release import CODE_FILES


class VectorLauncherTests(unittest.TestCase):
    def test_first_instance_owns_mutex_and_releases_exactly_once(self):
        kernel = MagicMock()
        kernel.CreateMutexW.return_value = 42
        kernel.GetLastError.return_value = 0
        instance = client.BridgeInstance(Path("test-profile/config.json"), kernel)
        self.assertTrue(instance.acquire())
        name = kernel.CreateMutexW.call_args.args[2]
        self.assertTrue(name.startswith("Global\\VectorAI-MT5-"))
        self.assertNotIn("test-profile", name)
        instance.close()
        instance.close()
        kernel.ReleaseMutex.assert_called_once_with(42)
        kernel.CloseHandle.assert_called_once_with(42)

    def test_second_instance_does_not_take_or_release_first_instances_mutex(self):
        kernel = MagicMock()
        kernel.CreateMutexW.return_value = 43
        kernel.GetLastError.return_value = 183
        instance = client.BridgeInstance(Path("test-profile/config.json"), kernel)
        self.assertFalse(instance.acquire())
        instance.close()
        kernel.ReleaseMutex.assert_not_called()
        kernel.CloseHandle.assert_called_once_with(43)

    def test_mutex_failure_stops_startup_explicitly(self):
        kernel = MagicMock()
        kernel.CreateMutexW.return_value = 0
        with self.assertRaises(client.SafeClientError):
            client.BridgeInstance(Path("test-profile/config.json"), kernel).acquire()

    def test_launcher_code_is_packaged_but_private_state_is_not(self):
        self.assertIn("Install-VectorAI.ps1", CODE_FILES)
        self.assertIn("Launch-VectorAI.ps1", CODE_FILES)
        self.assertIn("ATTIVA_APERTURA_VECTOR_AI.cmd", CODE_FILES)
        self.assertIn("03_CONFIGURA_BERTO3_DAX.cmd", CODE_FILES)
        for private in ("config.json", "client.log", "berto-demo.enabled", "original-vector-ai.lnk"):
            self.assertNotIn(private, CODE_FILES)

    def test_launcher_preserves_consent_and_existing_process_and_uses_approved_app(self):
        source = Path(__file__).parent
        launch = (source / "Launch-VectorAI.ps1").read_text()
        install = (source / "Install-VectorAI.ps1").read_text()
        self.assertIn(client.APPROVED_APP_URL, launch)
        self.assertIn("if (-not $running)", launch)
        self.assertIn("GetOwnerSid", launch)
        self.assertIn("original-vector-ai.lnk", launch)
        self.assertIn("AVVIA_BRIDGE.cmd", launch)
        self.assertNotIn("--berto-demo", launch)
        self.assertNotIn("Stop-Process", launch)
        self.assertNotIn("schtasks", launch)
        self.assertNotIn("config.json',", install)  # never copy private config
        self.assertNotIn("berto-demo.enabled", launch + install)
        self.assertIn("VECTOR AI - automatico.lnk", install)
        self.assertIn("Python-Preflight.cmd", install)
        self.assertIn("simulation_data.py", install)
        self.assertIn("account_cash_flows.py", install)
        self.assertIn("03_CONFIGURA_BERTO3_DAX.cmd", install)

    def test_installer_verifies_timestamped_program_backup_before_overwriting(self):
        install = (Path(__file__).parent / "Install-VectorAI.ps1").read_text()
        backup = install.index("$backupRoot = Join-Path $state 'backups'")
        overwrite = install.index("Copy-Item -LiteralPath $from -Destination $to -Force")
        self.assertLess(backup, overwrite)
        self.assertIn("Get-FileHash", install)
        self.assertIn("$backupVerified = $true", install)
        self.assertIn("Backup verificato disponibile:", install)
        self.assertNotIn("'config.json',", install)

    def test_installer_copies_every_public_release_file(self):
        install = (Path(__file__).parent / "Install-VectorAI.ps1").read_text()
        file_list = install.split("$files = @(", 1)[1].split(")", 1)[0]
        installed = re.findall(r"'([^']+)'", file_list)
        self.assertEqual(set(installed), set(CODE_FILES) | {"LEGGIMI.txt"})
        self.assertEqual(len(installed), len(set(installed)))

    def test_existing_instance_cannot_silently_grant_demo_consent(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "config.json"
            mutex = MagicMock()
            mutex.acquire.return_value = False
            with patch.object(client, "config_path", return_value=path), \
                 patch.object(client, "BridgeInstance", return_value=mutex), \
                 patch.object(client.sys, "argv", ["outbound_client.py", "--berto-demo"]), \
                 patch.object(client, "first_run") as enroll:
                self.assertEqual(client.main(), 1)
                self.assertFalse(path.with_name("berto-demo.enabled").exists())
                enroll.assert_not_called()
                mutex.close.assert_called_once()

    def test_repeated_connection_start_does_not_reenroll_or_load_credentials(self):
        with tempfile.TemporaryDirectory() as directory:
            mutex = MagicMock()
            mutex.acquire.return_value = False
            with patch.object(client, "config_path", return_value=Path(directory) / "config.json"), \
                 patch.object(client, "BridgeInstance", return_value=mutex), \
                 patch.object(client.sys, "argv", ["outbound_client.py"]), \
                 patch.object(client, "first_run") as enroll, \
                 patch.object(client, "load_config") as load:
                self.assertEqual(client.main(), 0)
                enroll.assert_not_called()
                load.assert_not_called()
                mutex.close.assert_called_once()


if __name__ == "__main__":
    unittest.main()
