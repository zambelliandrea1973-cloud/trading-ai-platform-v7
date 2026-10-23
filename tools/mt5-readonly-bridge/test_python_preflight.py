"""Exercise the actual embedded PowerShell without starting a bridge or MT5.

Run on Linux with pwsh (mocked Windows inventory) and on Windows with
powershell.exe. Windows-only tests additionally execute the real CMD parser.
"""
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import unittest

SOURCE = Path(__file__).parent
PREFLIGHT = (SOURCE / "Python-Preflight.cmd").read_text()
POWERSHELL = shutil.which("powershell.exe") or shutil.which("pwsh")


def discovery_script():
    block = PREFLIGHT.split("rem BEGIN PYTHON DISCOVERY\n", 1)[1]
    block = block.split("rem END PYTHON DISCOVERY", 1)[0]
    return "\n".join(re.findall(r'^ "(.*)"(?: \^|\'\) do \()$', block, re.M))


@unittest.skipUnless(POWERSHELL, "PowerShell is required for the real discovery code")
class PythonDiscoveryTests(unittest.TestCase):
    def run_discovery(self, commands=None, versions=None, modules=None, registry=None,
                      files=None, launcher=None):
        fixture = json.dumps({
            "commands": commands or {}, "versions": versions or {},
            "modules": modules or {}, "registry": registry or {},
            "files": files or [], "launcher": launcher,
        })
        # The mocks replace Windows inventory and external Python invocations,
        # not the discovery/version/module selection logic being tested.
        harness = r"""
$fixture = ConvertFrom-Json @'
FIXTURE
'@
$env:LOCALAPPDATA = 'C:\Users\Test Owner\AppData\Local'
$env:ProgramFiles = 'C:\Program Files'
New-PSDrive -Name C -PSProvider FileSystem -Root '/' -ErrorAction SilentlyContinue >$null
function Get-Command {
    param($Name, $CommandType, [switch]$All, $ErrorAction)
    foreach ($path in $fixture.commands.$Name) { [pscustomobject]@{ Source = $path } }
}
function Get-ItemProperty {
    param($LiteralPath, $ErrorAction)
    $path = $fixture.registry.$LiteralPath
    if ($path) { [pscustomobject]@{ '(default)' = $path } }
}
function Test-Path {
    param($LiteralPath, $PathType)
    return $fixture.files -contains $LiteralPath
}
function Join-Path {
    param($Path, $ChildPath)
    return $Path.TrimEnd('\') + '\' + $ChildPath
}
function Invoke-FakePython {
    param([string]$Path, [object[]]$Arguments)
    if ($Arguments[0] -eq '-3.12') {
        if ($fixture.launcher) { $global:LASTEXITCODE = 0; return $fixture.launcher }
        $global:LASTEXITCODE = 1; return
    }
    if ($Path -like '*\Microsoft\WindowsApps\*') { throw 'Store alias was executed' }
    if ($Arguments[1] -eq 'import MetaTrader5') {
        if ($fixture.modules.$Path) { $global:LASTEXITCODE = 0 }
        else { $global:LASTEXITCODE = 1 }
        return
    }
    $global:LASTEXITCODE = 0
    return $fixture.versions.$Path
}
foreach ($path in $fixture.files + @('C:\Tools\py.exe')) {
    $body = '$p = ' + "'" + $path.Replace("'", "''") + "'; Invoke-FakePython " + '$p $args'
    Set-Item -LiteralPath ('Function:' + $path) -Value ([scriptblock]::Create($body))
}
DISCOVERY
"""
        script = harness.replace("FIXTURE", fixture).replace("DISCOVERY", discovery_script())
        result = subprocess.run(
            [POWERSHELL, "-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script],
            capture_output=True, text=True, timeout=20,
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stderr, "", result.stderr)
        return result.stdout.strip()

    def test_missing_python(self):
        self.assertEqual(self.run_discovery(), "MISSING|none")

    def test_store_alias_never_executes_or_opens_store(self):
        alias = r"C:\Users\Test Owner\AppData\Local\Microsoft\WindowsApps\python.exe"
        self.assertEqual(self.run_discovery(commands={"python.exe": [alias]}, files=[alias]),
                         "STORE|none")

    def test_valid_python_without_py_in_path_with_spaces(self):
        path = r"C:\Python (trading tools)\python.exe"
        self.assertEqual(self.run_discovery(
            commands={"python.exe": [path]}, files=[path],
            versions={path: "31264"}, modules={path: True}), "OK|" + path)

    def test_valid_python_via_launcher(self):
        path = r"C:\Python312\python.exe"
        self.assertEqual(self.run_discovery(
            commands={"py.exe": [r"C:\Tools\py.exe"]}, launcher=path,
            files=[path], versions={path: "31264"}, modules={path: True}), "OK|" + path)

    def test_python_install_manager_launcher_in_windowsapps(self):
        launcher = r"C:\Users\Test Owner\AppData\Local\Microsoft\WindowsApps\py.exe"
        runtime = r"C:\Users\Test Owner\AppData\Local\Python\pythoncore-3.12-64\python.exe"
        self.assertEqual(self.run_discovery(
            commands={"py.exe": [launcher]}, launcher=runtime,
            files=[launcher, runtime], versions={runtime: "31264"},
            modules={runtime: True}), "OK|" + runtime)

    def test_registry_fallback_despite_store_alias(self):
        path = r"C:\Custom Python\python.exe"
        self.assertEqual(self.run_discovery(
            commands={"python.exe": [r"C:\Users\Test\Microsoft\WindowsApps\python.exe"]},
            registry={r"HKCU:\Software\Python\PythonCore\3.12\InstallPath": r"C:\Custom Python"},
            files=[path], versions={path: "31264"}, modules={path: True}), "OK|" + path)

    def test_standard_directory_fallback(self):
        path = r"C:\Users\Test Owner\AppData\Local\Programs\Python\Python312\python.exe"
        self.assertEqual(self.run_discovery(
            files=[path], versions={path: "31264"}, modules={path: True}), "OK|" + path)

    def test_incompatible_version_or_architecture_rejected(self):
        path = r"C:\OtherPython\python.exe"
        self.assertEqual(self.run_discovery(
            commands={"python.exe": [path]}, files=[path],
            versions={path: "0"}, modules={path: True}), "MISSING|none")

    def test_module_missing_is_not_missing_python(self):
        path = r"C:\Python312\python.exe"
        self.assertEqual(self.run_discovery(
            commands={"python.exe": [path]}, files=[path],
            versions={path: "31264"}), "MT5|" + path)

    def test_ready_interpreter_preferred_to_one_missing_module(self):
        first, second = r"C:\A\python.exe", r"C:\B\python.exe"
        self.assertEqual(self.run_discovery(
            commands={"python.exe": [first, second]}, files=[first, second],
            versions={first: "31264", second: "31264"}, modules={second: True}),
            "OK|" + second)

    def test_python_check_requires_windows_312_and_64bit(self):
        # Also execute the real Python expression rather than only mocked results.
        from unittest.mock import patch
        import contextlib
        import io
        import struct
        import sys
        code = re.search(r"& \$path -c '(import sys,struct;.*?)' 2>", discovery_script())[1]
        code = code.replace("''", "'")
        for version, bits, platform, expected in [
            ((3, 12), 8, "win32", "31264"), ((3, 12), 4, "win32", "0"),
            ((3, 13), 8, "win32", "0"), ((3, 11), 8, "win32", "0"),
            ((3, 12), 8, "linux", "0"),
        ]:
            with self.subTest(version=version, bits=bits, platform=platform):
                output = io.StringIO()
                with patch.object(sys, "version_info", version), \
                     patch.object(sys, "platform", platform), \
                     patch.object(struct, "calcsize", return_value=bits), \
                     contextlib.redirect_stdout(output):
                    exec(code)
                self.assertEqual(output.getvalue().strip(), expected)


class PreflightWiringTests(unittest.TestCase):
    def test_powershell_callers_quote_preflight_paths_with_spaces(self):
        for name in ("Install-VectorAI.ps1", "Launch-VectorAI.ps1"):
            text = (SOURCE / name).read_text()
            self.assertIn("""& $env:ComSpec /d /c ('call "' + $preflight + '"')""", text)
            self.assertNotIn("""('""' + $preflight + '""')""", text)

    @unittest.skipUnless(os.name == "nt", "native CMD parser requires Windows")
    def test_powershell_preflight_invocation_in_download_path(self):
        with tempfile.TemporaryDirectory(prefix="Bridge download (6) ") as directory:
            preflight = Path(directory) / "Python-Preflight.cmd"
            preflight.write_text("@echo off\necho PREFLIGHT_REACHED\nexit /b 0\n")
            for name in ("Install-VectorAI.ps1", "Launch-VectorAI.ps1"):
                source = (SOURCE / name).read_text()
                invocation = next(line.strip() for line in source.splitlines()
                                  if "& $env:ComSpec" in line)
                script = "$preflight = '" + str(preflight).replace("'", "''") + "'; "
                script += invocation + "; exit $LASTEXITCODE"
                result = subprocess.run(
                    [POWERSHELL, "-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script],
                    capture_output=True, text=True, timeout=20,
                )
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertIn("PREFLIGHT_REACHED", result.stdout)

    def test_all_entry_points_check_python_before_client(self):
        for name in ("AVVIA_BRIDGE.cmd", "AVVIA_BERTO_DEMO.cmd",
                     "INSTALLA_AVVIO_AUTOMATICO.cmd"):
            text = (SOURCE / name).read_text()
            self.assertLess(text.index("Python-Preflight.cmd"), text.index("outbound_client.py"))
            self.assertIn('if errorlevel 1 (', text)
            self.assertIn('"%VECTORAI_PYTHON%"', text)
            self.assertNotIn("py -3.12", text)
        # Preflight is outside the configured-client log redirection.
        launch = (SOURCE / "AVVIA_BRIDGE.cmd").read_text()
        self.assertLess(launch.index("Python-Preflight.cmd"), launch.index("config.json"))
        self.assertNotIn("--berto-demo", launch)

    def test_no_installs_pairing_or_security_changes_in_preflight(self):
        self.assertIn('choice /C AN', PREFLIGHT)
        self.assertLess(PREFLIGHT.index("choice /C AN"), PREFLIGHT.index('start "" "https://'))
        self.assertIn("if errorlevel 2 exit /b 1", PREFLIGHT)
        for forbidden in ("Set-ExecutionPolicy", "-ExecutionPolicy Bypass -", "config.json",
                          "outbound_client.py", "--berto-demo", "Invoke-WebRequest",
                          "Start-BitsTransfer", "winget", "Set-MpPreference"):
            self.assertNotIn(forbidden, PREFLIGHT)
        self.assertIn('echo "%VECTORAI_PYTHON%" -m pip install MetaTrader5', PREFLIGHT)

    @unittest.skipUnless(os.name == "nt", "native CMD parser requires Windows")
    def test_cmd_parser_and_caller_environment_with_fake_powershell(self):
        # A .cmd shim stands in for PowerShell so these cases never launch Python,
        # a browser, pairing, MT5 or a trading process on a Windows test host.
        for status in ("MISSING|none", "STORE|none", r"OK|C:\Python (test)\python.exe"):
            with self.subTest(status=status), tempfile.TemporaryDirectory() as folder:
                folder = Path(folder)
                (folder / "powershell.exe.cmd").write_text("@echo off\necho " + status.replace("|", "^|") + "\n")
                text = PREFLIGHT.replace("powershell.exe -NoLogo", "powershell.exe.cmd -NoLogo")
                (folder / "Python-Preflight.cmd").write_text(text)
                runner = folder / "test.cmd"
                runner.write_text(
                    '@echo off\ncall "%~dp0Python-Preflight.cmd"\n'
                    'if errorlevel 1 exit /b 1\n'
                    'echo SELECTED=%VECTORAI_PYTHON%\n'
                )
                env = dict(os.environ, PATH=str(folder) + os.pathsep + os.environ["PATH"])
                result = subprocess.run([os.environ["ComSpec"], "/d", "/c", str(runner)],
                                        input="N\n", capture_output=True, text=True, env=env, timeout=20)
                if status.startswith("OK"):
                    self.assertEqual(result.returncode, 0, result.stderr)
                    self.assertIn("SELECTED=" + status.split("|", 1)[1], result.stdout)
                else:
                    self.assertNotEqual(result.returncode, 0)
                    self.assertNotIn("SELECTED=", result.stdout)


if __name__ == "__main__":
    unittest.main()
