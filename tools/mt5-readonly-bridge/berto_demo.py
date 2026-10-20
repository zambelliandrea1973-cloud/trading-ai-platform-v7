"""BERTO-only native DEMO execution. The ordinary HTTP bridge stays read-only."""
import base64
import hashlib
import json
import math
import sqlite3
from datetime import datetime, timedelta, timezone
import calendar
from contextlib import closing
from pathlib import Path

from bridge import BridgeError, field

MAGIC = 868450
PREFIX = "BERTO_"
MAIN_ID = "BERTO_GOLDEN_SETUP"
PROFILES = {MAIN_ID: (MAGIC, PREFIX), "BERTO_VARIANT_2": (868452, "BERTOV2_")}
PROFILES.update({
    "BERTO_DAX_0910": (868453, "BZ3_"), "BERTO_FADE_QQQ": (868454, "BZ4_"),
    "BERTO_GBPUSD_ASIA": (868455, "BZ5_"), "BERTO_NASDAQ_ASIA": (868456, "BZ6_"),
    "BERTO_STRADDLE_QQQ": (868457, "BZ7_"), "BERTO_USDJPY_ASIA": (868458, "BZ8_"),
})
ALLOWED_KEYS = {"strategyId", "action", "requestId", "accountId", "brokerSymbol", "settingsHash",
                "expiresAt", "side", "volume", "entry", "stopLoss", "takeProfit",
                 "riskBudget", "ticket", "sessionExitAt", "orderKind", "entryGroup"}


def positive(value):
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value) and value > 0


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
    if not positive(bid) or not positive(ask) or ask < bid or not -1 <= age <= 5:
        raise BridgeError("Native executable quote is stale or invalid.", 409)


def profile_identity(strategy_id=MAIN_ID):
    if strategy_id not in PROFILES:
        raise BridgeError("Unsupported BERTO variant.", 400)
    return PROFILES[strategy_id]


def ensure_session_schema(journal):
    journal.execute("CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, account TEXT, symbol TEXT, settings TEXT, exit_at TEXT, strategy TEXT DEFAULT 'BERTO_GOLDEN_SETUP')")
    if "strategy" not in {row[1] for row in journal.execute("PRAGMA table_info(sessions)")}:
        journal.execute("ALTER TABLE sessions ADD COLUMN strategy TEXT DEFAULT 'BERTO_GOLDEN_SETUP'")
    if "group_id" not in {row[1] for row in journal.execute("PRAGMA table_info(sessions)")}:
        journal.execute("ALTER TABLE sessions ADD COLUMN group_id TEXT")


def native_state(service, strategy_id=MAIN_ID):
    magic, prefix = profile_identity(strategy_id)
    def read(account):
        mt5 = service.mt5
        from guide_native import mapping, evidence
        symbol = mapping(service, strategy_id)
        if not symbol:
            raise BridgeError("US500 must have an explicit account symbol mapping.", 409)
        info, tick = mt5.symbol_info(symbol), mt5.symbol_info_tick(symbol)
        if info is None or tick is None:
            raise BridgeError("Native US500 quote/contract is unavailable.", 503)
        now = datetime.now(timezone.utc)
        orders, positions = mt5.orders_get(), mt5.positions_get()
        # Native history, like rates, uses the Axi server-wall epoch.
        deals = mt5.history_deals_get(now - timedelta(days=90), now + timedelta(hours=4))
        history_orders = mt5.history_orders_get(now - timedelta(days=90), now + timedelta(hours=4))
        if orders is None or positions is None or deals is None or history_orders is None:
            raise BridgeError("Native order/position/history reconciliation failed.", 503)
        def project(item, names):
            return {name: field(item, name) for name in names}
        own = lambda item: (field(item, "magic") == magic and field(item, "symbol") == symbol
                            and str(field(item, "comment", "")).startswith(prefix))
        owned_positions = {field(d, "position_id") for d in deals if field(d, "magic") == magic}
        return {
            **evidence(service, symbol, strategy_id, info, account),
            "strategyId": strategy_id,
            "accountId": str(field(account, "login")), "environment": "DEMO",
            "observedAt": now.isoformat(), "brokerSymbol": symbol,
            "balance": field(account, "balance"), "freeMargin": field(account, "margin_free"),
            "currency": field(account, "currency"),
            "quote": {"bid": field(tick, "bid"), "ask": field(tick, "ask"),
                      "time": field(tick, "time"), "time_msc": field(tick, "time_msc")},
            "contract": {"minimumLot": field(info, "volume_min"), "lotStep": field(info, "volume_step"),
                         "maximumLot": field(info, "volume_max"),
                         "pointValuePerLot": abs(mt5.order_calc_profit(mt5.ORDER_TYPE_BUY, symbol, 1.0,
                                                                      field(tick, "ask"), field(tick, "ask") - 1) or 0)},
            "orders": [project(o, ("ticket", "type", "price_open", "sl", "tp", "volume_initial", "comment"))
                       for o in orders if own(o)],
            "positions": [project(p, ("ticket", "identifier", "type", "price_open", "sl", "tp",
                                     "volume", "profit", "time", "comment")) for p in positions if own(p)],
            "deals": [project(d, ("ticket", "order", "position_id", "type", "entry", "price", "volume",
                                 "profit", "commission", "swap", "fee", "time", "comment", "magic"))
                      for d in deals if field(d, "magic") == magic or field(d, "position_id") in owned_positions],
            "historyOrders": [project(o, ("ticket", "state", "position_id", "time_done", "comment"))
                              for o in history_orders if own(o)],
            "executionAvailable": bool(getattr(service, "berto_demo_enabled", False)),
        }
    return service._with_terminal(read)


