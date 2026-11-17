"""BERTO-only native DEMO execution. The ordinary HTTP bridge stays read-only."""
import base64
import hashlib
import json
import math
import sqlite3
import time
from datetime import datetime, timedelta, timezone
import calendar
from contextlib import closing
from pathlib import Path

from bridge import BridgeError, field
from account_cash_flows import read_account_cash_flows

MAGIC = 868450
PREFIX = "BERTO_"
MAIN_ID = "BERTO_GOLDEN_SETUP"
MAX_QUOTE_AGE_SECONDS = 10
PROFILES = {
    MAIN_ID: (MAGIC, PREFIX),
    "BERTO_VARIANT_2": (868452, "BERTOV2_"),
    "BERTO_DAX_0910_DEMO": (868453, "BERTO3_"),
}
NORMALIZED_SYMBOLS = {
    MAIN_ID: "US500",
    "BERTO_VARIANT_2": "US500",
    "BERTO_DAX_0910_DEMO": "DAX",
}
ALLOWED_KEYS = {"strategyId", "action", "requestId", "accountId", "brokerSymbol", "settingsHash",
                "expiresAt", "side", "volume", "entry", "stopLoss", "takeProfit",
                 "riskBudget", "ticket", "sessionExitAt"}


def positive(value):
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value) and value > 0


def preflight_failure_evidence(mt5, checked, request):
    """Allowlisted diagnostics only; never retry or change the broker request."""
    def text(value):
        return " ".join(value.split())[:300] if isinstance(value, str) else None

    def number(value):
        return value if isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value) else None

    code = number(field(checked, "retcode")) if checked is not None else None
    comment = text(field(checked, "comment")) if checked is not None else None
    last_error = None
    if checked is None:
        # Read immediately, before another terminal call can overwrite it.
        try:
            native_error = mt5.last_error()
            if isinstance(native_error, (tuple, list)) and len(native_error) >= 2:
                last_error = {"code": number(native_error[0]), "message": text(native_error[1])}
        except Exception:
            # Diagnostics must never change the refusal or authorize execution.
            pass
    observed_at = datetime.now(timezone.utc).isoformat()
    safe_request = {key: number(request[key]) for key in
                    ("action", "type", "volume", "price", "sl", "tp", "type_filling", "type_time", "expiration")
                    if key in request}
    safe_request["symbol"] = text(request.get("symbol"))
    reason = ("MT5 order_check failed without a result; BERTO request was not sent."
              if checked is None else "Native broker preflight rejected the BERTO request.")
    detail = (f"last_error: {last_error['code']} {last_error['message']}" if last_error else
              f"order_check retcode: {code}; comment: {comment or 'not provided'}")
    reason += (f" {detail}. UTC: {observed_at}; symbol: {safe_request.get('symbol')};"
               f" volume: {safe_request.get('volume')}; price: {safe_request.get('price')};"
               f" SL: {safe_request.get('sl')}; filling: {safe_request.get('type_filling')}.")
    evidence = {"reason": reason, "preflight": {
        "stage": "MT5_ORDER_CHECK", "observedAt": observed_at,
        "retcode": code, "comment": comment, "lastError": last_error, "request": safe_request,
    }}
    if code is not None:
        evidence["retcode"] = code
    return evidence


def axi_offset(moment):
    """Axi follows US DST, independently of the Windows/Rome clock (2007+)."""
    year = moment.year
    if year < 2007:
        raise BridgeError("Unsupported Axi clock date.", 409)
    def sunday(month, ordinal):
        first = datetime(year, month, 1, tzinfo=timezone.utc)
        day = 1 + (calendar.SUNDAY - first.weekday()) % 7 + (ordinal - 1) * 7
        return datetime(year, month, day, tzinfo=timezone.utc)
    start = sunday(3, 2).replace(hour=7)
    end = sunday(11, 1).replace(hour=6)
    return timedelta(hours=3 if start <= moment < end else 2)


def native_utc(epoch):
    wall = datetime.fromtimestamp(epoch, timezone.utc)
    candidates = [wall - timedelta(hours=hours) for hours in (2, 3)
                  if axi_offset(wall - timedelta(hours=hours)) == timedelta(hours=hours)]
    if len(candidates) != 1:
        raise BridgeError("Ambiguous native Axi clock.", 409)
    return candidates[0]


