"""Persistent outbound, read-only MT5 client for Windows.

This process invokes BridgeService directly. It never opens an inbound listener.
"""

from __future__ import annotations

import argparse
import base64
import ctypes
import datetime as dt
import getpass
import hashlib
import json
import math
import os
import re
import shutil
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any

from bridge import BridgeError, BridgeService, field
from bridge_release import public_identity
from outbound_diagnostics import OutboundDiagnostics

APPROVED_APP_URL = "https://trading-ai-platform-v-7.replit.app"
DEFAULT_TERMINAL_PATH = r"C:\Program Files\Axi MetaTrader 5 Terminal\terminal64.exe"
CONFIG_RELATIVE_PATH = Path("VectorAI") / "MT5Bridge" / "config.json"
POLL_INTERVAL_SECONDS = 0.75
MAX_BACKOFF_SECONDS = 30.0
MAX_RESPONSE_BYTES = 4 * 1024 * 1024
MAX_PATH_LENGTH = 1536
MAX_QUERY_LENGTH = 1024
MAX_RESULT_BODY_BYTES = 2 * 1024 * 1024


def positive(value: Any) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value) and value > 0
READ_ENDPOINTS = {
    "andrea10/state": set(),
    "andrea10/preflight": {"intent"},
    "berto/account-history": set(),
    "simulation/inventory": set(),
    "simulation/position-margins": {"accountId", "items", "native"},
    "simulation/statistical-data": {"symbol", "brokerSymbol", "riskBudget", "atrPeriod", "stopAtr", "slippageAtr", "commissionPerLot"},
    "simulation/market-data": {"strategyId", "symbol", "brokerSymbol"},
    "berto/state": {"strategyId"},
    "health": set(),
    "account": set(),
    "symbols": {"accountId"},
    "rates": {"accountId", "normalizedSymbol", "symbol", "timeframe", "count", "from", "to"},
    "quotes": {"symbols"},
    "positions": set(),
    "history": {"from", "to"},
}


class SafeClientError(Exception):
    """An error whose message is safe for local console output."""


class RedirectRefused(SafeClientError):
    pass


def find_repository_root(source_file: str | Path) -> Path | None:
    """Find a real checkout by its .git marker, not by assuming source depth."""
    source = Path(source_file).resolve()
    for directory in (source.parent, *source.parents):
        if (directory / ".git").exists():
            return directory
    return None


def assert_config_outside_repository(path: Path, source_file: str | Path) -> None:
    repository_root = find_repository_root(source_file)
    resolved = path.resolve()
    if repository_root and (resolved == repository_root or repository_root in resolved.parents):
        raise SafeClientError("Local configuration must remain outside the repository.")


def config_path(source_file: str | Path = __file__) -> Path:
    local_app_data = os.environ.get("LOCALAPPDATA")
    if not local_app_data:
        raise SafeClientError("Windows LOCALAPPDATA is unavailable; configuration was not saved.")
    path = Path(local_app_data) / CONFIG_RELATIVE_PATH
    assert_config_outside_repository(path, source_file)
    return path


def validate_app_url(value: str) -> str:
    """Permit only the explicitly approved HTTPS deployment origin."""
    try:
        parsed = urllib.parse.urlsplit(value)
        port = parsed.port
    except ValueError:
        raise SafeClientError("App URL is invalid; use the approved HTTPS address.") from None
    if (value != APPROVED_APP_URL or parsed.scheme != "https" or
            parsed.netloc != "trading-ai-platform-v-7.replit.app" or
            parsed.hostname != "trading-ai-platform-v-7.replit.app" or port is not None or
            parsed.username is not None or parsed.password is not None or
            parsed.path or parsed.query or parsed.fragment):
        raise SafeClientError("Only the approved HTTPS app address is allowed.")
    return APPROVED_APP_URL


def _windows_blob(data: bytes) -> tuple[Any, Any]:
    class DataBlob(ctypes.Structure):
        _fields_ = [("cbData", ctypes.c_uint32), ("pbData", ctypes.POINTER(ctypes.c_ubyte))]

    backing = (ctypes.c_ubyte * len(data)).from_buffer_copy(data)
    blob = DataBlob(len(data), ctypes.cast(backing, ctypes.POINTER(ctypes.c_ubyte)))
    return DataBlob, (blob, backing)


def dpapi_protect(token: str) -> str:
    if os.name != "nt":
        raise SafeClientError("Token encryption requires Windows DPAPI.")
    raw = token.encode("utf-8")
    DataBlob, (source, _backing) = _windows_blob(raw)
    output = DataBlob()
    crypt32 = ctypes.WinDLL("crypt32", use_last_error=True)
    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    crypt32.CryptProtectData.argtypes = [
        ctypes.POINTER(DataBlob), ctypes.c_wchar_p, ctypes.POINTER(DataBlob),
        ctypes.c_void_p, ctypes.c_void_p, ctypes.c_uint32, ctypes.POINTER(DataBlob),
    ]
    crypt32.CryptProtectData.restype = ctypes.c_int
    kernel32.LocalFree.argtypes = [ctypes.c_void_p]
    kernel32.LocalFree.restype = ctypes.c_void_p
    if not crypt32.CryptProtectData(ctypes.byref(source), None, None, None, None, 0x1,
                                    ctypes.byref(output)):
        raise SafeClientError("Windows could not protect the device token.")
    try:
        encrypted = ctypes.string_at(output.pbData, output.cbData)
        return base64.b64encode(encrypted).decode("ascii")
    finally:
        kernel32.LocalFree(output.pbData)


