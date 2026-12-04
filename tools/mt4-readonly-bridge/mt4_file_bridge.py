"""Read-only MT4 reader: exchanges request/response files with the VectorAI EA.

The EA runs inside MetaTrader 4 and writes into the terminal's Common Files
folder. This module never asks the EA to trade: only the read operations in
ALLOWED_OPERATIONS exist, and the EA itself contains no order functions.
"""

from __future__ import annotations

import datetime as dt
import json
import os
import re
import secrets
import time
from pathlib import Path
from typing import Any, Callable

from axi_server_time import AmbiguousServerTime, iso_utc_ms, server_epoch_to_utc, utc_to_server_epoch

ALLOWED_OPERATIONS = frozenset({"account", "symbols", "quote", "contract", "rates", "positions", "history"})
TIMEFRAME_MINUTES = {"M1": 1, "M5": 5, "M15": 15, "M30": 30, "H1": 60, "H4": 240, "D1": 1440}
SYMBOL_PATTERN = re.compile(r"^[A-Za-z0-9._#+-]{1,32}$")
NORMALIZED_PATTERN = re.compile(r"^[A-Za-z0-9_/-]{1,64}$")
STATUS_MAX_AGE_MS = 5_000
DEFAULT_WAIT_SECONDS = 8.0
SYMBOL_CACHE_SECONDS = 60.0


class ReadError(Exception):
    """Safe, sanitized failure returned to the server as an HTTP-like status."""

    def __init__(self, status: int, message: str, terminal_state: str | None = None):
        super().__init__(message)
        self.status = status
        self.terminal_state = terminal_state


def default_common_files() -> Path:
    appdata = os.environ.get("APPDATA")
    if not appdata:
        raise ReadError(503, "Cartella APPDATA di Windows non disponibile.")
    return Path(appdata) / "MetaQuotes" / "Terminal" / "Common" / "Files"


class FileExchange:
    """One request file per read; the EA answers with a JSON file of the same id."""

    def __init__(self, common_files: Path, clock: Callable[[], float] = time.monotonic,
                 sleep: Callable[[float], None] = time.sleep):
        self.root = Path(common_files) / "VectorAI_MT4"
        self.clock = clock
        self.sleep = sleep

    def status(self) -> dict[str, Any] | None:
        try:
            value = json.loads((self.root / "status.json").read_text(encoding="ascii"))
            return value if isinstance(value, dict) else None
        except (OSError, ValueError, UnicodeError):
            return None

    def request(self, operation: str, params: dict[str, str], deadline: float) -> dict[str, Any]:
        if operation not in ALLOWED_OPERATIONS:
            raise ReadError(400, "Operazione MT4 non consentita.")
        lines = [f"op={operation}"]
        for key, value in params.items():
            if not re.fullmatch(r"[a-z]{1,16}", key) or not re.fullmatch(r"[A-Za-z0-9._#+-]{0,40}", value):
                raise ReadError(400, "Parametro MT4 non valido.")
            lines.append(f"{key}={value}")
        request_dir, response_dir = self.root / "req", self.root / "res"
        try:
            request_dir.mkdir(parents=True, exist_ok=True)
            response_dir.mkdir(parents=True, exist_ok=True)
        except OSError:
            raise ReadError(503, "Cartella di scambio MT4 non accessibile.") from None
        identifier = secrets.token_hex(8)
        temporary = request_dir / f"{identifier}.tmp"
        final = request_dir / f"{identifier}.req"
        response = response_dir / f"{identifier}.json"
        try:
            # Write wire bytes, not text: on Windows write_text translates LF,
            # turning an already-CRLF string into CRCRLF.
            temporary.write_bytes(("\r\n".join(lines) + "\r\n").encode("ascii"))
            os.replace(temporary, final)
        except OSError:
            raise ReadError(503, "Richiesta MT4 non scrivibile.") from None
        while self.clock() < deadline:
            if response.exists():
                try:
                    text = response.read_text(encoding="ascii")
                    body = json.loads(text)
                except (OSError, ValueError, UnicodeError):
                    self.sleep(0.02)
                    continue
                try:
                    response.unlink()
                except OSError:
                    pass
                if not isinstance(body, dict):
                    raise ReadError(502, "Risposta MT4 non valida.")
                if body.get("ok") is not True:
                    status = body.get("status")
                    status = status if isinstance(status, int) and 400 <= status <= 599 else 503
                    message = body.get("error") if isinstance(body.get("error"), str) else "Lettura MT4 non riuscita."
                    raise ReadError(status, message[:200])
                return body
            self.sleep(0.02)
        try:
            final.unlink()
        except OSError:
            pass
        raise ReadError(503, "L'Expert Advisor VectorAI su MT4 non ha risposto in tempo.", "UNREACHABLE")