def verify_quote(tick):
    now = datetime.now(timezone.utc)
    age = (now - native_utc(field(tick, "time"))).total_seconds()
    bid, ask = field(tick, "bid"), field(tick, "ask")
    if not positive(bid) or not positive(ask) or ask < bid or not -1 <= age <= MAX_QUOTE_AGE_SECONDS:
        raise BridgeError("Native executable quote is stale or invalid.", 409)


def profile_identity(strategy_id=MAIN_ID):
    if strategy_id not in PROFILES:
        raise BridgeError("Unsupported BERTO variant.", 400)
    return PROFILES[strategy_id]


def profile_symbol(service, strategy_id=MAIN_ID):
    normalized = NORMALIZED_SYMBOLS.get(strategy_id)
    symbol = service.config["symbols"].get(normalized, {}).get("broker_symbol") if normalized else None
    if not symbol:
        raise BridgeError(f"{normalized or 'BERTO'} must have an explicit account symbol mapping.", 409)
    if strategy_id == "BERTO_DAX_0910_DEMO" and symbol == \
            service.config["symbols"].get("US500", {}).get("broker_symbol"):
        raise BridgeError("BERTO 3 DAX must be mapped to a different exact symbol from US500.", 409)
    return normalized, symbol


def ensure_session_schema(journal):
    journal.execute("CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, account TEXT, symbol TEXT, settings TEXT, exit_at TEXT, strategy TEXT DEFAULT 'BERTO_GOLDEN_SETUP')")
    if "strategy" not in {row[1] for row in journal.execute("PRAGMA table_info(sessions)")}:
        journal.execute("ALTER TABLE sessions ADD COLUMN strategy TEXT DEFAULT 'BERTO_GOLDEN_SETUP'")


def native_account_history(service):
    """Independent account-wide read: no executable quote or DEMO trading switch required."""
    return service._with_terminal(lambda account: read_account_cash_flows(
        service.mt5, account, datetime.now(timezone.utc), native_utc, axi_offset))


def native_state(service, strategy_id=MAIN_ID):
    magic, prefix = profile_identity(strategy_id)
    def read(account):
        mt5 = service.mt5
        normalized, symbol = profile_symbol(service, strategy_id)
        info, tick = mt5.symbol_info(symbol), mt5.symbol_info_tick(symbol)
        if info is None or tick is None:
            raise BridgeError(f"Native {normalized} quote/contract is unavailable.", 503)
        now = datetime.now(timezone.utc)
        orders, positions = mt5.orders_get(), mt5.positions_get()
        symbol_orders, symbol_positions = mt5.orders_get(symbol=symbol), mt5.positions_get(symbol=symbol)
        # Native history, like rates, uses the Axi server-wall epoch.
        deals = mt5.history_deals_get(now - timedelta(days=90), now + timedelta(hours=4))
        history_orders = mt5.history_orders_get(now - timedelta(days=90), now + timedelta(hours=4))
        if (orders is None or positions is None or symbol_orders is None or symbol_positions is None
                or deals is None or history_orders is None):
            raise BridgeError("Native order/position/history reconciliation failed.", 503)
        def project(item, names):
            return {name: field(item, name) for name in names}
        own = lambda item: (field(item, "magic") == magic and field(item, "symbol") == symbol
                            and str(field(item, "comment", "")).startswith(prefix))
        owned_positions = {field(d, "position_id") for d in deals
                           if field(d, "magic") == magic and field(d, "symbol") == symbol}
        return {
            "strategyId": strategy_id,
            "normalizedSymbol": normalized,
            "accountId": str(field(account, "login")), "environment": "DEMO",
            "observedAt": now.isoformat(), "brokerSymbol": symbol,
            "balance": field(account, "balance"), "equity": field(account, "equity"),
            "freeMargin": field(account, "margin_free"),
            "currency": field(account, "currency"),
            "marketOccupancy": {"orders": len(symbol_orders), "positions": len(symbol_positions)},
            "accountCashFlows": read_account_cash_flows(mt5, account, now, native_utc, axi_offset),
            "quote": {"bid": field(tick, "bid"), "ask": field(tick, "ask"),
                      "time": field(tick, "time"), "time_msc": field(tick, "time_msc")},
            "contract": {"minimumLot": field(info, "volume_min"), "lotStep": field(info, "volume_step"),
                         "maximumLot": field(info, "volume_max"),
                         "tickSize": field(info, "trade_tick_size"),
                         "digits": field(info, "digits"),
                         "pointValuePerLot": abs(mt5.order_calc_profit(mt5.ORDER_TYPE_BUY, symbol, 1.0,
                                                                      field(tick, "ask"), field(tick, "ask") - 1) or 0)},
            "orders": [project(o, ("ticket", "type", "price_open", "sl", "tp", "volume_initial", "comment"))
                       for o in orders if own(o)],
            "positions": [project(p, ("ticket", "identifier", "type", "price_open", "sl", "tp",
                                     "volume", "profit", "time", "comment")) for p in positions if own(p)],
            "deals": [project(d, ("ticket", "order", "position_id", "type", "entry", "price", "volume",
                                 "profit", "commission", "swap", "fee", "time", "comment", "magic"))
                       for d in deals if field(d, "symbol") == symbol and
                       (field(d, "magic") == magic or field(d, "position_id") in owned_positions)],
            "historyOrders": [project(o, ("ticket", "state", "position_id", "time_done", "comment"))
                              for o in history_orders if own(o)],
            "executionAvailable": bool(getattr(service, "berto_demo_enabled", False)),
        }
    return service._with_terminal(read)