def dpapi_unprotect(encoded: str) -> str:
    if os.name != "nt":
        raise SafeClientError("Token decryption requires Windows DPAPI.")
    try:
        encrypted = base64.b64decode(encoded, validate=True)
    except (ValueError, TypeError):
        raise SafeClientError("Saved device token is invalid; reinstall pairing explicitly.") from None
    DataBlob, (source, _backing) = _windows_blob(encrypted)
    output = DataBlob()
    crypt32 = ctypes.WinDLL("crypt32", use_last_error=True)
    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    crypt32.CryptUnprotectData.argtypes = [
        ctypes.POINTER(DataBlob), ctypes.POINTER(ctypes.c_wchar_p), ctypes.POINTER(DataBlob),
        ctypes.c_void_p, ctypes.c_void_p, ctypes.c_uint32, ctypes.POINTER(DataBlob),
    ]
    crypt32.CryptUnprotectData.restype = ctypes.c_int
    kernel32.LocalFree.argtypes = [ctypes.c_void_p]
    kernel32.LocalFree.restype = ctypes.c_void_p
    if not crypt32.CryptUnprotectData(ctypes.byref(source), None, None, None, None, 0,
                                      ctypes.byref(output)):
        raise SafeClientError("Windows could not unlock the saved device token for this user.")
    try:
        return ctypes.string_at(output.pbData, output.cbData).decode("utf-8")
    except UnicodeError:
        raise SafeClientError("Saved device token is invalid; pair this Windows user again.") from None
    finally:
        kernel32.LocalFree(output.pbData)


def _current_user_sid() -> str:
    try:
        completed = subprocess.run(
            ["whoami.exe", "/user", "/fo", "csv", "/nh"],
            capture_output=True, text=True, check=True, timeout=10,
        )
        match = re.search(r"S-1-(?:\d+-)+\d+", completed.stdout)
        if not match:
            raise ValueError
        return match.group(0)
    except (OSError, subprocess.SubprocessError, ValueError):
        raise SafeClientError("Could not determine the current Windows user for private storage.") from None


def secure_storage_directory(directory: Path) -> None:
    if os.name != "nt":
        raise SafeClientError("The persistent client is supported on Windows only.")
    directory.mkdir(parents=True, exist_ok=True)
    sid = _current_user_sid()
    try:
        subprocess.run(
            ["icacls.exe", str(directory), "/inheritance:r", "/grant:r",
             f"*{sid}:(OI)(CI)F"],
            capture_output=True, check=True, timeout=15,
        )
    except (OSError, subprocess.SubprocessError):
        raise SafeClientError("Could not restrict the local configuration folder to this Windows user.") from None


def save_config(path: Path, config: dict[str, Any], source_file: str | Path = __file__) -> None:
    assert_config_outside_repository(path, source_file)
    secure_storage_directory(path.parent)
    temporary = path.with_suffix(".tmp")
    try:
        temporary.write_text(json.dumps(config, separators=(",", ":")), encoding="utf-8")
        os.replace(temporary, path)
    except OSError:
        try:
            temporary.unlink(missing_ok=True)
        except OSError:
            pass
        raise SafeClientError("Local configuration could not be saved securely.") from None


def load_config(path: Path, source_file: str | Path = __file__) -> dict[str, Any]:
    try:
        assert_config_outside_repository(path, source_file)
        resolved = path.resolve()
        obj = json.loads(resolved.read_text(encoding="utf-8"))
        if not isinstance(obj, dict):
            raise ValueError
        validate_app_url(obj.get("app_url", ""))
        if (not isinstance(obj.get("device_id"), str) or not obj["device_id"] or
                not isinstance(obj.get("device_token_dpapi"), str) or
                not isinstance(obj.get("terminal_path"), str) or
                not isinstance(obj.get("account_id"), str) or
                not isinstance(obj.get("symbols"), dict)):
            raise ValueError
        # Keep the existing BridgeService's documented local config shape in memory only.
        service_config = {
            "api_key": "outbound-direct-client",
            "terminal_path": obj["terminal_path"],
            "account_id": obj["account_id"],
            "symbols": obj["symbols"],
        }
        token = dpapi_unprotect(obj["device_token_dpapi"])
        return {"stored": obj, "service_config": service_config, "token": token}
    except SafeClientError:
        raise
    except (OSError, ValueError, TypeError, json.JSONDecodeError):
        raise SafeClientError("Saved configuration is missing or invalid; run the installer again.") from None


class NoRedirectHandler(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req: Any, fp: Any, code: int, msg: str,
                         headers: Any, newurl: str) -> None:
        return None


