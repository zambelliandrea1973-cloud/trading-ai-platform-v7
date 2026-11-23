"""Read-only MetaTrader 5 bridge for a locally installed Windows terminal.

The bridge deliberately has no order, trading, or execution APIs. Its JSON
configuration belongs outside the repository; see the deployment launcher
documentation for the expected local configuration path.
"""

from __future__ import annotations

import argparse
import threading
import time
import datetime as dt
import hmac
import json
import math
import os
import re
import sys
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from typing import Any, Callable
from urllib.parse import parse_qs, urlsplit

from bridge_release import RELEASE_VERSION, public_identity

BRIDGE_VERSION = RELEASE_VERSION
HOST = "127.0.0.1"
PORT = 8765
MAX_COUNT = 10_000
MAX_RANGE = dt.timedelta(days=7)

TIMEFRAME_NAMES = ("M1", "M2", "M3", "M4", "M5", "M6", "M10", "M12",
                   "M15", "M20", "M30", "H1", "H2", "H3", "H4", "H6",
                   "H8", "H12", "D1", "W1", "MN1")
TIMEFRAME_SECONDS = {
    **{f"M{i}": i * 60 for i in (1, 2, 3, 4, 5, 6, 10, 12, 15, 20, 30)},
    **{f"H{i}": i * 3600 for i in (1, 2, 3, 4, 6, 8, 12)},
    "D1": 86400, "W1": 604800, "MN1": 2678400,
}


class BridgeError(Exception):
    """A safe, client-visible request or terminal failure."""

    def __init__(self, message: str, status: int = 400, terminal_state: str | None = None):
        super().__init__(message)
        self.status = status
        self.terminal_state = terminal_state


def utc_now() -> dt.datetime:
    return dt.datetime.now(dt.timezone.utc)


