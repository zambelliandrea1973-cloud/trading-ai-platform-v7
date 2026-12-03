"""Persistent outbound, read-only MT4 client for Windows.

It polls the VECTOR / AI server over HTTPS, reads MT4 through the VectorAI
Expert Advisor and posts the result. It opens no inbound port and has no
order, modify or close path.
"""

from __future__ import annotations

import argparse
import base64
import ctypes
import datetime as dt
import hashlib
import json
import os
import re
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any

from mt4_file_bridge import FileExchange, Mt4ReadService, ReadError, default_common_files

APPROVED_APP_URL = "https://trading-ai-platform-v-7.replit.app"
APP_HOST = "trading-ai-platform-v-7.replit.app"
CONFIG_RELATIVE_PATH = Path("VectorAI") / "MT4Bridge" / "config.json"
RELEASE_VERSION = "1.0.2"
PROTOCOL_VERSION = 2
CAPABILITIES = ("outbound-lease-v2", "mt4-readonly-v1", "mt4-file-exchange-v1")
CODE_FILES = ("mt4_outbound_client.py", "mt4_file_bridge.py", "axi_server_time.py",
              "VectorAI_MT4_Bridge.mq4", "01_AGGIORNA_MT4.cmd",
              "02_AVVIA_BRIDGE_MT4.cmd", "AVVIA_BRIDGE_MT4.cmd")
DEFAULT_SYMBOLS = {"US500": "US500", "US2000": "US2000"}
POLL_INTERVAL_SECONDS = 0.75
MAX_BACKOFF_SECONDS = 30.0
MAX_RESPONSE_BYTES = 1024 * 1024
MAX_RESULT_BODY_BYTES = 2 * 1024 * 1024
TOKEN_ALPHABET = set("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-")
READ_ENDPOINTS = {
    "health": set(),
    "account": set(),
    "symbols": {"accountId"},
    "quote": {"accountId", "normalizedSymbol", "brokerSymbol"},
    "quotes": {"symbols"},
    "rates": {"accountId", "normalizedSymbol", "symbol", "timeframe", "count", "from", "to"},
    "positions": set(),
    "history": {"from", "to"},
    "demo/order-context": {"accountId", "normalizedSymbol"},
}


class SafeClientError(Exception):
    """An error whose message is safe for local console output."""


def code_build_id(directory: Path) -> str | None:
    digest = hashlib.sha256()
    try:
        for name in sorted(CODE_FILES):
            contents = (directory / name).read_bytes().replace(b"\r\n", b"\n")
            digest.update(name.encode("ascii") + b"\0" + contents + b"\0")
    except OSError:
        return None
    return "sha256:" + digest.hexdigest()


BUILD_ID = code_build_id(Path(__file__).resolve().parent)


def public_identity() -> dict[str, Any]:
    return {"bridgeRelease": RELEASE_VERSION, "bridgeBuildId": BUILD_ID,
            "bridgeProtocol": PROTOCOL_VERSION, "bridgeCapabilities": list(CAPABILITIES)}


def validate_app_url(value: str) -> str:
    try:
        parsed = urllib.parse.urlsplit(value)
        port = parsed.port
    except ValueError:
        raise SafeClientError("Indirizzo dell'app non valido.") from None
    if (value != APPROVED_APP_URL or parsed.scheme != "https" or parsed.hostname != APP_HOST or
            port is not None or parsed.username or parsed.password or parsed.path or
            parsed.query or parsed.fragment):
        raise SafeClientError("È consentito solo l'indirizzo HTTPS approvato dell'app.")
    return APPROVED_APP_URL


# ---- Windows DPAPI token storage --------------------------------------------
def _blob(data: bytes):
    class DataBlob(ctypes.Structure):
        _fields_ = [("cbData", ctypes.c_uint32), ("pbData", ctypes.POINTER(ctypes.c_ubyte))]
    backing = (ctypes.c_ubyte * len(data)).from_buffer_copy(data)
    return DataBlob, DataBlob(len(data), ctypes.cast(backing, ctypes.POINTER(ctypes.c_ubyte))), backing