class HttpsTransport:
    """Direct HTTPS with environment proxies and redirects deliberately disabled."""

    def __init__(self, timeout: float = 15.0):
        self.timeout = timeout
        self.opener = urllib.request.build_opener(
            urllib.request.ProxyHandler({}), NoRedirectHandler(),
        )

    def request(self, method: str, url: str, payload: dict[str, Any],
                headers: dict[str, str] | None = None) -> tuple[int, bytes]:
        data = json.dumps(payload, separators=(",", ":")).encode("utf-8")
        request = urllib.request.Request(
            url, data=data, headers={"Content-Type": "application/json",
                                     "Accept": "application/json", **(headers or {})},
            method=method,
        )
        try:
            with self.opener.open(request, timeout=self.timeout) as response:
                body = response.read(MAX_RESPONSE_BYTES + 1)
                if len(body) > MAX_RESPONSE_BYTES:
                    raise SafeClientError("Server response exceeded the safe size limit.")
                return response.status, body
        except urllib.error.HTTPError as error:
            if 300 <= error.code < 400:
                raise RedirectRefused("Server redirect refused; HTTPS destination was not followed.") from None
            return error.code, b""
        except urllib.error.URLError:
            raise SafeClientError("Network connection failed; retrying safely.") from None
        except (TimeoutError, OSError):
            raise SafeClientError("Network connection failed; retrying safely.") from None


def decode_json_object(body: bytes, label: str) -> dict[str, Any]:
    try:
        obj = json.loads(body.decode("utf-8"))
    except (UnicodeError, json.JSONDecodeError):
        raise SafeClientError(f"{label} response was not valid JSON.") from None
    if not isinstance(obj, dict):
        raise SafeClientError(f"{label} response had an invalid format.")
    return obj


def enroll(app_url: str, pairing_code: str, transport: HttpsTransport) -> tuple[str, str]:
    status, body = transport.request(
        "POST", app_url + "/api/broker/mt5/outbound/enroll",
        {"pairingCode": pairing_code},
    )
    if status != 201:
        raise SafeClientError("Pairing was rejected; verify the one-time code in the app.")
    response = decode_json_object(body, "Pairing")
    device_id, token = response.get("deviceId"), response.get("token")
    if (not isinstance(device_id, str) or not device_id or
            not isinstance(token, str) or not token):
        raise SafeClientError("Pairing response did not contain the required device credentials.")
    return device_id, token


def _safe_command_path(value: Any) -> tuple[str, dict[str, list[str]]] | None:
    if isinstance(value, str) and value.startswith("andrea10/execute?intent="):
        encoded = value[len("andrea10/execute?intent="):]
        if 0 < len(encoded) <= 1800 and all(c in "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-" for c in encoded):
            return "andrea10/execute", {"intent": [encoded]}
        return None
    # Separate closed DEMO intent family. Old read-path validation is unchanged.
    if isinstance(value, str) and value.startswith("berto/execute?intent="):
        encoded = value[len("berto/execute?intent="):]
        if 0 < len(encoded) <= 4096 and all(c in "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-" for c in encoded):
            return "berto/execute", {"intent": [encoded]}
        return None
    if not isinstance(value, str) or not value or len(value) > MAX_PATH_LENGTH:
        return None
    if ("#" in value or "\\" in value or
            any(ord(char) < 32 or ord(char) == 127 for char in value) or
            re.search(r"%(?:2e|2f|5c|0[0-9a-f]|1[0-9a-f])", value, re.IGNORECASE)):
        return None
    try:
        parsed = urllib.parse.urlsplit(value)
        if parsed.scheme or parsed.netloc or parsed.fragment:
            return None
        raw_path = parsed.path
        if raw_path.startswith("/api/"):
            raw_path = raw_path[len("/api/"):]
        elif raw_path.startswith("/"):
            return None
        if (not raw_path or any(part in {".", ".."} for part in raw_path.split("/"))):
            return None
        alias = raw_path
        endpoint = {"quote": "quotes", "rates/m1": "rates"}.get(alias, alias)
        allowed = READ_ENDPOINTS.get(endpoint)
        if allowed is None:
            return None
        if len(parsed.query) > MAX_QUERY_LENGTH:
            return None
        query = urllib.parse.parse_qs(parsed.query, keep_blank_values=True, strict_parsing=True)
        if set(query) - allowed or any(len(values) != 1 for values in query.values()):
            return None
        if alias == "rates/m1":
            if "timeframe" in query and query["timeframe"] != ["M1"]:
                return None
            query.setdefault("timeframe", ["M1"])
        return endpoint, query
    except (ValueError, UnicodeError):
        return None


def _command_not_expired(value: Any, now: dt.datetime | None = None) -> bool:
    if not isinstance(value, str):
        return False
    try:
        expiry = dt.datetime.fromisoformat(value.replace("Z", "+00:00"))
        if expiry.tzinfo is None:
            return False
        return expiry.astimezone(dt.timezone.utc) > (now or dt.datetime.now(dt.timezone.utc))
    except (ValueError, OverflowError):
        return False