def iso_utc(value: dt.datetime) -> str:
    return value.astimezone(dt.timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def parse_utc(value: str, field: str) -> dt.datetime:
    if not re.fullmatch(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?Z", value):
        raise BridgeError(f"{field} must be a UTC ISO timestamp ending in Z.")
    try:
        return dt.datetime.fromisoformat(value[:-1] + "+00:00")
    except ValueError:
        raise BridgeError(f"{field} must be a valid UTC ISO timestamp.") from None


def finite_number(value: Any, field: str, *, positive: bool = False,
                  nonnegative: bool = False) -> float:
    if isinstance(value, bool):
        raise BridgeError(f"{field} must be a finite number.")
    try:
        result = float(value)
    except (TypeError, ValueError):
        raise BridgeError(f"{field} must be a finite number.") from None
    if not math.isfinite(result) or (positive and result <= 0) or (nonnegative and result < 0):
        raise BridgeError(f"{field} is outside its permitted numeric range.")
    return result


def field(value: Any, name: str, default: Any = None) -> Any:
    """Read MT5 namedtuples, mappings and NumPy structured-rate rows."""
    if isinstance(value, dict):
        return value.get(name, default)
    # copy_rates_* returns numpy.void rows, not objects with column attributes.
    # Inspect the named dtype without importing NumPy in the runtime bridge.
    names = getattr(getattr(value, "dtype", None), "names", None)
    if names is not None:
        if name not in names:
            return default
        try:
            return value[name]
        except (KeyError, IndexError, TypeError, ValueError):
            return default
    return getattr(value, name, default)


def epoch_iso(value: Any, label: str) -> str:
    try:
        seconds = int(value)
        return iso_utc(dt.datetime.fromtimestamp(seconds, tz=dt.timezone.utc))
    except (TypeError, ValueError, OverflowError, OSError):
        raise BridgeError(f"{label} contains an invalid terminal timestamp.", 502) from None


def config_path() -> Path:
    explicit = os.environ.get("MT5_BRIDGE_CONFIG")
    if explicit:
        return Path(explicit).expanduser().resolve()
    base = os.environ.get("LOCALAPPDATA") or os.environ.get("APPDATA")
    if not base:
        raise BridgeError("Windows LOCALAPPDATA or APPDATA is required for local bridge configuration.", 500)
    return (Path(base) / "MT5ReadOnlyBridge" / "config.json").resolve()


def load_config(path: Path) -> dict[str, Any]:
    # A deployment secret/config must never be accidentally committed with this source.
    repository_root = next(
        (parent for parent in Path(__file__).resolve().parents if (parent / ".git").exists()),
        None,
    )
    if repository_root and (path == repository_root or repository_root in path.parents):
        raise BridgeError("Bridge configuration must be stored outside the repository.", 500)
    try:
        config = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        raise BridgeError("Local bridge configuration is missing or invalid.", 500) from None
    if not isinstance(config, dict):
        raise BridgeError("Local bridge configuration must be a JSON object.", 500)
    key = config.get("api_key")
    terminal_path = config.get("terminal_path")
    account_id = config.get("account_id")
    symbols = config.get("symbols")
    if symbols is None and isinstance(config.get("symbol_mappings"), dict):
        # The companion Windows setup utility records a deliberately minimal
        # exact-name map; its only advertised candle timeframe is M1.
        symbols = {
            normalized: {"broker_symbol": broker, "timeframes": ["M1"]}
            for normalized, broker in config["symbol_mappings"].items()
        }
    if not isinstance(key, str) or not key.strip():
        raise BridgeError("Local configuration requires a non-empty api_key.", 500)
    if not isinstance(terminal_path, str) or not Path(terminal_path).is_absolute():
        raise BridgeError("Local configuration requires an absolute terminal_path.", 500)
    if not isinstance(account_id, (str, int)) or not str(account_id).strip():
        raise BridgeError("Local configuration requires the explicitly authorized demo account_id.", 500)
    if not isinstance(symbols, dict) or not symbols:
        raise BridgeError("Local configuration requires explicit account-scoped symbol mappings.", 500)
    if "US500" not in symbols:
        raise BridgeError("Local configuration must explicitly map US500 for the authorized account.", 500)
    clean_symbols: dict[str, dict[str, Any]] = {}
    for normalized, mapping in symbols.items():
        if not isinstance(normalized, str) or not normalized or not isinstance(mapping, dict):
            raise BridgeError("A configured symbol mapping is invalid.", 500)
        broker = mapping.get("broker_symbol")
        frames = mapping.get("timeframes")
        if not isinstance(broker, str) or not broker.strip() or not isinstance(frames, list) or not frames:
            raise BridgeError("Each symbol mapping requires broker_symbol and timeframes.", 500)
        if any(frame not in TIMEFRAME_NAMES for frame in frames):
            raise BridgeError("A configured symbol mapping contains an unsupported timeframe.", 500)
        clean_symbols[normalized] = {"broker_symbol": broker, "timeframes": list(dict.fromkeys(frames))}
    return {
        "api_key": key,
        "terminal_path": terminal_path,
        "account_id": str(account_id),
        "symbols": clean_symbols,
    }


class BridgeService:
    """Request-scoped MT5 access; each operation initializes and shuts down MT5."""

    def __init__(self, config: dict[str, Any], mt5_module: Any):
        self.config = config
        self.mt5 = mt5_module
        self._terminal_condition = threading.Condition()
        self._terminal_busy = False
        self._terminal_native_waiters = 0
        self._outbound_deadline = threading.local()

    def _start(self) -> None:
        try:
            initialized = self.mt5.initialize(path=self.config["terminal_path"])
        except Exception:
            raise BridgeError("MetaTrader 5 terminal initialization failed.", 503, "UNREACHABLE") from None
        if not initialized:
            raise BridgeError("MetaTrader 5 terminal initialization failed.", 503, "UNREACHABLE")

    def _account(self) -> Any:
        try:
            terminal = self.mt5.terminal_info()
            account = self.mt5.account_info()
        except Exception:
            raise BridgeError("MetaTrader 5 account status could not be read.", 503, "DEMO_UNVERIFIED") from None
        if terminal is None or field(terminal, "connected") is not True:
            raise BridgeError("MetaTrader 5 terminal is not connected.", 503, "UNREACHABLE")
        if account is None:
            raise BridgeError("MetaTrader 5 account is unavailable.", 503, "DEMO_UNVERIFIED")
        login = field(account, "login")
        if login is None or str(login) != self.config["account_id"]:
            raise BridgeError("Connected MT5 account does not match the locally authorized demo account.", 403, "DEMO_UNVERIFIED")
        demo_mode = getattr(self.mt5, "ACCOUNT_TRADE_MODE_DEMO", 0)
        if field(account, "trade_mode") != demo_mode:
            raise BridgeError("Only the explicitly configured MT5 DEMO account is permitted.", 403, "DEMO_UNVERIFIED")
        return account

    def _verified_symbol(self, normalized: str, timeframe: str | None = None) -> dict[str, Any]:
        mapping = self.config["symbols"].get(normalized)
        if mapping is None:
            raise BridgeError("Normalized symbol has no explicit mapping for this account.", 404)
        if timeframe is not None and timeframe not in mapping["timeframes"]:
            raise BridgeError("Requested timeframe is not enabled for this account symbol.", 400)
        try:
            inventory = self.mt5.symbols_get()
        except Exception:
            raise BridgeError("MT5 symbol inventory is unavailable.", 503) from None
        if inventory is None:
            raise BridgeError("MT5 symbol inventory is unavailable.", 503)
        names = {field(item, "name") for item in inventory}
        if mapping["broker_symbol"] not in names:
            raise BridgeError("Configured broker symbol is not present in the connected account inventory.", 404)
        return mapping

    def _with_terminal(self, operation: Callable[[Any], Any]) -> Any:
        background = threading.current_thread().name == "axi-market-broadcast"
        with self._terminal_condition:
            if not background:
                self._terminal_native_waiters += 1
            try:
                deadline = getattr(self._outbound_deadline, "value", None)
                remaining = None if deadline is None else max(0.0, deadline - time.monotonic())
                acquired = self._terminal_condition.wait_for(
                    lambda: not self._terminal_busy and (not background or not self._terminal_native_waiters),
                    timeout=remaining,
                )
                if not acquired:
                    raise BridgeError("Outbound command expired before native access.", 410)
                self._check_operation_deadline()
                self._terminal_busy = True
            finally:
                if not background:
                    self._terminal_native_waiters -= 1
        try:
            return self._with_terminal_checked(operation)
        finally:
            with self._terminal_condition:
                self._terminal_busy = False
                self._terminal_condition.notify_all()

    def _with_terminal_checked(self, operation: Callable[[Any], Any]) -> Any:
        attempted = True
        try:
            self._check_operation_deadline()
            self._start()
            before = self._account()
            result = operation(before)
            after = self._account()
            if str(field(after, "login")) != str(field(before, "login")):
                raise BridgeError("MT5 account changed while servicing the request.", 409)
            return result
        finally:
            if attempted:
                try:
                    self.mt5.shutdown()
                except Exception:
                    # A shutdown error must not hide the request's original error.
                    pass

    def _check_operation_deadline(self) -> None:
        deadline = getattr(self._outbound_deadline, "value", None)
        if deadline is not None and time.monotonic() >= deadline:
            raise BridgeError("Outbound command expired before native execution.", 410)

    def handle(
        self,
        endpoint: str,
        query: dict[str, list[str]],
        operation_deadline_monotonic: float | None = None,
    ) -> dict[str, Any]:
        previous_deadline = getattr(self._outbound_deadline, "value", None)
        self._outbound_deadline.value = operation_deadline_monotonic
        try:
            return self._handle(endpoint, query, operation_deadline_monotonic)
        finally:
            self._outbound_deadline.value = previous_deadline

    def _handle(
        self,
        endpoint: str,
        query: dict[str, list[str]],
        operation_deadline_monotonic: float | None,
    ) -> dict[str, Any]:
        if endpoint == "andrea10/state":
            validate_query_keys(query, set())
            from andrea10_demo import state
            return state(self)
        if endpoint in ("andrea10/preflight", "andrea10/execute"):
            validate_query_keys(query, {"intent"})
            if len(query.get("intent", [])) != 1:
                raise BridgeError("One dedicated ANDREA10 intent is required.", 400)
            from andrea10_demo import decode, preflight, execute
            if endpoint == "andrea10/preflight":
                body = decode(query["intent"][0])
                if body["accountId"] != self.config["account_id"]:
                    raise BridgeError("ANDREA10 preflight account mismatch.", 409)
                return self._with_terminal(lambda account: preflight(self, body, account))
            return execute(self, query["intent"][0], operation_deadline_monotonic)
        if endpoint == "berto/account-history":
            validate_query_keys(query, set())
            from berto_demo import native_account_history
            return native_account_history(self)
        if endpoint == "simulation/statistical-data":
            from statistical_data import handle
            return handle(self, query)
        if endpoint == "simulation/position-margins":
            from position_margins import handle
            return handle(self, query)
        if endpoint in ("simulation/inventory", "simulation/market-data"):
            from simulation_data import handle
            return handle(self, endpoint, query)
        if endpoint == "berto/state":
            validate_query_keys(query, {"strategyId"})
            from berto_demo import native_state
            values = query.get("strategyId", ["BERTO_GOLDEN_SETUP"])
            if len(values) != 1:
                raise BridgeError("Invalid BERTO variant query.", 400)
            return native_state(self, values[0])
        if endpoint == "berto/execute":
            if not getattr(self, "berto_demo_enabled", False):
                raise BridgeError("BERTO DEMO is disabled locally.", 403)
            validate_query_keys(query, {"intent"})
            from berto_demo import execute
            if len(query.get("intent", [])) != 1:
                raise BridgeError("A single BERTO intent is required.", 400)
            return execute(
                self, query["intent"][0], self.berto_journal_path,
                operation_deadline_monotonic=operation_deadline_monotonic,
            )
        def run(account: Any) -> dict[str, Any]:
            if endpoint == "health":
                validate_query_keys(query, set())
                return {"status": "healthy", "bridgeVersion": BRIDGE_VERSION,
                        "heartbeatAt": iso_utc(utc_now()), **public_identity()}
            if endpoint == "account":
                validate_query_keys(query, set())
                return {"account": self._account_payload(account)}
            if endpoint == "symbols":
                validate_query_keys(query, {"accountId"})
                return self._symbols(account, query)
            if endpoint == "quotes":
                validate_query_keys(query, {"symbols"})
                return self._quotes(query)
            if endpoint == "positions":
                validate_query_keys(query, set())
                return self._financial_payload(self._positions(), account)
            if endpoint == "history":
                validate_query_keys(query, {"from", "to"})
                return self._financial_payload(self._history(query, account), account)
            if endpoint == "rates":
                validate_query_keys(query, {"accountId", "normalizedSymbol", "symbol",
                                             "timeframe", "count", "from", "to"})
                return self._rates(query)
            raise BridgeError("Unknown endpoint.", 404)

        return self._with_terminal(run)

    def _financial_payload(self, payload: dict[str, Any], account: Any) -> dict[str, Any]:
        """Attach identity from this read, never from an earlier cloud probe."""
        current = self._account()
        if current is None or str(field(current, "login")) != str(field(account, "login")):
            raise BridgeError("MT5 account changed during the financial read.", 409)
        return {**payload, "account": self._account_payload(account)}

    def _account_payload(self, account: Any) -> dict[str, Any]:
        try:
            balance = finite_number(field(account, "balance"), "account.balance")
            equity = finite_number(field(account, "equity"), "account.equity")
            currency = field(account, "currency")
            if not isinstance(currency, str) or not currency:
                raise BridgeError("MT5 account currency is unavailable.", 502)
            payload: dict[str, Any] = {
                "externalAccountId": str(field(account, "login")),
                "balance": balance,
                "equity": equity,
                "currency": currency,
                "connected": True,
                "identityVerified": True,
                "terminalType": "MT5",
                "accountEnvironment": "DEMO",
                "observedAt": iso_utc(utc_now()),
            }
            for mt5_name, wire_name in (("margin", "margin"), ("margin_free", "freeMargin")):
                value = field(account, mt5_name)
                if value is not None:
                    payload[wire_name] = finite_number(value, "account." + wire_name)
            return payload
        except BridgeError:
            raise

    def _symbols(self, account: Any, query: dict[str, list[str]]) -> dict[str, Any]:
        account_id = required_one(query, "accountId")
        if account_id != str(field(account, "login")):
            raise BridgeError("Requested account does not match the connected MT5 account.", 403)
        result = []
        for normalized, mapping in self.config["symbols"].items():
            self._verified_symbol(normalized)
            result.append({"symbol": normalized, "brokerSymbol": mapping["broker_symbol"],
                           "timeframes": mapping["timeframes"]})
        return {"accountId": account_id, "symbols": result}

    def _quotes(self, query: dict[str, list[str]]) -> dict[str, Any]:
        supplied = query.get("symbols")
        requested = [item for item in supplied[0].split(",") if item] if supplied else list(self.config["symbols"])
        if supplied and (len(supplied) != 1 or not supplied[0].strip()):
            raise BridgeError("symbols must be a comma-separated list of configured normalized symbols.")
        if len(requested) > 100 or len(set(requested)) != len(requested):
            raise BridgeError("symbols contains duplicates or exceeds the query limit.")
        quotes = []
        for normalized in requested:
            mapping = self._verified_symbol(normalized)
            broker = mapping["broker_symbol"]
            if not self.mt5.symbol_select(broker, True):
                raise BridgeError("Configured MT5 symbol could not be selected for quote reading.", 503)
            tick = self.mt5.symbol_info_tick(broker)
            if tick is None:
                raise BridgeError("MT5 quote is unavailable for a configured symbol.", 503)
            bid = finite_number(field(tick, "bid"), "quote.bid", positive=True)
            ask = finite_number(field(tick, "ask"), "quote.ask", positive=True)
            if ask < bid:
                raise BridgeError("MT5 quote ask is below bid.", 502)
            timestamp = field(tick, "time_msc")
            if timestamp is not None:
                timestamp = epoch_iso(int(timestamp) // 1000, "quote")
            else:
                timestamp = epoch_iso(field(tick, "time"), "quote")
            quotes.append({"symbol": normalized, "bid": bid, "ask": ask, "timestamp": timestamp})
        return {"quotes": quotes}

    def _positions(self) -> dict[str, Any]:
        positions = self.mt5.positions_get()
        if positions is None:
            raise BridgeError("MT5 positions could not be read.", 503)
        reverse = {item["broker_symbol"]: normalized
                   for normalized, item in self.config["symbols"].items()}
        rows = []
        for item in positions:
            ticket = field(item, "ticket")
            identifier = field(item, "identifier")
            comment = field(item, "comment")
            magic = field(item, "magic")
            profit = field(item, "profit")
            side = side_name(field(item, "type"))
            rows.append({
                "externalId": str(ticket),
                "identifier": str(identifier) if identifier is not None else None,
                "comment": str(comment) if comment is not None else None,
                "magic": finite_number(magic, "position.magic", nonnegative=True) if magic is not None else None,
                "profit": finite_number(profit, "position.profit") if profit is not None else None,
                "symbol": reverse.get(field(item, "symbol"), field(item, "symbol")),
                "type": side,
                "volume": finite_number(field(item, "volume"), "position.volume", positive=True),
                "openPrice": finite_number(field(item, "price_open"), "position.openPrice", positive=True),
                "stopLoss": finite_number(field(item, "sl"), "position.stopLoss") if field(item, "sl") else None,
                "takeProfit": finite_number(field(item, "tp"), "position.takeProfit") if field(item, "tp") else None,
                "openTime": epoch_iso(field(item, "time"), "position"),
            })
        return {"positions": rows}

    def _history(self, query: dict[str, list[str]], account: Any) -> dict[str, Any]:
        start, end = parse_optional_range(query, "history", max_range=dt.timedelta(days=365))
        if start is None:
            # MT5 requires a bounded native query. The default is a finite 90-day read.
            end = utc_now()
            start = end - dt.timedelta(days=90)
        records = self.mt5.history_deals_get(start, end)
        if records is None:
            raise BridgeError("MT5 deal history is unavailable for the requested interval.", 503)
        currency = field(account, "currency")
        openings: dict[Any, Any] = {}
        closed_positions = {
            field(deal, "position_id")
            for deal in records
            if field(deal, "entry") in (
                getattr(self.mt5, "DEAL_ENTRY_OUT", 1),
                getattr(self.mt5, "DEAL_ENTRY_OUT_BY", 3),
            )
        }
        active_position_ids: set[Any] = set()
        if any(field(deal, "entry") == getattr(self.mt5, "DEAL_ENTRY_IN", 0)
               and field(deal, "position_id") not in closed_positions for deal in records):
            active_positions = self.mt5.positions_get()
            if active_positions is None:
                raise BridgeError("MT5 could not verify open history positions.", 503)
            active_position_ids = {
                field(position, "identifier", field(position, "ticket"))
                for position in active_positions
            }
        for deal in records:
            if (field(deal, "type") in (getattr(self.mt5, "DEAL_TYPE_BUY", 0),
                                        getattr(self.mt5, "DEAL_TYPE_SELL", 1)) and
                    field(deal, "entry") == getattr(self.mt5, "DEAL_ENTRY_IN", 0)):
                openings[field(deal, "position_id")] = deal
        rows = []
        for deal in records:
            kind = field(deal, "type")
            if kind not in (getattr(self.mt5, "DEAL_TYPE_BUY", 0),
                            getattr(self.mt5, "DEAL_TYPE_SELL", 1)):
                continue
            entry = field(deal, "entry")
            if entry == getattr(self.mt5, "DEAL_ENTRY_IN", 0):
                position_id = field(deal, "position_id")
                if position_id in closed_positions:
                    continue
                if position_id not in active_position_ids:
                    raise BridgeError(
                        "MT5 history cannot establish whether an opening deal remains active.",
                        503,
                    )
                opening = deal
                closed = False
                closing_time = None
                closing_price = None
            elif entry in (getattr(self.mt5, "DEAL_ENTRY_OUT", 1),
                           getattr(self.mt5, "DEAL_ENTRY_OUT_BY", 3)):
                opening = openings.get(field(deal, "position_id"))
                if opening is None:
                    raise BridgeError(
                        "MT5 history cannot pair a closing deal with its native opening deal.",
                        503,
                    )
                closed = True
                closing_time = epoch_iso(field(deal, "time"), "history")
                closing_price = finite_number(field(deal, "price"), "history.closePrice", positive=True)
            elif entry == getattr(self.mt5, "DEAL_ENTRY_INOUT", 2):
                raise BridgeError("MT5 reversal deals cannot be represented without guessing trade boundaries.", 503)
            else:
                raise BridgeError("MT5 returned a deal with an unsupported entry type.", 503)
            timestamp = epoch_iso(field(opening, "time"), "history")
            price = finite_number(field(opening, "price"), "history.openPrice", positive=True)
            opening_kind = field(opening, "type")
            row = {
                "externalId": str(field(deal, "ticket")),
                "symbol": field(deal, "symbol"),
                "type": "buy" if opening_kind == getattr(self.mt5, "DEAL_TYPE_BUY", 0) else "sell",
                "volume": finite_number(field(deal, "volume"), "history.volume", positive=True),
                "openPrice": price,
                "profit": finite_number(field(deal, "profit", 0.0), "history.profit"),
                "currency": currency,
                "openTime": timestamp,
                "status": "closed" if closed else "open",
            }
            if closed:
                row["closePrice"] = closing_price
                row["closeTime"] = closing_time
            rows.append(row)
        return {"history": rows}

    def _rates(self, query: dict[str, list[str]]) -> dict[str, Any]:
        account_id = required_one(query, "accountId")
        if account_id != self.config["account_id"]:
            raise BridgeError("Requested account does not match the configured MT5 account.", 403)
        normalized = required_one(query, "normalizedSymbol")
        broker = required_one(query, "symbol")
        timeframe = required_one(query, "timeframe")
        mapping = self._verified_symbol(normalized, timeframe)
        if broker != mapping["broker_symbol"]:
            raise BridgeError("Requested broker symbol does not exactly match the account mapping.", 403)
        if timeframe not in TIMEFRAME_NAMES:
            raise BridgeError("Unsupported MT5 timeframe.")
        selector_keys = {key for key in ("count", "from", "to") if key in query}
        if selector_keys == {"count"}:
            count_text = required_one(query, "count")
            if not re.fullmatch(r"[1-9]\d*", count_text):
                raise BridgeError("count must be a positive integer.")
            count = int(count_text)
            if count > MAX_COUNT:
                raise BridgeError(f"count must not exceed {MAX_COUNT}.")
            native = getattr(self.mt5, "TIMEFRAME_" + timeframe, None)
            if native is None:
                raise BridgeError("The MT5 Python package does not support the requested timeframe.", 503)
            result = self.mt5.copy_rates_from_pos(broker, native, 1, count)
            if result is None or len(result) != count:
                raise BridgeError("MT5 did not return the complete requested native candle count.", 503)
            candles = [self._rate(item, broker, timeframe) for item in result]
            self._assert_unique_order(candles)
        elif selector_keys == {"from", "to"}:
            start, end = parse_optional_range(query, "rates", max_range=MAX_RANGE)
            assert start is not None and end is not None
            native = getattr(self.mt5, "TIMEFRAME_" + timeframe, None)
            if native is None:
                raise BridgeError("The MT5 Python package does not support the requested timeframe.", 503)
            step = dt.timedelta(seconds=TIMEFRAME_SECONDS[timeframe])
            # Include adjacent native terminal bars to establish both edges;
            # weekends/market closures are allowed to have no bars in-between.
            raw = self.mt5.copy_rates_range(
                broker, native, start - step, end + step
            )
            if raw is None or len(raw) == 0:
                raise BridgeError("MT5 history is unavailable for the requested UTC range.", 503)
            available = [self._rate(item, broker, timeframe) for item in raw]
            self._assert_unique_order(available)
            if timeframe == "M1":
                observed_now = utc_now()
                available = [
                    candle for candle in available
                    if parse_utc(candle["timestamp"], "rates.candle.timestamp") + step <= observed_now
                ]
            times = [parse_utc(candle["timestamp"], "rates.candle.timestamp") for candle in available]
            # A completed native bar also proves coverage inside its own
            # interval. Requiring the next opening manufactures a need for a
            # future bar when the upper bound falls between minute boundaries.
            right_covered = any(item >= end or item <= end < item + step for item in times)
            if not any(item <= start for item in times) or not right_covered:
                raise BridgeError("MT5 cannot establish native history coverage at both requested boundaries.", 503)
            candles = [candle for candle, moment in zip(available, times) if start <= moment <= end]
            if not candles:
                raise BridgeError("MT5 returned no native candles inside the requested range.", 503)
        else:
            raise BridgeError("Supply exactly one rates selector: count, or both from and to.")
        return {
            "accountId": account_id,
            "normalizedSymbol": normalized,
            "brokerSymbol": broker,
            "timeframe": timeframe,
            "provenance": {"source": "mt5-terminal", "dataType": "native-rates"},
            "candles": candles,
        }

    def _rate(self, record: Any, broker: str, timeframe: str) -> dict[str, Any]:
        timestamp = epoch_iso(field(record, "time"), "rates")
        moment = parse_utc(timestamp, "rates.timestamp")
        if timeframe == "M1" and (moment.second or moment.microsecond):
            raise BridgeError("M1 candle timestamp must be aligned to a UTC minute.", 502)
        open_price = finite_number(field(record, "open"), "rates.open", positive=True)
        high = finite_number(field(record, "high"), "rates.high", positive=True)
        low = finite_number(field(record, "low"), "rates.low", positive=True)
        close = finite_number(field(record, "close"), "rates.close", positive=True)
        volume = finite_number(field(record, "tick_volume"), "rates.tickVolume", nonnegative=True)
        if high < max(open_price, close) or low > min(open_price, close) or high < low:
            raise BridgeError("MT5 returned an invalid native OHLC envelope.", 502)
        return {"timestamp": timestamp, "open": open_price, "high": high, "low": low,
                "close": close, "tickVolume": volume}

    @staticmethod
    def _assert_unique_order(candles: list[dict[str, Any]]) -> None:
        timestamps = [candle["timestamp"] for candle in candles]
        if any(left >= right for left, right in zip(timestamps, timestamps[1:])):
            raise BridgeError("MT5 native candles are not strictly ordered and unique.", 502)


def required_one(query: dict[str, list[str]], name: str) -> str:
    values = query.get(name)
    if values is None or len(values) != 1 or not values[0].strip():
        raise BridgeError(f"{name} must be supplied exactly once.")
    return values[0]


def validate_query_keys(query: dict[str, list[str]], allowed: set[str]) -> None:
    unknown = set(query) - allowed
    if unknown:
        raise BridgeError("Request contains unsupported query parameters.")
    if any(len(values) != 1 for values in query.values()):
        raise BridgeError("Query parameters must not be repeated.")


def parse_optional_range(query: dict[str, list[str]], label: str,
                         max_range: dt.timedelta | None) -> tuple[dt.datetime | None, dt.datetime | None]:
    for key in ("from", "to"):
        if key in query and len(query[key]) != 1:
            raise BridgeError(f"{key} must be supplied exactly once.")
    has_from, has_to = "from" in query, "to" in query
    if has_from != has_to:
        raise BridgeError(f"{label} requires both from and to.")
    if not has_from:
        return None, None
    start = parse_utc(query["from"][0], "from")
    end = parse_utc(query["to"][0], "to")
    if start >= end:
        raise BridgeError("from must be earlier than to.")
    if max_range is not None and end - start > max_range:
        raise BridgeError("Requested range exceeds the seven-day maximum.")
    return start, end


def side_name(value: Any) -> str:
    if value in (0, "0", "buy", "BUY"):
        return "buy"
    if value in (1, "1", "sell", "SELL"):
        return "sell"
    raise BridgeError("MT5 returned an unsupported position side.", 502)


class BridgeHandler(BaseHTTPRequestHandler):
    server_version = f"MT5ReadOnlyBridge/{BRIDGE_VERSION}"
    sys_version = ""

    def log_message(self, format: str, *args: Any) -> None:
        # Request lines can contain account IDs and are intentionally never logged.
        return

    def _json(self, status: int, value: dict[str, Any]) -> None:
        data = json.dumps(value, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        if status == 405:
            self.send_header("Allow", "GET")
        self.end_headers()
        self.wfile.write(data)

    def _dispatch(self) -> None:
        expected = self.server.bridge_service.config["api_key"]
        supplied = self.headers.get("x-mt5-bridge-key")
        if not isinstance(supplied, str) or not hmac.compare_digest(supplied, expected):
            self._json(403, {"error": "Bridge authentication failed."})
            return
        if self.command != "GET":
            self._json(405, {"error": "Only GET requests are supported."})
            return
        try:
            parsed = urlsplit(self.path)
            if parsed.path not in {"/api/health", "/api/account", "/api/symbols",
                                   "/api/rates", "/api/quotes", "/api/positions",
                                   "/api/history"}:
                raise BridgeError("Unknown read-only endpoint.", 404)
            query = parse_qs(parsed.query, keep_blank_values=True, strict_parsing=True)
            endpoint = parsed.path.rsplit("/", 1)[1]
            self._json(200, self.server.bridge_service.handle(endpoint, query))
        except BridgeError as error:
            self._json(error.status, {"error": str(error)})
        except (ValueError, UnicodeError):
            self._json(400, {"error": "Malformed request query."})
        except Exception:
            # Never return terminal details, credentials, or account data on errors.
            self._json(503, {"error": "MT5 bridge request failed safely."})

    do_GET = _dispatch
    do_POST = _dispatch
    do_PUT = _dispatch
    do_PATCH = _dispatch
    do_DELETE = _dispatch
    do_OPTIONS = _dispatch
    do_HEAD = _dispatch


class ReadOnlyHTTPServer(HTTPServer):
    """The stock HTTPServer is synchronous and handles one request at a time."""
    allow_reuse_address = True


def create_server(config: dict[str, Any], mt5_module: Any,
                  host: str = HOST, port: int = PORT) -> ReadOnlyHTTPServer:
    if host != HOST:
        raise ValueError("The bridge may bind only to 127.0.0.1.")
    server = ReadOnlyHTTPServer((HOST, port), BridgeHandler)
    server.bridge_service = BridgeService(config, mt5_module)  # type: ignore[attr-defined]
    return server


def main() -> int:
    parser = argparse.ArgumentParser(description="Authenticated, read-only local MetaTrader 5 bridge")
    parser.add_argument("--config", type=Path, default=config_path())
    args = parser.parse_args()
    try:
        config = load_config(args.config.resolve())
        import MetaTrader5 as mt5  # Installed by the Windows deployment package.
        server = create_server(config, mt5)
    except (BridgeError, ImportError, OSError, ValueError) as error:
        # These startup diagnostics contain only generic config/runtime information.
        print(str(error), file=sys.stderr)
        return 1
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())