def execute(service, encoded, journal_path, operation_deadline_monotonic=None):
    def require_valid_command():
        if (operation_deadline_monotonic is not None and
                time.monotonic() >= operation_deadline_monotonic):
            raise BridgeError("Outbound command expired before broker execution.", 410)

    require_valid_command()
    if not getattr(service, "berto_demo_enabled", False):
        raise BridgeError("BERTO DEMO is disabled locally. Start AVVIA_BERTO_DEMO.cmd.", 403)
    try:
        if not isinstance(encoded, str) or len(encoded) > 4096:
            raise ValueError()
        body = json.loads(base64.urlsafe_b64decode(encoded + "=" * (-len(encoded) % 4)))
        if not isinstance(body, dict) or set(body) - ALLOWED_KEYS:
            raise ValueError()
        if body["action"] not in ("place", "protect", "close", "cancel"):
            raise ValueError()
        if body.get("strategyId", MAIN_ID) not in PROFILES:
            raise ValueError()
        for key in ("requestId", "settingsHash"):
            if not isinstance(body[key], str) or len(body[key]) != 64 or any(c not in "0123456789abcdef" for c in body[key]):
                raise ValueError()
        expiry = datetime.fromisoformat(body["expiresAt"].replace("Z", "+00:00"))
        if expiry.tzinfo is None:
            raise ValueError()
    except (ValueError, KeyError, TypeError, json.JSONDecodeError):
        raise BridgeError("Invalid BERTO intent.", 400) from None
    if body["accountId"] != service.config["account_id"]:
        raise BridgeError("BERTO account binding mismatch.", 409)
    magic, prefix = profile_identity(body.get("strategyId", MAIN_ID))
    fingerprint = hashlib.sha256(json.dumps({k: v for k, v in body.items() if k != "expiresAt"},
                                           sort_keys=True).encode()).hexdigest()
    journal = sqlite3.connect(str(Path(journal_path)), timeout=10)
    try:
        journal.execute("CREATE TABLE IF NOT EXISTS intents (id TEXT PRIMARY KEY, fingerprint TEXT, result TEXT)")
        ensure_session_schema(journal)
        journal.commit()
        journal.execute("BEGIN IMMEDIATE")
        old = journal.execute("SELECT fingerprint,result FROM intents WHERE id=?", (body["requestId"],)).fetchone()
        if old:
            journal.rollback()
            if old[0] != fingerprint:
                raise BridgeError("BERTO idempotency identity conflicts.", 409)
            if old[1]:
                return json.loads(old[1])
            # Crash/transport uncertainty never produces a second order.
            raise BridgeError("BERTO intent outcome uncertain; reconcile broker state before continuing.", 409)
        now = datetime.now(timezone.utc)
        if expiry <= now or expiry > now + timedelta(seconds=60):
            raise BridgeError("BERTO intent has expired or excessive lifetime.", 409)
        journal.execute("INSERT INTO intents VALUES (?,?,NULL)", (body["requestId"], fingerprint))
        journal.commit()

        attempted = False
        preflight_evidence = {}
        def send(account):
            nonlocal attempted
            mt5 = service.mt5
            if str(field(account, "login")) != body["accountId"] or field(account, "trade_mode") != mt5.ACCOUNT_TRADE_MODE_DEMO:
                raise BridgeError("Only the bound DEMO account may execute BERTO.", 403)
            if "axi" not in (str(field(account, "server", "")) + str(field(account, "company", ""))).lower():
                raise BridgeError("The active terminal is not verified as Axi.", 403)
            if field(account, "trade_allowed") is not True or field(mt5.terminal_info(), "trade_allowed") is not True:
                raise BridgeError("Terminal/account automated trading permission is disabled.", 403)
            strategy_id = body.get("strategyId", MAIN_ID)
            normalized, symbol = profile_symbol(service, strategy_id)
            if body["brokerSymbol"] != symbol:
                raise BridgeError(f"BERTO execution symbol differs from the explicit {normalized} mapping.", 409)
            info, tick = mt5.symbol_info(symbol), mt5.symbol_info_tick(symbol)
            if info is None or tick is None:
                raise BridgeError("Native quote/contract is unavailable.", 503)
            request = {"symbol": symbol, "magic": magic, "comment": prefix + body["requestId"][:24]}
            action = body["action"]
            if action == "place":
                # One asset cannot be mixed with manual or other strategy positions.
                positions, pending = mt5.positions_get(symbol=symbol), mt5.orders_get(symbol=symbol)
                if positions is None or pending is None:
                    raise BridgeError(f"{normalized} occupancy could not be verified.", 503)
                if positions or pending:
                    raise BridgeError(f"{normalized} is already occupied by an order or position.", 409)
                volume, entry, sl = body.get("volume"), body.get("entry"), body.get("stopLoss")
                tp, budget = body.get("takeProfit"), body.get("riskBudget")
                buy = body.get("side") == "buy"
                verify_quote(tick)
                if body.get("side") not in ("buy", "sell") or not all(positive(v) for v in (volume, entry, sl, budget)):
                    raise BridgeError("BERTO volume, risk and protected entry must be valid.", 400)
                if not (sl < entry if buy else sl > entry) or (tp is not None and
                        (not positive(tp) or not (tp > entry if buy else tp < entry))):
                    raise BridgeError("BERTO protection direction is invalid.", 400)
                step = field(info, "volume_step")
                if not positive(step) or volume < field(info, "volume_min") or volume > field(info, "volume_max") or abs(volume / step - round(volume / step)) > 1e-6:
                    raise BridgeError("BERTO volume is outside native contract limits.", 400)
                quote = field(tick, "ask" if buy else "bid")
                spread = field(tick, "ask") - field(tick, "bid")
                chase = (quote - entry) * (1 if buy else -1)
                dax_profile = strategy_id == "BERTO_DAX_0910_DEMO"
                max_spread = 4 if dax_profile else 2
                max_chase = abs(entry - sl) / 2 if dax_profile else 2
                if spread < 0 or spread > max_spread or chase > max_chase:
                    raise BridgeError("BERTO native spread/chase limit exceeded.", 409)
                if dax_profile and (chase < 0 or tp is not None or budget > field(account, "balance") * 0.005 + 0.01):
                    raise BridgeError("BERTO 3 requires a current breakout price, no take profit and risk at or below 0.5%.", 409)
                market = chase >= 0
                if dax_profile and not market:
                    raise BridgeError("BERTO 3 accepts only a current market breakout; no pending order is authorized.", 409)
                price = quote if market else entry
                side = mt5.ORDER_TYPE_BUY if buy else mt5.ORDER_TYPE_SELL
                loss = mt5.order_calc_profit(side, symbol, volume, price, sl)
                margin = mt5.order_calc_margin(side, symbol, volume, price)
                if loss is None or margin is None or abs(loss) > budget + 0.01 or margin > field(account, "margin_free"):
                    raise BridgeError("BERTO verified risk or available margin exceeded.", 409)
                try:
                    session_exit = datetime.fromisoformat(body["sessionExitAt"].replace("Z", "+00:00"))
                    if session_exit.tzinfo is None or session_exit <= datetime.now(timezone.utc):
                        raise ValueError()
                except (KeyError, ValueError, TypeError):
                    raise BridgeError("BERTO session is closed or unresolved.", 409) from None
                if session_exit > datetime.now(timezone.utc) + timedelta(hours=8):
                    raise BridgeError("BERTO session expiry is outside today's session.", 409)
                if market and not (field(info, "filling_mode", 0) & 1):
                    raise BridgeError("Axi contract does not support all-or-nothing market fills.", 409)
                if not market and not (field(info, "expiration_mode", 0) & 4):
                    raise BridgeError("Axi contract cannot expire this pending order at session close.", 409)
                request.update(action=mt5.TRADE_ACTION_DEAL if market else mt5.TRADE_ACTION_PENDING,
                               type=side if market else (mt5.ORDER_TYPE_BUY_STOP if buy else mt5.ORDER_TYPE_SELL_STOP),
                               volume=volume, price=price, sl=sl, tp=tp or 0.0, deviation=0,
                               type_time=mt5.ORDER_TIME_GTC if market else mt5.ORDER_TIME_SPECIFIED,
                               type_filling=mt5.ORDER_FILLING_FOK if market else mt5.ORDER_FILLING_RETURN)
                if not market:
                    request["expiration"] = int((session_exit + axi_offset(session_exit)).timestamp())
                journal.execute("INSERT OR IGNORE INTO sessions (id,account,symbol,settings,exit_at,strategy) VALUES (?,?,?,?,?,?)",
                                (body["requestId"], body["accountId"], symbol, body["settingsHash"], session_exit.isoformat(),
                                 body.get("strategyId", MAIN_ID)))
                journal.commit()
            elif action == "cancel":
                orders = mt5.orders_get(ticket=int(body["ticket"]))
                if not orders or len(orders) != 1 or field(orders[0], "magic") != magic or field(orders[0], "symbol") != symbol:
                    raise BridgeError("BERTO cancellation does not own this order.", 409)
                request.update(action=mt5.TRADE_ACTION_REMOVE, order=int(body["ticket"]))
            else:
                positions = mt5.positions_get(ticket=int(body["ticket"]))
                if not positions or len(positions) != 1 or field(positions[0], "magic") != magic or field(positions[0], "symbol") != symbol:
                    raise BridgeError("BERTO does not own this position.", 409)
                position = positions[0]
                buy = field(position, "type") == mt5.POSITION_TYPE_BUY
                if action == "protect":
                    sl = body.get("stopLoss")
                    old_sl = field(position, "sl")
                    if not positive(sl) or not positive(old_sl) or (sl < old_sl if buy else sl > old_sl):
                        raise BridgeError("BERTO cannot remove or loosen server protection.", 409)
                    request.update(action=mt5.TRADE_ACTION_SLTP, position=int(body["ticket"]),
                                   sl=sl, tp=field(position, "tp"))
                else:
                    verify_quote(tick)
                    if not (field(info, "filling_mode", 0) & 1):
                        raise BridgeError("Axi contract does not support all-or-nothing closure.", 409)
                    request.update(action=mt5.TRADE_ACTION_DEAL, position=int(body["ticket"]),
                                   type=mt5.ORDER_TYPE_SELL if buy else mt5.ORDER_TYPE_BUY,
                                   volume=field(position, "volume"), price=field(tick, "bid" if buy else "ask"),
                                   deviation=0, type_filling=mt5.ORDER_FILLING_FOK)
            checked = mt5.order_check(request)
            if checked is None or field(checked, "retcode") != 0:
                preflight_evidence.update(preflight_failure_evidence(mt5, checked, request))
                raise BridgeError("Native broker preflight rejected the BERTO request.", 409)
            # The transport deadline is rechecked after native queueing and
            # preflight, immediately before the irreversible broker effect.
            require_valid_command()
            if expiry <= datetime.now(timezone.utc):
                raise BridgeError("BERTO intent expired before broker execution.", 410)
            attempted = True
            result = mt5.order_send(request)
            if result is None:
                raise BridgeError("BERTO order outcome uncertain; no automatic resubmission.", 503)
            retcode = field(result, "retcode")
            if retcode not in (mt5.TRADE_RETCODE_DONE, mt5.TRADE_RETCODE_PLACED):
                definite_refusal = retcode in (10004, 10006, 10007, 10013, 10014, 10015, 10016,
                                              10017, 10018, 10019, 10020, 10021, 10022, 10024, 10030, 10035)
                # Persist every attempted native call, including a definite
                # refusal. Losing its ACK must not make the same intent
                # eligible for another order_send after reconnect/restart.
                return {"status": "REJECTED" if definite_refusal else "UNCERTAIN",
                        "requestId": body["requestId"], "accountId": body["accountId"],
                        "retcode": retcode}
            return {"status": "CONFIRMED", "requestId": body["requestId"], "accountId": body["accountId"],
                    "orderId": str(field(result, "order")), "dealId": str(field(result, "deal")),
                    "price": field(result, "price"), "volume": field(result, "volume"), "retcode": retcode}
        try:
            result = service._with_terminal(send)
        except BridgeError as error:
            if attempted:
                raise
            result = {"status": "REJECTED", "requestId": body["requestId"], "accountId": body["accountId"],
                       "reason": str(error)}
            result.update(preflight_evidence)
            # A preflight refusal has no broker side effect. Protection/closure
            # may safely be attempted later with a fresh quote.
            journal.execute("DELETE FROM intents WHERE id=?", (body["requestId"],))
            journal.commit()
            return result
        journal.execute("UPDATE intents SET result=? WHERE id=?", (json.dumps(result), body["requestId"]))
        journal.commit()
        return result
    finally:
        journal.close()