def _dpapi(data: bytes, protect: bool) -> bytes:
    if os.name != "nt":
        raise SafeClientError("La protezione del token richiede Windows.")
    DataBlob, source, _backing = _blob(data)
    output = DataBlob()
    crypt32 = ctypes.WinDLL("crypt32", use_last_error=True)
    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    function = crypt32.CryptProtectData if protect else crypt32.CryptUnprotectData
    function.argtypes = [ctypes.POINTER(DataBlob), ctypes.c_void_p, ctypes.POINTER(DataBlob),
                         ctypes.c_void_p, ctypes.c_void_p, ctypes.c_uint32, ctypes.POINTER(DataBlob)]
    function.restype = ctypes.c_int
    kernel32.LocalFree.argtypes = [ctypes.c_void_p]
    kernel32.LocalFree.restype = ctypes.c_void_p
    if not function(ctypes.byref(source), None, None, None, None, 0x1 if protect else 0,
                    ctypes.byref(output)):
        raise SafeClientError("Windows non ha potuto proteggere o sbloccare il token del PC.")
    try:
        return ctypes.string_at(output.pbData, output.cbData)
    finally:
        kernel32.LocalFree(output.pbData)


def dpapi_protect(token: str) -> str:
    return base64.b64encode(_dpapi(token.encode("utf-8"), True)).decode("ascii")


def dpapi_unprotect(encoded: str) -> str:
    try:
        raw = base64.b64decode(encoded, validate=True)
        return _dpapi(raw, False).decode("utf-8")
    except (ValueError, UnicodeError):
        raise SafeClientError("Token salvato non valido: ripeti l'abbinamento.") from None


def config_path() -> Path:
    base = os.environ.get("LOCALAPPDATA")
    if not base:
        raise SafeClientError("Cartella LOCALAPPDATA di Windows non disponibile.")
    return Path(base) / CONFIG_RELATIVE_PATH


def restrict_directory(directory: Path) -> None:
    directory.mkdir(parents=True, exist_ok=True)
    if os.name != "nt":
        return
    try:
        completed = subprocess.run(["whoami.exe", "/user", "/fo", "csv", "/nh"],
                                   capture_output=True, text=True, check=True, timeout=10)
        sid = re.search(r"S-1-(?:\d+-)+\d+", completed.stdout)
        if not sid:
            raise ValueError
        subprocess.run(["icacls.exe", str(directory), "/inheritance:r", "/grant:r",
                        f"*{sid.group(0)}:(OI)(CI)F"], capture_output=True, check=True, timeout=15)
    except (OSError, subprocess.SubprocessError, ValueError):
        raise SafeClientError("Impossibile limitare la cartella di configurazione a questo utente.") from None


def validate_config(obj: Any) -> dict[str, Any]:
    if not isinstance(obj, dict):
        raise SafeClientError("Configurazione MT4 non valida.")
    validate_app_url(obj.get("app_url", ""))
    symbols = obj.get("symbols")
    if (not isinstance(obj.get("device_id"), str) or not obj["device_id"] or
            not isinstance(obj.get("device_token_dpapi"), str) or
            not isinstance(obj.get("account_id"), str) or not re.fullmatch(r"\d{1,20}", obj["account_id"]) or
            not isinstance(symbols, dict) or not symbols or
            not all(isinstance(k, str) and isinstance(v, str) for k, v in symbols.items())):
        raise SafeClientError("Configurazione MT4 incompleta: ripeti l'abbinamento.")
    return obj


def save_config(path: Path, config: dict[str, Any]) -> None:
    validate_config(config)
    restrict_directory(path.parent)
    temporary = path.with_suffix(".tmp")
    temporary.write_text(json.dumps(config, indent=2), encoding="utf-8")
    os.replace(temporary, path)


def load_config(path: Path) -> dict[str, Any]:
    try:
        return validate_config(json.loads(path.read_text(encoding="utf-8")))
    except (OSError, ValueError):
        raise SafeClientError("Configurazione MT4 mancante o non valida.") from None