def _number(value: Any, label: str, positive: bool = False) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise ReadError(502, f"Valore MT4 non valido: {label}.")
    number = float(value)
    if number != number or number in (float("inf"), float("-inf")) or (positive and number <= 0):
        raise ReadError(502, f"Valore MT4 non valido: {label}.")
    return number


def _server_iso(seconds: Any) -> str:
    if isinstance(seconds, bool) or not isinstance(seconds, int) or seconds <= 0:
        raise ReadError(502, "Orario MT4 non valido.")
    try:
        return iso_utc_ms(int(server_epoch_to_utc(seconds).timestamp() * 1000))
    except AmbiguousServerTime:
        raise ReadError(503, "Orario del server Axi ambiguo per il cambio dell'ora legale.") from None


def _parse_utc(value: str, label: str) -> dt.datetime:
    if not re.fullmatch(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z", value or ""):
        raise ReadError(400, f"Data {label} non valida.")
    return dt.datetime.fromisoformat(value.replace("Z", "+00:00"))


def quote_timestamp_ms(reply: dict[str, Any]) -> int:
    """Executable-quote time: broker tick second, refined by the EA's observed change.

    The PC-observed change time is used only when it is consistent with the
    broker tick second; it is never later than the end of that second.
    """
    tick_ms = int(server_epoch_to_utc(reply["tickServerTime"]).timestamp() * 1000)
    changed = reply.get("changedGmtMs")
    if isinstance(changed, int) and not isinstance(changed, bool) and changed > 0 and \
            tick_ms - 1_500 <= changed <= tick_ms + 1_500:
        return min(changed, tick_ms + 999)
    return tick_ms


class Mt4ReadService:
    """Translates the server's read paths into EA file operations."""

    def __init__(self, exchange: FileExchange, account_id: str, symbols: dict[str, str],
                 wall_ms: Callable[[], int] = lambda: int(time.time() * 1000),
                 monotonic: Callable[[], float] = time.monotonic):
        if not re.fullmatch(r"\d{1,20}", account_id or ""):
            raise ValueError("account_id must be the numeric MT4 login")
        for normalized, broker in symbols.items():
            if not NORMALIZED_PATTERN.fullmatch(normalized) or not SYMBOL_PATTERN.fullmatch(broker):
                raise ValueError("invalid symbol map")
        self.exchange = exchange
        self.account_id = account_id
        self.symbols = dict(symbols)
        self.wall_ms = wall_ms
        self.monotonic = monotonic
        self._symbol_cache: tuple[float, set[str]] | None = None

    # ---- helpers -------------------------------------------------------
    def _call(self, operation: str, params: dict[str, str], deadline: float | None) -> dict[str, Any]:
        limit = deadline if deadline is not None else self.monotonic() + DEFAULT_WAIT_SECONDS
        return self.exchange.request(operation, params, limit)

    def _verified_account(self, reply: dict[str, Any]) -> None:
        if reply.get("connected") is not True:
            raise ReadError(503, "MT4 non è connesso al server Axi.", "UNREACHABLE")
        if reply.get("demo") is not True:
            raise ReadError(403, "Il conto aperto in MT4 non è DEMO: lettura rifiutata.", "DEMO_UNVERIFIED")
        if reply.get("login") != self.account_id:
            raise ReadError(409, "In MT4 è aperto un conto diverso da quello abbinato.", "DEMO_UNVERIFIED")
        broker = " ".join(str(reply.get(key, "")) for key in ("server", "company")).casefold()
        if "axi" not in broker:
            raise ReadError(403, "Il terminale aperto non è riconosciuto come conto Axi.", "DEMO_UNVERIFIED")

    def _require_account(self, query: dict[str, list[str]]) -> None:
        if query.get("accountId", [None])[0] != self.account_id:
            raise ReadError(409, "Richiesta per un conto MT4 diverso da quello abbinato.")

    def _broker_symbols(self, deadline: float | None) -> set[str]:
        now = self.monotonic()
        if self._symbol_cache and now - self._symbol_cache[0] < SYMBOL_CACHE_SECONDS:
            return self._symbol_cache[1]
        reply = self._call("symbols", {}, deadline)
        values = reply.get("symbols")
        if not isinstance(values, list):
            raise ReadError(502, "Elenco simboli MT4 non valido.")
        names = {value for value in values if isinstance(value, str)}
        self._symbol_cache = (now, names)
        return names

    def _mapped(self, normalized: str, deadline: float | None, broker: str | None = None) -> str:
        mapped = self.symbols.get(normalized)
        if not mapped or (broker is not None and broker != mapped):
            raise ReadError(404, f"Nessuna mappatura MT4 configurata per {normalized}.")
        if mapped not in self._broker_symbols(deadline):
            raise ReadError(404, f"Il simbolo {mapped} non esiste nel terminale MT4.")
        return mapped

    def _quote_body(self, normalized: str, broker: str, deadline: float | None) -> dict[str, Any]:
        reply = self._call("quote", {"symbol": broker}, deadline)
        return self._quote_from(reply, normalized, broker)

    def _quote_from(self, reply: dict[str, Any], normalized: str, broker: str) -> dict[str, Any]:
        if reply.get("symbol") != broker:
            raise ReadError(502, "Prezzo MT4 per un simbolo diverso.")
        bid = _number(reply.get("bid"), "bid", True)
        ask = _number(reply.get("ask"), "ask", True)
        if ask < bid:
            raise ReadError(502, "Prezzo MT4 incoerente (ask inferiore al bid).")
        try:
            stamp = quote_timestamp_ms(reply)
        except (AmbiguousServerTime, KeyError, TypeError, ValueError, OverflowError, OSError):
            raise ReadError(503, "Orario del prezzo MT4 non verificabile.") from None
        point = reply.get("point")
        spread = round((ask - bid) / point) if isinstance(point, (int, float)) and point > 0 else None
        return {
            "accountId": self.account_id, "brokerSymbol": broker, "symbol": normalized,
            "bid": bid, "ask": ask, "timestamp": iso_utc_ms(stamp),
            **({"spreadPoints": spread} if spread is not None else {}),
            "provenance": {"source": "mt4-terminal", "dataType": "executable-quote"},
        }

    # ---- endpoints -----------------------------------------------------
    def handle(self, endpoint: str, query: dict[str, list[str]],
               deadline: float | None = None) -> dict[str, Any]:
        handler = {
            "health": self._health, "account": self._account, "symbols": self._symbols,
            "quote": self._quote, "quotes": self._quotes, "rates": self._rates,
            "positions": self._positions, "history": self._history,
            "demo/order-context": self._paper_context,
        }.get(endpoint)
        if handler is None:
            raise ReadError(403, "Percorso non consentito: il bridge MT4 è in sola lettura.")
        return handler(query, deadline)

    def _health(self, _query, _deadline) -> dict[str, Any]:
        status = self.exchange.status()
        now = self.wall_ms()
        beat = status.get("gmtMs") if status else None
        if not isinstance(beat, int) or isinstance(beat, bool) or now - beat > STATUS_MAX_AGE_MS or beat - now > 2_000:
            raise ReadError(503, "L'Expert Advisor VectorAI non è attivo su MT4.", "UNREACHABLE")
        self._verified_account(status)
        return {"status": "healthy", "heartbeatAt": iso_utc_ms(beat), "terminalType": "MT4",
                "eaVersion": str(status.get("version", ""))[:40]}

    def _account(self, _query, deadline) -> dict[str, Any]:
        reply = self._call("account", {}, deadline)
        self._verified_account(reply)
        observed = reply.get("gmtMs")
        if not isinstance(observed, int) or isinstance(observed, bool):
            raise ReadError(502, "Orario del conto MT4 non valido.")
        currency = reply.get("currency")
        if not isinstance(currency, str) or not re.fullmatch(r"[A-Z]{3}", currency):
            raise ReadError(502, "Valuta del conto MT4 non valida.")
        return {"account": {
            "externalAccountId": self.account_id, "terminalType": "MT4",
            "accountEnvironment": "DEMO", "identityVerified": True, "connected": True,
            "brokerServer": reply.get("server"), "brokerCompany": reply.get("company"),
            "balance": _number(reply.get("balance"), "balance"),
            "equity": _number(reply.get("equity"), "equity"),
            "margin": _number(reply.get("margin"), "margin"),
            "freeMargin": _number(reply.get("freeMargin"), "freeMargin"),
            "currency": currency, "observedAt": iso_utc_ms(observed),
        }}

    def _symbols(self, query, deadline) -> dict[str, Any]:
        self._require_account(query)
        self._health({}, deadline)
        available = self._broker_symbols(deadline)
        rows = [
            {"symbol": normalized, "brokerSymbol": broker, "accountId": self.account_id,
             "timeframes": list(TIMEFRAME_MINUTES)}
            for normalized, broker in sorted(self.symbols.items()) if broker in available
        ]
        return {"accountId": self.account_id, "symbols": rows}

    def _quote(self, query, deadline) -> dict[str, Any]:
        self._require_account(query)
        self._health({}, deadline)
        normalized = query.get("normalizedSymbol", [""])[0]
        broker = self._mapped(normalized, deadline, query.get("brokerSymbol", [None])[0])
        return {"accountId": self.account_id, "normalizedSymbol": normalized, "brokerSymbol": broker,
                "terminalType": "MT4", "accountEnvironment": "DEMO",
                "quote": self._quote_body(normalized, broker, deadline)}

    def _quotes(self, query, deadline) -> dict[str, Any]:
        self._health({}, deadline)
        wanted = [s for s in query.get("symbols", [""])[0].split(",") if s] or sorted(self.symbols)
        rows = []
        for normalized in wanted[:16]:
            if normalized not in self.symbols:
                continue
            body = self._quote_body(normalized, self._mapped(normalized, deadline), deadline)
            rows.append({"symbol": normalized, "bid": body["bid"], "ask": body["ask"], "timestamp": body["timestamp"]})
        if not rows:
            raise ReadError(404, "Nessun simbolo MT4 richiesto è configurato.")
        return {"quotes": rows}

    def _rates(self, query, deadline) -> dict[str, Any]:
        self._require_account(query)
        self._health({}, deadline)
        normalized = query.get("normalizedSymbol", [""])[0]
        broker = self._mapped(normalized, deadline, query.get("symbol", [None])[0])
        timeframe = query.get("timeframe", [""])[0]
        if timeframe not in TIMEFRAME_MINUTES:
            raise ReadError(400, "Timeframe MT4 non supportato.")
        params = {"symbol": broker, "period": str(TIMEFRAME_MINUTES[timeframe])}
        lower = upper = None
        if "count" in query:
            if "from" in query or "to" in query or not re.fullmatch(r"[1-9]\d{0,3}", query["count"][0]):
                raise ReadError(400, "Numero di candele non valido.")
            params["count"] = query["count"][0]
        else:
            lower = _parse_utc(query.get("from", [""])[0], "iniziale")
            upper = _parse_utc(query.get("to", [""])[0], "finale")
            if lower >= upper:
                raise ReadError(400, "Intervallo di candele non valido.")
            params["from"] = str(utc_to_server_epoch(lower))
            params["to"] = str(utc_to_server_epoch(upper))
        reply = self._call("rates", params, deadline)
        if reply.get("symbol") != broker or not isinstance(reply.get("bars"), list):
            raise ReadError(502, "Candele MT4 non valide.")
        candles, previous = [], None
        for bar in reply["bars"]:
            if not isinstance(bar, list) or len(bar) != 6:
                raise ReadError(502, "Candela MT4 non valida.")
            stamp = _server_iso(bar[0])
            instant = _parse_utc(stamp, "candela")
            if lower is not None and (instant < lower or instant > upper):
                continue
            if previous is not None and instant <= previous:
                raise ReadError(502, "Candele MT4 non in ordine cronologico.")
            previous = instant
            candles.append({"timestamp": stamp, "open": _number(bar[1], "open", True),
                            "high": _number(bar[2], "high", True), "low": _number(bar[3], "low", True),
                            "close": _number(bar[4], "close", True), "volume": _number(bar[5], "volume")})
        if not candles:
            raise ReadError(503, "Nessuna candela MT4 chiusa disponibile per l'intervallo richiesto.")
        return {"accountId": self.account_id, "normalizedSymbol": normalized, "brokerSymbol": broker,
                "timeframe": timeframe, "candles": candles,
                "provenance": {"source": "mt4-terminal", "dataType": "native-rates"}}

    def _orders(self, history: bool, query, deadline) -> tuple[list[dict[str, Any]], bool, int | None]:
        params: dict[str, str] = {}
        if history:
            for key in ("from", "to"):
                if key in query:
                    params[key] = str(utc_to_server_epoch(_parse_utc(query[key][0], key)))
        reply = self._call("history" if history else "positions", params, deadline)
        self._verified_account(reply)
        if not isinstance(reply.get("orders"), list):
            raise ReadError(409, "Posizioni MT4 lette da un conto diverso da quello abbinato.")
        orders = reply["orders"]
        if not isinstance(orders, list):
            raise ReadError(502, "Storico MT4 non valido.")
        total = reply.get("total")
        complete = (
            history
            and reply.get("complete") is True
            and isinstance(total, int)
            and not isinstance(total, bool)
            and total >= 0
            and total == len(orders)
        )
        rows = []
        for order in orders:
            if not isinstance(order, dict):
                raise ReadError(502, "Ordine MT4 non valido.")
            row = {
                "externalId": str(order.get("ticket")), "symbol": order.get("symbol"),
                "side": order.get("side"), "volume": _number(order.get("volume"), "volume", True),
                "openPrice": _number(order.get("openPrice"), "openPrice", True),
                "openedAt": _server_iso(order.get("openServerTime")),
                "magic": order.get("magic"), "comment": order.get("comment"),
                "profit": _number(order.get("profit"), "profit"),
                "swap": _number(order.get("swap"), "swap"),
                "commission": _number(order.get("commission"), "commission"),
            }
            stop = order.get("stopLoss")
            take = order.get("takeProfit")
            if isinstance(stop, (int, float)) and stop > 0:
                row["stopLoss"] = stop
            if isinstance(take, (int, float)) and take > 0:
                row["takeProfit"] = take
            if history:
                row.update({"status": "closed", "closePrice": _number(order.get("closePrice"), "closePrice", True),
                            "closedAt": _server_iso(order.get("closeServerTime")),
                            "currency": reply.get("currency")})
            rows.append(row)
        return rows, complete, total if isinstance(total, int) and not isinstance(total, bool) else None

    def _positions(self, _query, deadline) -> dict[str, Any]:
        rows, _complete, _total = self._orders(False, {}, deadline)
        return {"positions": rows}

    def _history(self, query, deadline) -> dict[str, Any]:
        rows, complete, total = self._orders(True, query, deadline)
        return {"history": rows, "complete": complete, "total": total}

    def _paper_context(self, query, deadline) -> dict[str, Any]:
        """Account-bound contract data for internal PAPER sizing. Never places an order."""
        self._require_account(query)
        normalized = query.get("normalizedSymbol", [""])[0]
        broker = self._mapped(normalized, deadline)
        reply = self._call("contract", {"symbol": broker}, deadline)
        self._verified_account(reply)
        tick_value = _number(reply.get("tickValue"), "tickValue", True)
        tick_size = _number(reply.get("tickSize"), "tickSize", True)
        currency = reply.get("accountCurrency")
        if not isinstance(currency, str) or not re.fullmatch(r"[A-Z]{3}", currency):
            raise ReadError(502, "Valuta del conto MT4 non valida.")
        observed = reply.get("gmtMs")
        if not isinstance(observed, int) or isinstance(observed, bool):
            raise ReadError(502, "Orario MT4 non valido.")
        return {
            "accountId": self.account_id, "identityVerified": True, "accountEnvironment": "DEMO",
            "terminalType": "MT4", "normalizedSymbol": normalized, "brokerSymbol": broker,
            "observedAt": iso_utc_ms(observed),
            "quote": self._quote_from(reply, normalized, broker),
            "contract": {
                "currency": currency,
                "pointValuePerUnit": tick_value / tick_size,
                "marginRequiredPerLot": _number(reply.get("marginRequired"), "marginRequired", True),
                "minimumLot": _number(reply.get("minLot"), "minLot", True),
                "lotStep": _number(reply.get("lotStep"), "lotStep", True),
                "maximumLot": _number(reply.get("maxLot"), "maxLot", True),
            },
        }