def enforce_session_exit(service):
    """Local close guard also runs without the platform network connection.

    It sends no entries and never re-sends a journalled uncertain request.
    Broker SL and pending expiration remain in force if MT5/PC is offline.
    """
    if not getattr(service, "berto_demo_enabled", False):
        return
    path = service.berto_journal_path
    if not Path(path).exists():
        return
    with closing(sqlite3.connect(str(path), timeout=10)) as journal:
        exists = journal.execute("SELECT name FROM sqlite_master WHERE name='sessions'").fetchone()
        if not exists:
            return
        ensure_session_schema(journal)
        journal.commit()
        sessions = journal.execute("SELECT id,account,symbol,settings,exit_at,strategy FROM sessions").fetchall()
    due = [s for s in sessions if datetime.fromisoformat(s[4]) <= datetime.now(timezone.utc)]
    if not due:
        return
    def active(account):
        pending, positions = service.mt5.orders_get(), service.mt5.positions_get()
        if pending is None or positions is None:
            raise BridgeError("Local exit occupancy unavailable.", 503)
        def own(item):
            return any(field(item, "magic") == magic and
                       field(item, "symbol") == service.config["symbols"].get(NORMALIZED_SYMBOLS[strategy], {}).get("broker_symbol") and
                       str(field(item, "comment", "")).startswith(prefix)
                       for strategy, (magic, prefix) in PROFILES.items())
        def project(item):
            return {key: field(item, key, 0) for key in ("ticket", "comment", "volume", "symbol")}
        return {"orders": [project(o) for o in pending if own(o)],
                "positions": [project(p) for p in positions if own(p)]}
    state = service._with_terminal(active)
    for item, action in [(o, "cancel") for o in state["orders"]] + [(p, "close") for p in state["positions"]]:
        session = next((s for s in due if s[5] in PROFILES and
                        item["comment"] == PROFILES[s[5]][1] + s[0][:24] and
                        item["symbol"] == s[2] and
                        item["ticket"] is not None), None)
        if session is None:
            continue
        identity = hashlib.sha256(f"local-exit:{action}:{item['ticket']}:{item.get('volume', 0)}".encode()).hexdigest()
        intent = {"action": action, "requestId": identity, "accountId": session[1],
                  "brokerSymbol": session[2], "settingsHash": session[3], "ticket": str(item["ticket"]),
                  "expiresAt": (datetime.now(timezone.utc) + timedelta(seconds=15)).isoformat()}
        if session[5] != MAIN_ID:
            intent["strategyId"] = session[5]
        encoded = base64.urlsafe_b64encode(json.dumps(intent).encode()).decode().rstrip("=")
        execute(service, encoded, path)