class OutboundClient:
    def __init__(self, app_url: str, device_id: str, device_token: str,
                 service: BridgeService, transport: Any, diagnostics=None):
        self.app_url = validate_app_url(app_url)
        self.device_id = device_id
        self.device_token = device_token
        self.service = service
        self.transport = transport
        self.diagnostics = diagnostics if diagnostics is not None else OutboundDiagnostics()

    def _post_result(self, command_id: str, claim_token: str, status_code: int,
                     body: dict[str, Any], cycle=None,
                     collection_deadline: float | None = None) -> None:
        self.diagnostics.event("result_prepare_started", cycle, command_id)
        # Health-only public identity. Association and
        # credentials remain in the existing Windows configuration, never here.
        if "heartbeatAt" in body:
            body = {**body, **public_identity()}
        try:
            body_size = len(json.dumps(body, separators=(",", ":"),
                                       ensure_ascii=False).encode("utf-8"))
        except (TypeError, ValueError):
            body_size = MAX_RESULT_BODY_BYTES + 1
        if body_size > MAX_RESULT_BODY_BYTES:
            status_code = 413
            body = {"error": "Native MT5 response exceeds the server result-size limit."}
        payload = {
            "deviceId": self.device_id,
            "commandId": command_id,
            "claimToken": claim_token,
            "statusCode": status_code,
            "body": body,
        }
        headers = {"x-mt5-device-token": self.device_token}
        retryable_statuses = {408, 429}
        for attempt in range(1, 4):
            if collection_deadline is not None and time.monotonic() >= collection_deadline:
                break
            self.diagnostics.event("result_send_started", cycle, command_id,
                                   result_status=status_code, result_attempt=attempt)
            response_received = False
            try:
                status, response = self.transport.request(
                    "POST", self.app_url + "/api/broker/mt5/outbound/result",
                    payload, headers,
                )
                response_received = True
                self.diagnostics.event("result_response_received", cycle, command_id,
                                       http_status=status, result_attempt=attempt)
                try:
                    acknowledgment = json.loads(response.decode("utf-8"))
                except (UnicodeDecodeError, json.JSONDecodeError):
                    acknowledgment = None
                accepted = (
                    status == 200 and isinstance(acknowledgment, dict) and
                    acknowledgment.get("accepted") is True
                )
                if accepted:
                    outcome = "duplicate" if acknowledgment.get("duplicate") is True else (
                        "late" if acknowledgment.get("late") is True else "accepted"
                    )
                    self.diagnostics.event("result_confirmed", cycle, command_id,
                                           http_status=status, outcome=outcome,
                                           result_attempt=attempt)
                    return
                self.diagnostics.event(
                    "result_unconfirmed", cycle, command_id, http_status=status,
                    outcome="rejected" if 400 <= status < 500 else "unconfirmed",
                    result_attempt=attempt,
                )
                if status == 401:
                    raise SafeClientError(
                        "Device authentication expired; explicitly re-enroll this client."
                    )
                should_retry = status >= 500 or status in retryable_statuses or status == 200
                if not should_retry:
                    break
            except RedirectRefused:
                raise
            except SafeClientError as error:
                if "explicitly re-enroll" in str(error):
                    raise
                self.diagnostics.event("result_transport_failed", cycle, command_id,
                                       outcome="transport_failed", result_attempt=attempt)
            except Exception:
                if not response_received:
                    self.diagnostics.event("result_transport_failed", cycle, command_id,
                                           outcome="transport_failed", result_attempt=attempt)
            retry_delay = 0.25 * attempt
            if attempt < 3 and (
                collection_deadline is None or time.monotonic() + retry_delay < collection_deadline
            ):
                time.sleep(retry_delay)
        print("Result delivery remains unconfirmed; the command will not be re-executed.", flush=True)

    def poll_once(self) -> int:
        cycle = self.diagnostics.start_poll()
        try:
            return self._poll_once(cycle)
        except Exception:
            self.diagnostics.event("poll_failed", cycle)
            raise
        finally:
            self.diagnostics.event("poll_finished", cycle)

    def _poll_once(self, cycle) -> int:
        # Process identity is independent of MT5 availability. Only these public
        # code fields travel here; no terminal data, config, or credentials.
        identity = public_identity()
        poll_started = time.monotonic()
        status, body = self.transport.request(
            "POST", self.app_url + "/api/broker/mt5/outbound/poll",
            {"deviceId": self.device_id, "clientIdentity": {
                key: identity[key] for key in (
                    "bridgeRelease", "bridgeBuildId", "bridgeProtocol", "bridgeCapabilities"
                )
            }},
            {"x-mt5-device-token": self.device_token},
        )
        poll_received = time.monotonic()
        poll_duration_ms = max(0.0, (poll_received - poll_started) * 1000)
        self.diagnostics.event("poll_received", cycle, http_status=status,
                               poll_duration_ms=poll_duration_ms)
        if status == 401:
            raise SafeClientError("Device authentication expired; explicitly re-enroll this client.")
        if status != 200:
            raise SafeClientError(f"Server poll failed (HTTP {status}); retrying safely.")
        response = decode_json_object(body, "Poll")
        commands = response.get("commands")
        if not isinstance(commands, list):
            raise SafeClientError("Poll response did not contain a command list.")
        handled = 0
        for command in commands:
            if not isinstance(command, dict) or not isinstance(command.get("id"), str):
                continue
            command_id = command["id"]
            safe_path = _safe_command_path(command.get("path"))
            claim_token = command.get("claimToken")
            execution_remaining_ms = command.get("executionRemainingMs")
            result_collection_remaining_ms = command.get("resultCollectionRemainingMs")
            queue_ms = command.get("queueMs")
            claim_db_ms = command.get("claimDatabaseMs")
            if (not isinstance(claim_token, str) or len(claim_token) != 43 or
                    any(c not in "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-" for c in claim_token) or
                    not isinstance(execution_remaining_ms, int) or
                    isinstance(execution_remaining_ms, bool) or execution_remaining_ms < 0 or
                    not isinstance(result_collection_remaining_ms, int) or
                    isinstance(result_collection_remaining_ms, bool) or result_collection_remaining_ms < 0):
                self.diagnostics.event("handle_skipped", cycle, command_id,
                                       outcome="claim_contract_invalid")
                continue
            # The server's remaining budgets share its clock. Subtracting the
            # whole observed poll roundtrip is conservative and lets local
            # execution use monotonic time without trusting the PC wall clock.
            observed_rtt_ms = poll_duration_ms
            execution_deadline = time.monotonic() + max(
                0.0, execution_remaining_ms - observed_rtt_ms
            ) / 1000
            collection_deadline = time.monotonic() + max(
                0.0, result_collection_remaining_ms - observed_rtt_ms
            ) / 1000
            self.diagnostics.event("command_received", cycle, command_id,
                                   endpoint=safe_path[0] if safe_path else None,
                                   queue_ms=queue_ms, claim_db_ms=claim_db_ms,
                                   execution_remaining_ms=execution_remaining_ms,
                                   result_collection_remaining_ms=result_collection_remaining_ms,
                                   poll_duration_ms=poll_duration_ms)
            if safe_path is None:
                self.diagnostics.event("handle_skipped", cycle, command_id, outcome="path_rejected")
                self._post_result(command_id, claim_token, 403,
                                  {"error": "Command path is not allowed."}, cycle,
                                  collection_deadline)
            elif time.monotonic() >= execution_deadline:
                self.diagnostics.event("handle_skipped", cycle, command_id, outcome="expired_before_handle")
                self._post_result(command_id, claim_token, 410,
                                  {"error": "Command expired before execution."}, cycle,
                                  collection_deadline)
            else:
                endpoint, query = safe_path
                self.diagnostics.event("handle_started", cycle, command_id)
                try:
                    native = self.service.handle(
                        endpoint, query, operation_deadline_monotonic=execution_deadline,
                    )
                    result_status, result_body = 200, native
                except BridgeError as error:
                    result_status, result_body = error.status, {"error": str(error)}
                    if endpoint == "health" and error.terminal_state in ("UNREACHABLE", "DEMO_UNVERIFIED"):
                        result_body["terminalState"] = error.terminal_state
                except Exception:
                    # Never expose terminal exceptions or their contents.
                    result_status, result_body = 503, {"error": "MT5 read failed safely."}
                self.diagnostics.event("handle_finished", cycle, command_id, result_status=result_status)
                self._post_result(command_id, claim_token, result_status, result_body,
                                  cycle, collection_deadline)
            handled += 1
        return handled

    def run(self, once: bool = False) -> int:
        publisher = None
        if not once:
            from market_broadcast import MarketBroadcaster
            # Separate network transport: an HTTP wait must never lock MT5 or
            # prevent the native worker reconciling an already-authorized order.
            transport = HttpsTransport(timeout=10) if type(self.transport) is HttpsTransport else self.transport
            publisher = MarketBroadcaster(self.service, transport, self.app_url, self.device_id, self.device_token)
            publisher.start()
        try:
            return self._run(once)
        finally:
            if publisher:
                publisher.stop()

    def _run(self, once: bool = False) -> int:
        def guard():
            if getattr(self.service, "berto_demo_enabled", False):
                from berto_demo import enforce_session_exit
                try:
                    enforce_session_exit(self.service)
                except Exception:
                    print("BERTO: chiusura locale non ancora verificata; stop broker mantenuti, nessun nuovo ingresso locale.", flush=True)
        def wait(seconds):
            remaining = seconds
            while remaining > 0:
                guard()
                step = min(1, remaining)
                time.sleep(step)
                remaining -= step
        delay = POLL_INTERVAL_SECONDS
        while True:
            try:
                guard()
                self.poll_once()
                delay = POLL_INTERVAL_SECONDS
                if once:
                    return 0
                wait(POLL_INTERVAL_SECONDS)
            except RedirectRefused as error:
                print(str(error), flush=True)
                return 2
            except SafeClientError as error:
                print(str(error), flush=True)
                if "explicitly re-enroll" in str(error):
                    return 2
                if once:
                    return 1
                wait(delay)
                delay = min(MAX_BACKOFF_SECONDS, delay * 2)