# ---- HTTPS -------------------------------------------------------------------
class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


class HttpsTransport:
    def __init__(self, timeout: float = 15.0):
        self.timeout = timeout
        self.opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), _NoRedirect())

    def request(self, url: str, payload: dict[str, Any], headers: dict[str, str] | None = None) -> tuple[int, bytes]:
        data = json.dumps(payload, separators=(",", ":")).encode("utf-8")
        request = urllib.request.Request(url, data=data, method="POST", headers={
            "Content-Type": "application/json", "Accept": "application/json", **(headers or {})})
        try:
            with self.opener.open(request, timeout=self.timeout) as response:
                body = response.read(MAX_RESPONSE_BYTES + 1)
                if len(body) > MAX_RESPONSE_BYTES:
                    raise SafeClientError("Risposta del server troppo grande.")
                return response.status, body
        except urllib.error.HTTPError as error:
            if 300 <= error.code < 400:
                raise SafeClientError("Reindirizzamento del server rifiutato.") from None
            return error.code, b""
        except (urllib.error.URLError, TimeoutError, OSError):
            raise SafeClientError("Connessione di rete non riuscita; nuovo tentativo.") from None


def decode_object(body: bytes) -> dict[str, Any]:
    try:
        value = json.loads(body.decode("utf-8"))
    except (UnicodeError, ValueError):
        raise SafeClientError("Risposta del server non valida.") from None
    if not isinstance(value, dict):
        raise SafeClientError("Risposta del server non valida.")
    return value


def enroll(pairing_code: str, transport: HttpsTransport) -> tuple[str, str]:
    status, body = transport.request(APPROVED_APP_URL + "/api/broker/mt4/outbound/enroll",
                                     {"pairingCode": pairing_code})
    if status != 201:
        raise SafeClientError("Codice di abbinamento rifiutato: generane uno nuovo nell'app.")
    response = decode_object(body)
    device_id, token = response.get("deviceId"), response.get("token")
    if not isinstance(device_id, str) or not device_id or not isinstance(token, str) or not token:
        raise SafeClientError("Risposta di abbinamento incompleta.")
    return device_id, token


def safe_command_path(value: Any) -> tuple[str, dict[str, list[str]]] | None:
    """Accept only the read endpoints above; anything else is refused."""
    if not isinstance(value, str) or not value or len(value) > 1536:
        return None
    if ("#" in value or "\\" in value or any(ord(c) < 32 or ord(c) == 127 for c in value) or
            re.search(r"%(?:2e|2f|5c|0[0-9a-f]|1[0-9a-f])", value, re.IGNORECASE)):
        return None
    try:
        parsed = urllib.parse.urlsplit(value)
        if parsed.scheme or parsed.netloc or parsed.fragment or parsed.path.startswith("/"):
            return None
        allowed = READ_ENDPOINTS.get(parsed.path)
        if allowed is None or len(parsed.query) > 1024:
            return None
        query = urllib.parse.parse_qs(parsed.query, keep_blank_values=True, strict_parsing=bool(parsed.query))
        if set(query) - allowed or any(len(v) != 1 for v in query.values()):
            return None
        return parsed.path, query
    except (ValueError, UnicodeError):
        return None


