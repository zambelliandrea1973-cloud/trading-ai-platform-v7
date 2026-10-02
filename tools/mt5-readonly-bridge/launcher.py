"""Windows-only setup for the DEMO read-only bridge. Never sends orders."""
import csv
import io
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import subprocess
import sys
import time
import urllib.error
import urllib.request

TERMINAL = r"C:\Program Files\Axi MetaTrader 5 Terminal\terminal64.exe"
ROOT = Path(os.environ.get("LOCALAPPDATA", ".")) / "VectorAI" / "MT5ReadOnlyBridge"
CONFIG = ROOT / "config.json"
KEYFILE = ROOT / "CHIAVE_PRIVATA.txt"


def protect_directory():
    ROOT.mkdir(parents=True, exist_ok=True)
    result = subprocess.run(
        ["whoami", "/user", "/fo", "csv", "/nh"],
        check=True, capture_output=True, text=True,
    )
    row = next(csv.reader(io.StringIO(result.stdout.strip())))
    sid = row[-1]
    if not re.fullmatch(r"S-\d+(?:-\d+)+", sid):
        raise RuntimeError("Impossibile proteggere la cartella privata.")
    subprocess.run(
        ["icacls", str(ROOT), "/inheritance:r", "/grant:r",
         f"*{sid}:(OI)(CI)F", "*S-1-5-18:(OI)(CI)F"],
        check=True, capture_output=True,
    )


def configure():
    import MetaTrader5 as mt5
    if CONFIG.exists():
        return json.loads(CONFIG.read_text(encoding="utf-8"))
    terminal_path = input(f"Percorso MT5 [Invio per {TERMINAL}]: ").strip().strip('"') or TERMINAL
    if not Path(terminal_path).is_file():
        raise RuntimeError("Programma MT5 non trovato nel percorso indicato.")
    if not mt5.initialize(path=terminal_path):
        raise RuntimeError("Impossibile collegarsi a MT5. Apri il terminale e riprova.")
    try:
        account = mt5.account_info()
        terminal = mt5.terminal_info()
        if not terminal or not terminal.connected or not account:
            raise RuntimeError("MT5 non e connesso al broker.")
        if account.trade_mode != mt5.ACCOUNT_TRADE_MODE_DEMO:
            raise RuntimeError("CONTO NON DEMO: collegamento bloccato.")
        print("Conto DEMO rilevato. Nessun ordine verra inviato.")
        broker_symbol = input("Nome ESATTO del simbolo nel grafico MT5 (esempio: US500): ").strip()
        if not broker_symbol or not mt5.symbol_info(broker_symbol):
            raise RuntimeError("Simbolo non presente nel terminale. Non indovinare suffissi.")
        if not mt5.symbol_select(broker_symbol, True):
            raise RuntimeError("Impossibile selezionare il simbolo nel terminale.")
        key = secrets.token_urlsafe(48)
        config = {
            "terminal_path": terminal_path,
            "api_key": key,
            "account_id": str(account.login),
            "symbol_mappings": {"US500": broker_symbol},
        }
        CONFIG.write_text(json.dumps(config, indent=2), encoding="utf-8")
        KEYFILE.write_text(key, encoding="utf-8")
        return config
    finally:
        mt5.shutdown()


def cloudflared_path():
    executable = shutil.which("cloudflared")
    if executable:
        return executable
    candidates = [
        Path(os.environ.get("ProgramFiles", r"C:\Program Files")) / "cloudflared" / "cloudflared.exe",
        Path(os.environ.get("LOCALAPPDATA", ".")) / "Microsoft" / "WinGet" / "Links" / "cloudflared.exe",
    ]
    for candidate in candidates:
        if candidate.is_file():
            return str(candidate)
    print("\nServe cloudflared, il programma gratuito per il collegamento HTTPS.")
    print("Esegui nel prompt: winget install --id Cloudflare.cloudflared --exact")
    print("Poi riapri AVVIA_BRIDGE.cmd. Non aprire porte sul router.")
    raise RuntimeError("cloudflared non ancora installato.")


def wait_for_bridge(process, key):
    for _ in range(20):
        if process.poll() is not None:
            raise RuntimeError("Il bridge si e fermato. Leggi il messaggio sopra.")
        try:
            request = urllib.request.Request(
                "http://127.0.0.1:8765/api/health",
                headers={"x-mt5-bridge-key": key},
            )
            with urllib.request.urlopen(request, timeout=2) as response:
                payload = json.load(response)
            if payload.get("status") == "healthy":
                return
        except (OSError, ValueError, urllib.error.URLError):
            pass
        time.sleep(0.5)
    raise RuntimeError("Il bridge locale non risponde: controlla conto DEMO e terminale.")


def main():
    if os.name != "nt":
        raise RuntimeError("Questo avvio richiede il PC Windows dove e installato MT5.")
    protect_directory()
    config = configure()
    executable = cloudflared_path()
    bridge = subprocess.Popen([
        sys.executable, str(Path(__file__).with_name("bridge.py")),
        "--config", str(CONFIG),
    ])
    tunnel = None
    try:
        wait_for_bridge(bridge, config["api_key"])
        print("\nBRIDGE LOCALE ATTIVO - SOLA LETTURA - SOLO DEMO")
        print("La chiave privata NON va fotografata o incollata in chat.")
        print("Quando richiesta, copiala soltanto nel modulo sicuro dei segreti.")
        print(f"Il file della chiave e: {KEYFILE}")
        print("Per leggerla privatamente apri quel file con Blocco note.")
        print("\nAttendi l'indirizzo https://....trycloudflare.com qui sotto.")
        print("Manda in chat SOLO quell'indirizzo, senza la chiave.")
        print("Lascia questa finestra aperta. CTRL+C interrompe il collegamento.\n")
        # An empty explicit config avoids conflicts with a pre-existing named
        # tunnel config in the user's home directory. It contains no credentials.
        tunnel_config = ROOT / "quick-tunnel.yml"
        tunnel_config.write_text("{}\n", encoding="utf-8")
        tunnel = subprocess.Popen([
            executable, "tunnel", "--config", str(tunnel_config),
            "--url", "http://127.0.0.1:8765",
        ])
        while tunnel.poll() is None:
            if bridge.poll() is not None:
                raise RuntimeError("Bridge interrotto; interrompo anche il tunnel.")
            time.sleep(1)
        raise RuntimeError("Tunnel interrotto. Riavvia e comunica il nuovo indirizzo HTTPS.")
    finally:
        for process in (tunnel, bridge):
            if process and process.poll() is None:
                process.terminate()
                try:
                    process.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.wait()


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        print("\nCollegamento interrotto.")
    except Exception as error:
        # Only our own errors are readable; never dump config or stack traces.
        print(f"ERRORE: {error}" if isinstance(error, RuntimeError)
              else "ERRORE: configurazione locale non riuscita. Nessun ordine inviato.")
        sys.exit(1)