def _verify_mt5(terminal_path: str, requested_account: str) -> tuple[str, list[str]]:
    if os.name != "nt":
        raise SafeClientError("First-run MT5 setup is supported on Windows only.")
    if not Path(terminal_path).is_absolute() or not Path(terminal_path).is_file():
        raise SafeClientError("The selected terminal64.exe path does not exist.")
    try:
        import MetaTrader5 as mt5
    except ImportError:
        raise SafeClientError("MetaTrader5 Python package is unavailable in this Python installation.") from None
    try:
        if not mt5.initialize(path=terminal_path):
            raise SafeClientError("MT5 could not be initialized; open the intended terminal and sign in.")
        terminal = mt5.terminal_info()
        account = mt5.account_info()
        if terminal is None or getattr(terminal, "connected", False) is not True:
            raise SafeClientError("MT5 terminal is not connected.")
        if account is None or str(getattr(account, "login", "")) != requested_account:
            raise SafeClientError("Connected account does not match the locally entered account ID.")
        if getattr(account, "trade_mode", None) != getattr(mt5, "ACCOUNT_TRADE_MODE_DEMO", 0):
            raise SafeClientError("Only a verified MT5 DEMO account can be paired.")
        inventory = mt5.symbols_get()
        if inventory is None:
            raise SafeClientError("MT5 symbol inventory is unavailable.")
        return str(getattr(account, "login")), [
            str(getattr(item, "name")) for item in inventory
            if isinstance(getattr(item, "name", None), str)
        ]
    except SafeClientError:
        raise
    except Exception:
        raise SafeClientError("MT5 verification failed safely; check the terminal and try again.") from None
    finally:
        try:
            mt5.shutdown()
        except Exception:
            pass