class OutboundClient:
    def __init__(self, device_id: str, token: str, service: Mt4ReadService, transport: Any):
        self.device_id = device_id
        self.token = token
        self.service = service
        self.transport = transport

    def _headers(self) -> dict[str, str]:
        return {"x-mt4-device-token": self.token}

    def _post_result(self, command_id: str, claim_token: str, status: int, body: dict[str, Any],
                     deadline: float) -> None:
        if len(json.dumps(body, separators=(",", ":")).encode("utf-8")) > MAX_RESULT_BODY_BYTES:
            status, body = 413, {"error": "Risposta MT4 troppo grande."}
        payload = {"deviceId": self.device_id, "commandId": command_id, "claimToken": claim_token,
                   "statusCode": status, "body": body}
        for attempt in range(1, 4):
            if time.monotonic() >= deadline:
                return
            try:
                code, response = self.transport.request(
                    APPROVED_APP_URL + "/api/broker/mt4/outbound/result", payload, self._headers())
            except SafeClientError:
                code, response = 0, b""
            if code == 401:
                raise SafeClientError("Autenticazione del PC scaduta: ripeti l'abbinamento MT4.")
            if code == 200:
                try:
                    if json.loads(response.decode("utf-8")).get("accepted") is True:
                        return
                except (UnicodeError, ValueError, AttributeError):
                    pass
            if 400 <= code < 500 and code not in (408, 429):
                return
            time.sleep(0.25 * attempt)

    def poll_once(self) -> int:
        started = time.monotonic()
        identity = public_identity()
        status, body = self.transport.request(
            APPROVED_APP_URL + "/api/broker/mt4/outbound/poll",
            {"deviceId": self.device_id, "clientIdentity": identity}, self._headers())
        rtt_ms = (time.monotonic() - started) * 1000
        if status == 401:
            raise SafeClientError("Autenticazione del PC scaduta: ripeti l'abbinamento MT4.")
        if status != 200:
            raise SafeClientError(f"Interrogazione del server non riuscita (HTTP {status}).")
        commands = decode_object(body).get("commands")
        if not isinstance(commands, list):
            raise SafeClientError("Risposta del server senza elenco comandi.")
        handled = 0
        for command in commands:
            if not isinstance(command, dict) or not isinstance(command.get("id"), str):
                continue
            claim = command.get("claimToken")
            execution_ms = command.get("executionRemainingMs")
            collection_ms = command.get("resultCollectionRemainingMs")
            if (not isinstance(claim, str) or len(claim) != 43 or set(claim) - TOKEN_ALPHABET or
                    not isinstance(execution_ms, (int, float)) or isinstance(execution_ms, bool) or execution_ms < 0 or
                    not isinstance(collection_ms, (int, float)) or isinstance(collection_ms, bool) or collection_ms < 0):
                continue
            now = time.monotonic()
            execution_deadline = now + max(0.0, execution_ms - rtt_ms) / 1000
            collection_deadline = now + max(0.0, collection_ms - rtt_ms) / 1000
            safe = safe_command_path(command.get("path"))
            if safe is None:
                result = (403, {"error": "Percorso non consentito: il bridge MT4 è in sola lettura."})
            elif time.monotonic() >= execution_deadline:
                result = (410, {"error": "Comando scaduto prima della lettura."})
            else:
                endpoint, query = safe
                try:
                    result = (200, self.service.handle(endpoint, query, execution_deadline))
                except ReadError as error:
                    payload = {"error": str(error)}
                    if endpoint == "health" and error.terminal_state:
                        payload["terminalState"] = error.terminal_state
                    result = (error.status, payload)
                except Exception:
                    result = (503, {"error": "Lettura MT4 non riuscita in modo sicuro."})
            self._post_result(command["id"], claim, result[0], result[1], collection_deadline)
            handled += 1
        return handled

    def run(self) -> int:
        delay = POLL_INTERVAL_SECONDS
        while True:
            try:
                self.poll_once()
                delay = POLL_INTERVAL_SECONDS
                time.sleep(POLL_INTERVAL_SECONDS)
            except SafeClientError as error:
                print(f"{dt.datetime.now():%H:%M:%S} {error}", flush=True)
                if "ripeti l'abbinamento" in str(error):
                    return 2
                time.sleep(delay)
                delay = min(MAX_BACKOFF_SECONDS, delay * 2)


def wait_for_ea(exchange: FileExchange, seconds: float = 60.0) -> dict[str, Any]:
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        status = exchange.status()
        if status and isinstance(status.get("gmtMs"), int) and \
                abs(int(time.time() * 1000) - status["gmtMs"]) <= 5_000:
            return status
        time.sleep(1)
    raise SafeClientError(
        "L'Expert Advisor VectorAI non risponde. In MT4 trascinalo su un grafico e controlla "
        "che in alto a destra compaia lo smile.")