def execute(service, encoded, journal_path):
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
        from guide_native import METHODS
        if body.get("strategyId") not in METHODS and ("orderKind" in body or "entryGroup" in body):
            raise ValueError()
        if "entryGroup" in body and (not isinstance(body["entryGroup"], str) or
                                     len(body["entryGroup"]) != 64 or
                                     any(c not in "0123456789abcdef" for c in body["entryGroup"])):
            raise ValueError()
        if "orderKind" in body and body["orderKind"] not in ("market", "stop", "limit"):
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
        def send(account):
            nonlocal attempted
            mt5 = service.mt5
            if str(field(account, "login")) != body["accountId"] or field(account, "trade_mode") != mt5.ACCOUNT_TRADE_MODE_DEMO:
                raise BridgeError("Only the bound DEMO account may execute BERTO.", 403)
            if "axi" not in (str(field(account, "server", "")) + str(field(account, "company", ""))).lower():
                raise BridgeError("The active terminal is not verified as Axi.", 403)
            if field(account, "trade_allowed") is not True or field(mt5.terminal_info(), "trade_allowed") is not True:
                raise BridgeError("Terminal/account automated trading permission is disabled.", 403)
            from guide_native import mapping, METHODS
            strategy = body.get("strategyId", MAIN_ID)
            guide = METHODS.get(strategy)
            symbol = mapping(service, strategy)
            if body["brokerSymbol"] != symbol:
                raise BridgeError("BERTO execution symbol differs from the explicit US500 mapping.", 409)
            info, tick = mt5.symbol_info(symbol), mt5.symbol_info_tick(symbol)
            if info is None or tick is None:
                raise BridgeError("Native quote/contract is unavailable.", 503)
            request = {"symbol": symbol, "magic": magic, "comment": prefix + body["requestId"][:24]}
            action = body["action"]
            if action == "place":
                # One asset cannot be mixed with manual or other strategy positions.
                positions, pending = mt5.positions_get(symbol=symbol), mt5.orders_get(symbol=symbol)
                if positions is None or pending is None:
                    raise BridgeError("US500 occupancy could not be verified.", 503)
                same_group = False
                if strategy == "BERTO_FADE_QQQ" and body.get("entryGroup"):
                    # Multi-leg trades require native hedging: netting would mix
                    # leg ownership and invalidate the guide's group exits.
                    if field(account, "margin_mode") != getattr(mt5, "ACCOUNT_MARGIN_MODE_RETAIL_HEDGING", 2):
                        raise BridgeError("Fade requires a verified native hedging DEMO account.", 409)
                    group_ids = [r[0] for r in journal.execute(
                        "SELECT id FROM sessions WHERE account=? AND strategy=? AND group_id=?",
                        (body["accountId"], strategy, body["entryGroup"]))]
                    same_group = bool(group_ids) and len(positions) + len(pending) < 3 and all(
                        field(p, "magic") == magic and field(p, "comment") in
                        {prefix + rid[:24] for rid in group_ids} for p in [*positions, *pending])
                if (positions or pending) and not same_group:
                    raise BridgeError("US500 is already occupied by an order or position.", 409)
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
                pip = field(info, "point", 0) * (10 if field(info, "digits") in (3, 5) else 1) if guide and guide[0] in ("GBPUSD", "USDJPY") else 1
                max_spread = guide[1] * pip if guide else 2
                max_chase = 2 if not guide or strategy in ("BERTO_FADE_QQQ", "BERTO_STRADDLE_QQQ") else abs(entry - sl) * 0.5
                if spread < 0 or spread > max_spread or (body.get("orderKind") != "limit" and chase > max_chase):
                    raise BridgeError("BERTO native spread/chase limit exceeded.", 409)
                market = body.get("orderKind") == "market" if guide else chase >= 0
                if guide and body.get("orderKind") == "stop":
                    market = chase >= 0
                limit = guide and body.get("orderKind") == "limit"
                if limit and chase <= 0:
                    raise BridgeError("Limit level already crossed; no historical fill is permitted.", 409)
                if guide and budget > field(account, "balance") * guide[2] / 100 + 0.01:
                    raise BridgeError("Guide risk cap exceeded.", 409)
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
                max_hours = 144 if strategy == "BERTO_USDJPY_ASIA" else 24 if guide else 8
                if session_exit > datetime.now(timezone.utc) + timedelta(hours=max_hours):
                    raise BridgeError("BERTO session expiry is outside today's session.", 409)
                if market and not (field(info, "filling_mode", 0) & 1):
                    raise BridgeError("Axi contract does not support all-or-nothing market fills.", 409)
                if not market and not (field(info, "expiration_mode", 0) & 4):
                    raise BridgeError("Axi contract cannot expire this pending order at session close.", 409)
                request.update(action=mt5.TRADE_ACTION_DEAL if market else mt5.TRADE_ACTION_PENDING,
                               type=side if market else ((mt5.ORDER_TYPE_BUY_LIMIT if buy else mt5.ORDER_TYPE_SELL_LIMIT)
                                                         if limit else (mt5.ORDER_TYPE_BUY_STOP if buy else mt5.ORDER_TYPE_SELL_STOP)),
                               volume=volume, price=price, sl=sl, tp=tp or 0.0, deviation=0,
                               type_time=mt5.ORDER_TIME_GTC if market else mt5.ORDER_TIME_SPECIFIED,
                               type_filling=mt5.ORDER_FILLING_FOK if market else mt5.ORDER_FILLING_RETURN)
                if not market:
                    request["expiration"] = int((session_exit + axi_offset(session_exit)).timestamp())
                journal.execute("INSERT OR IGNORE INTO sessions (id,account,symbol,settings,exit_at,strategy) VALUES (?,?,?,?,?,?)",
                                (body["requestId"], body["accountId"], symbol, body["settingsHash"], session_exit.isoformat(),
                                 body.get("strategyId", MAIN_ID)))
                journal.commit()
                if body.get("entryGroup"):
                    journal.execute("UPDATE sessions SET group_id=? WHERE id=?", (body["entryGroup"], body["requestId"]))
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
                                   sl=sl, tp=body.get("takeProfit", field(position, "tp")) if guide else field(position, "tp"))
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
                raise BridgeError("Native broker preflight rejected the BERTO request.", 409)
            attempted = True
            result = mt5.order_send(request)
            if result is None:
                raise BridgeError("BERTO order outcome uncertain; no automatic resubmission.", 503)
            retcode = field(result, "retcode")
            if retcode not in (mt5.TRADE_RETCODE_DONE, mt5.TRADE_RETCODE_PLACED):
                definite_refusal = retcode in (10004, 10006, 10007, 10013, 10014, 10015, 10016,
                                              10017, 10018, 10019, 10020, 10021, 10022, 10024, 10030, 10035)
                if definite_refusal:
                    # Explicit broker refusal cannot have created a fill.
                    # Retrying protection/exit is safe; opening attempts are
                    # separately recorded as REJECTED by the platform.
                    journal.execute("DELETE FROM intents WHERE id=?", (body["requestId"],))
                    journal.commit()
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
        from guide_native import mapping
        pending, positions = service.mt5.orders_get(), service.mt5.positions_get()
        if pending is None or positions is None:
            raise BridgeError("Local exit occupancy unavailable.", 503)
        def own(item):
            return any(field(item, "magic") == magic and field(item, "symbol") == mapping(service, strategy) and
                       str(field(item, "comment", "")).startswith(prefix) for strategy, (magic, prefix) in PROFILES.items()
                       if strategy in {s[5] for s in due})
        def project(item):
            return {key: field(item, key, 0) for key in ("ticket", "comment", "volume")}
        return {"orders": [project(o) for o in pending if own(o)],
                "positions": [project(p) for p in positions if own(p)]}
    state = service._with_terminal(active)
    for item, action in [(o, "cancel") for o in state["orders"]] + [(p, "close") for p in state["positions"]]:
        session = next((s for s in due if s[5] in PROFILES and
                        item["comment"] == PROFILES[s[5]][1] + s[0][:24]), None)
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