def exact_dax_mapping(mt5: Any, stored: dict[str, Any], broker_symbol: str) -> dict[str, Any]:
    """Add only an owner-confirmed exact DAX alias after native read checks."""
    account = mt5.account_info()
    terminal = mt5.terminal_info()
    if (account is None or terminal is None or
            str(getattr(account, "login", "")) != str(stored.get("account_id")) or
            getattr(account, "trade_mode", None) != getattr(mt5, "ACCOUNT_TRADE_MODE_DEMO", 0) or
            getattr(terminal, "connected", False) is not True or
            "axi" not in (str(getattr(account, "server", "")) +
                          str(getattr(account, "company", ""))).lower()):
        raise SafeClientError("The paired terminal is not connected to its bound Axi DEMO account.")
    inventory = mt5.symbols_get()
    names = {str(getattr(item, "name", "")) for item in inventory or ()}
    if not broker_symbol or broker_symbol not in names:
        raise SafeClientError("The selected DAX name is not an exact symbol in this MT5 account.")
    old_us500 = stored.get("symbols", {}).get("US500", {}).get("broker_symbol")
    if broker_symbol == old_us500:
        raise SafeClientError("The DAX mapping must use a different exact symbol from US500.")
    if not mt5.symbol_select(broker_symbol, True):
        raise SafeClientError("MT5 could not enable the selected DAX symbol in Market Watch.")
    info = mt5.symbol_info(broker_symbol)
    if (info is None or not positive(field(info, "trade_tick_size")) or
            not positive(field(info, "volume_min")) or not positive(field(info, "volume_max")) or
            not positive(field(info, "volume_step")) or
            field(info, "volume_max") < field(info, "volume_min") or
            not isinstance(field(info, "digits"), int) or field(info, "digits") < 0):
        raise SafeClientError("The selected DAX contract metadata is incomplete.")
    requirements = (
        ("TIMEFRAME_M1", 600),
        ("TIMEFRAME_M15", 2500),
        ("TIMEFRAME_D1", 20),
    )
    for timeframe, minimum in requirements:
        constant = getattr(mt5, timeframe, None)
        rates = mt5.copy_rates_from_pos(broker_symbol, constant, 1, minimum) if constant is not None else None
        if rates is None or len(rates) < minimum:
            raise SafeClientError(f"MT5 history is insufficient for {timeframe}; DAX mapping was not saved.")
    updated = json.loads(json.dumps(stored))
    updated.setdefault("symbols", {})["DAX"] = {
        "broker_symbol": broker_symbol,
        "timeframes": ["M1", "M15", "D1"],
    }
    return updated