def resolve_broker_symbols(exchange: FileExchange) -> dict[str, str]:
    try:
        inventory = exchange.request("symbols", {}, time.monotonic() + 8.0).get("symbols")
    except ReadError as error:
        raise SafeClientError(f"Lettura simboli MT4 non riuscita: {error}") from error
    if not isinstance(inventory, list):
        raise SafeClientError("L'elenco dei simboli MT4 non è valido.")
    available = {name for name in inventory if isinstance(name, str)}
    if not available:
        raise SafeClientError("L'elenco dei simboli MT4 è vuoto.")
    resolved: dict[str, str] = {}
    for normalized, default in DEFAULT_SYMBOLS.items():
        if default in available:
            resolved[normalized] = default
            continue
        print(f"\nIl simbolo standard {default} non compare nel tuo MT4.")
        print(f"Seleziona dall'elenco il simbolo broker esatto da usare per {normalized}:")
        for name in sorted(available):
            print(f"  {name}")
        selected = input(f"Nome esatto MT4 per {normalized}: ").strip()
        if selected not in available:
            raise SafeClientError(f"Il simbolo {selected!r} non è presente nell'inventario MT4.")
        resolved[normalized] = selected
    return resolved


def first_run(path: Path, transport: HttpsTransport) -> dict[str, Any]:
    exchange = FileExchange(default_common_files())
    print("Controllo che MetaTrader 4 e l'Expert Advisor VectorAI siano attivi...", flush=True)
    status = wait_for_ea(exchange)
    if status.get("connected") is not True:
        raise SafeClientError("MT4 non è connesso al server Axi. Accedi al conto DEMO e riprova.")
    if status.get("demo") is not True:
        raise SafeClientError("Il conto aperto in MT4 non è DEMO. Il bridge accetta solo conti DEMO.")
    broker = " ".join(str(status.get(key, "")) for key in ("server", "company")).casefold()
    if "axi" not in broker:
        raise SafeClientError("Il terminale aperto non è riconosciuto come conto Axi; abbinamento rifiutato.")
    login = status.get("login")
    if not isinstance(login, str) or not re.fullmatch(r"\d{1,20}", login):
        raise SafeClientError("Numero di conto MT4 non leggibile.")
    print(f"Conto DEMO trovato: {login} ({status.get('server', '')}).", flush=True)
    symbols = resolve_broker_symbols(exchange)
    code = input("Incolla il codice di abbinamento MT4 mostrato nell'app e premi Invio: ").strip()
    if not code:
        raise SafeClientError("Nessun codice inserito.")
    device_id, token = enroll(code, transport)
    config = {"app_url": APPROVED_APP_URL, "device_id": device_id,
              "device_token_dpapi": dpapi_protect(token), "account_id": login,
              "symbols": symbols}
    save_config(path, config)
    print("Abbinamento completato. Il bridge MT4 resta in sola lettura.", flush=True)
    return config


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="VECTOR / AI MT4 bridge (sola lettura)")
    parser.add_argument("--once", action="store_true", help="una sola interrogazione, per prova")
    args = parser.parse_args(argv)
    if os.name != "nt":
        print("Il bridge MT4 funziona solo su Windows.", flush=True)
        return 1
    transport = HttpsTransport()
    path = config_path()
    try:
        config = load_config(path) if path.exists() else first_run(path, transport)
        exchange = FileExchange(default_common_files())
        service = Mt4ReadService(exchange, config["account_id"], config["symbols"])
        client = OutboundClient(config["device_id"], dpapi_unprotect(config["device_token_dpapi"]),
                                service, transport)
        print("Bridge MT4 avviato in sola lettura. Lascia aperta questa finestra.", flush=True)
        if args.once:
            client.poll_once()
            return 0
        return client.run()
    except SafeClientError as error:
        print(str(error), flush=True)
        return 1
    except ReadError as error:
        print(str(error), flush=True)
        return 1


if __name__ == "__main__":
    sys.exit(main())