def configure_berto3_dax(path: Path) -> int:
    """Preserve pairing and US500; back up and add the exact user-selected DAX mapping."""
    stored = load_config(path)["stored"]
    terminal_path, account_id = stored["terminal_path"], stored["account_id"]
    try:
        import MetaTrader5 as mt5
    except ImportError:
        raise SafeClientError("MetaTrader5 Python package is unavailable in this Python installation.") from None
    try:
        if not mt5.initialize(path=terminal_path):
            raise SafeClientError("MT5 could not be initialized; open the paired terminal and sign in.")
        account = mt5.account_info()
        if account is None or str(getattr(account, "login", "")) != account_id:
            raise SafeClientError("The active MT5 account differs from the saved pairing; no configuration changed.")
        inventory = mt5.symbols_get()
        if inventory is None:
            raise SafeClientError("MT5 symbol inventory is unavailable.")
        names = [str(getattr(item, "name")) for item in inventory
                 if isinstance(getattr(item, "name", None), str)]
        print("Seleziona il nome esatto del DAX mostrato da MT5; non verrà dedotto un suffisso.")
        for name in names:
            print(f"  {name}")
        selected = input("Nome broker esatto del DAX: ").strip()
        if selected not in names:
            raise SafeClientError("Il nome indicato non compare nell'inventario MT5.")
        print(f"Conferma che {selected} è il DAX digitando DAX.")
        if input("Conferma: ").strip() != "DAX":
            raise SafeClientError("Conferma non ricevuta; configurazione invariata.")
        updated = exact_dax_mapping(mt5, stored, selected)
    finally:
        try:
            mt5.shutdown()
        except Exception:
            pass

    stamp = dt.datetime.now().strftime("%Y%m%d-%H%M%S")
    backup = path.with_name(f"{path.name}.{stamp}.bak")
    try:
        shutil.copy2(path, backup)
        if hashlib.sha256(path.read_bytes()).digest() != hashlib.sha256(backup.read_bytes()).digest():
            backup.unlink(missing_ok=True)
            raise SafeClientError("Configuration backup verification failed; original configuration was preserved.")
    except OSError:
        raise SafeClientError("Could not verify a backup; configuration was not changed.") from None
    save_config(path, updated)
    print("Mappatura DAX MT5 aggiunta. Associazione e mappatura US500 conservate; riavvia il bridge per applicarla.")
    return 0


def first_run(path: Path, transport: HttpsTransport) -> dict[str, Any]:
    print("Configurazione iniziale — collegamento MT5 in sola lettura.", flush=True)
    url = input(f"URL app [{APPROVED_APP_URL}]: ").strip() or APPROVED_APP_URL
    app_url = validate_app_url(url)
    terminal = input(f"Percorso terminal64.exe [{DEFAULT_TERMINAL_PATH}]: ").strip() or DEFAULT_TERMINAL_PATH
    account_id = getpass.getpass("Account ID DEMO locale (non verrà mostrato): ").strip()
    if not account_id:
        raise SafeClientError("Account ID locale obbligatorio.")
    verified_account, inventory = _verify_mt5(terminal, account_id)
    if not inventory:
        raise SafeClientError("L'inventario simboli MT5 è vuoto.")
    print("Scegli il nome esatto US500 dall'inventario MT5 (nessuna ricerca di suffissi):")
    for name in inventory:
        print(f"  {name}")
    broker_symbol = input("Nome broker esatto per US500: ").strip()
    if broker_symbol != "US500" or broker_symbol not in inventory:
        raise SafeClientError("È richiesto il simbolo broker esatto US500 presente nell'inventario.")
    pairing_code = getpass.getpass("Codice di abbinamento monouso dall'app (non verrà mostrato): ").strip()
    if not pairing_code:
        raise SafeClientError("Codice di abbinamento obbligatorio.")
    # Verify private storage and current-user DPAPI before consuming the one-time code.
    secure_storage_directory(path.parent)
    probe = dpapi_protect("mt5-local-storage-check")
    if dpapi_unprotect(probe) != "mt5-local-storage-check":
        raise SafeClientError("Protezione locale DPAPI non verificata; abbinamento non eseguito.")
    device_id, token = enroll(app_url, pairing_code, transport)
    stored = {
        "app_url": app_url,
        "device_id": device_id,
        "device_token_dpapi": dpapi_protect(token),
        "terminal_path": str(Path(terminal)),
        "account_id": verified_account,
        "symbols": {"US500": {"broker_symbol": broker_symbol, "timeframes": ["M1"]}},
    }
    save_config(path, stored)
    print("Configurazione locale salvata e token protetto per questo utente Windows.", flush=True)
    return {"stored": stored, "token": token, "service_config": {
        "api_key": "outbound-direct-client", "terminal_path": stored["terminal_path"],
        "account_id": verified_account, "symbols": stored["symbols"],
    }}


def install_startup_task() -> int:
    if os.name != "nt":
        print("La pianificazione automatica è disponibile solo su Windows.", flush=True)
        return 1
    launcher = Path(__file__).with_name("AVVIA_BRIDGE.cmd").resolve()
    command = subprocess.list2cmdline([str(launcher)])
    try:
        subprocess.run(
            ["schtasks.exe", "/Create", "/SC", "ONLOGON", "/IT", "/TN",
             "VectorAI-MT5-ReadOnly-Bridge", "/TR", command, "/F"],
            check=True, capture_output=True, timeout=30,
        )
    except (OSError, subprocess.SubprocessError):
        print("Operazione pianificata non creata; avviare il client manualmente.", flush=True)
        return 1
    print("Avvio al logon configurato per l'utente Windows corrente.", flush=True)
    return 0


class BridgeInstance:
    """A per-profile Windows mutex, shared by manual and automatic launchers."""

    def __init__(self, path: Path, kernel: Any = None):
        self.handle = None
        self.kernel = kernel
        self.path = path

    def acquire(self) -> bool:
        if self.kernel is None:
            if os.name != "nt":
                return True
            self.kernel = ctypes.WinDLL("kernel32", use_last_error=True)
        from ctypes import wintypes
        self.kernel.CreateMutexW.argtypes = [ctypes.c_void_p, wintypes.BOOL, wintypes.LPCWSTR]
        self.kernel.CreateMutexW.restype = wintypes.HANDLE
        self.kernel.CloseHandle.argtypes = [wintypes.HANDLE]
        self.kernel.ReleaseMutex.argtypes = [wintypes.HANDLE]
        digest = hashlib.sha256(str(self.path).casefold().encode("utf-8")).hexdigest()
        self.kernel.SetLastError(0)
        handle = self.kernel.CreateMutexW(None, True, "Global\\VectorAI-MT5-" + digest)
        if not handle:
            raise SafeClientError("Windows non consente di verificare l'istanza del bridge. Nessun client avviato.")
        if self.kernel.GetLastError() == 183:  # ERROR_ALREADY_EXISTS
            self.kernel.CloseHandle(handle)
            return False
        self.handle = handle
        return True

    def close(self) -> None:
        if self.handle is not None:
            self.kernel.ReleaseMutex(self.handle)
            self.kernel.CloseHandle(self.handle)
            self.handle = None


def main() -> int:
    parser = argparse.ArgumentParser(description="Client outbound MT5 esclusivamente in lettura")
    parser.add_argument("--once", action="store_true", help="esegue un solo ciclo di polling")
    parser.add_argument("--diagnostics", action="store_true",
                        help="registra solo tempi ed esiti outbound in log locali limitati")
    parser.add_argument("--berto-demo", action="store_true", help="abilita esclusivamente gli intenti BERTO sul conto DEMO associato")
    parser.add_argument("--install-startup-task", action="store_true",
                        help="configura l'avvio al logon dell'utente corrente")
    parser.add_argument("--configure-berto3-dax", action="store_true",
                        help="aggiunge la mappatura DAX MT5 verificata senza rifare l'abbinamento")
    args = parser.parse_args()
    if args.install_startup_task:
        return install_startup_task()
    if args.configure_berto3_dax:
        lock = None
        try:
            path = config_path()
            lock = BridgeInstance(path)
            if not lock.acquire():
                raise SafeClientError("Chiudi prima il bridge MT5 già in esecuzione; nessun file è stato modificato.")
            return configure_berto3_dax(path)
        except SafeClientError as error:
            print(str(error), flush=True)
            return 2
        finally:
            if lock is not None:
                lock.close()
    instance = None
    diagnostics = None
    try:
        transport = HttpsTransport()
        path = config_path()
        instance = BridgeInstance(path)
        if not instance.acquire():
            if args.berto_demo:
                print("Bridge gia attivo: non cambio il consenso DEMO del processo in esecuzione.", flush=True)
                return 1
            print("Bridge gia attivo per questo utente Windows; riutilizzo il collegamento.", flush=True)
            return 0
        if path.exists():
            secure_storage_directory(path.parent)
            loaded = load_config(path)
        else:
            loaded = first_run(path, transport)
        service = BridgeService(loaded["service_config"], _load_mt5())
        service.andrea10_storage = path.parent
        demo_marker = path.with_name("berto-demo.enabled")
        if args.berto_demo:
            demo_marker.write_text("1", encoding="ascii")
        service.berto_demo_enabled = demo_marker.exists() and demo_marker.read_text(encoding="ascii") == "1"
        service.berto_journal_path = path.with_name("berto-demo-journal.sqlite")
        if args.diagnostics:
            diagnostics = OutboundDiagnostics.local_file(path.parent / "diagnostics",
                                                        public_identity().get("bridgeBuildId"))
        client = OutboundClient(
            loaded["stored"]["app_url"], loaded["stored"]["device_id"],
            loaded["token"], service,
            transport,
            diagnostics=diagnostics,
        )
        return client.run(once=args.once)
    except SafeClientError as error:
        print(str(error), file=sys.stderr, flush=True)
        return 1
    except KeyboardInterrupt:
        print("Client arrestato. Gli ordini già presenti restano sul broker con le loro protezioni.", flush=True)
    except Exception:
        print("Avvio non riuscito in sicurezza; controllare l'installazione locale.", file=sys.stderr, flush=True)
        return 1
    finally:
        if diagnostics:
            diagnostics.close()
        if instance is not None:
            instance.close()
    return 0


def _load_mt5() -> Any:
    try:
        import MetaTrader5 as mt5
        return mt5
    except ImportError:
        raise SafeClientError("MetaTrader5 Python package is unavailable in this Python installation.") from None


if __name__ == "__main__":
    raise SystemExit(main())