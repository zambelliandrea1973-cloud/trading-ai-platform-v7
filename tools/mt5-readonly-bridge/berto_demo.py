"""BERTO-only native DEMO execution. The ordinary HTTP bridge stays read-only."""
import base64
import hashlib
import json
import math
import sqlite3
from datetime import datetime, timedelta, timezone
from pathlib import Path

from bridge import BridgeError, field

MAGIC = 868450
PREFIX = "BERTO_"
ALLOWED_KEYS = {"action", "requestId", "accountId", "brokerSymbol", "settingsHash",
                "expiresAt", "side", "volume", "entry", "stopLoss", "takeProfit",
                "riskBudget", "ticket", "sessionExitAt"}


def positive(value):
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value) and value > 0


def native_state(service):
    def read(account):
        mt5 = service.mt5
        symbol = service.config["symbols"].get("US500", {}).get("broker_symbol")
        if not symbol:
            raise BridgeError("US500 must have an explicit account symbol mapping.", 409)
        info, tick = mt5.symbol_info(symbol), mt5.symbol_info_tick(symbol)
        if info is None or tick is None:
            raise BridgeError("Native US500 quote/contract is unavailable.", 503)
        now = datetime.now(timezone.utc)
        orders, positions = mt5.orders_get(), mt5.positions_get()
        deals = mt5.history_deals_get(now - timedelta(days=7), now + timedelta(days=1))
        if orders is None or positions is None or deals is None:
            raise BridgeError("Native order/position/history reconciliation failed.", 503)
        def project(item, names):
            return {name: field(item, name) for name in names}
        own = lambda item: field(item, "magic") == MAGIC and str(field(item, "comment", "")).startswith(PREFIX)
        owned_positions = {field(d, "position_id") for d in deals if field(d, "magic") == MAGIC}
        return {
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
                      for d in deals if field(d, "magic") == MAGIC or field(d, "position_id") in owned_positions],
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
        for key in ("requestId", "settingsHash"):
            if len(body[key]) != 64 or any(c not in "0123456789abcdef" for c in body[key]):
                raise ValueError()
        expiry = datetime.fromisoformat(body["expiresAt"].replace("Z", "+00:00"))
        if expiry.tzinfo is None:
            raise ValueError()
    except (ValueError, KeyError, TypeError, json.JSONDecodeError):
        raise BridgeError("Invalid BERTO intent.", 400) from None
    if body["accountId"] != service.config["account_id"]:
        raise BridgeError("BERTO account binding mismatch.", 409)
    fingerprint = hashlib.sha256(json.dumps({k: v for k, v in body.items() if k != "expiresAt"},
                                           sort_keys=True).encode()).hexdigest()
    journal = sqlite3.connect(str(Path(journal_path)), timeout=10)
    try:
        journal.execute("CREATE TABLE IF NOT EXISTS intents (id TEXT PRIMARY KEY, fingerprint TEXT, result TEXT)")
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
            symbol = service.config["symbols"].get("US500", {}).get("broker_symbol")
            if body["brokerSymbol"] != symbol:
                raise BridgeError("BERTO execution symbol differs from the explicit US500 mapping.", 409)
            info, tick = mt5.symbol_info(symbol), mt5.symbol_info_tick(symbol)
            if info is None or tick is None:
                raise BridgeError("Native quote/contract is unavailable.", 503)
            request = {"symbol": symbol, "magic": MAGIC, "comment": PREFIX + body["requestId"][:24]}
            action = body["action"]
            if action == "place":
                # One asset cannot be mixed with manual or other strategy positions.
                if mt5.positions_get(symbol=symbol) or mt5.orders_get(symbol=symbol):
                    raise BridgeError("US500 is already occupied by an order or position.", 409)
                volume, entry, sl = body.get("volume"), body.get("entry"), body.get("stopLoss")
                tp, budget = body.get("takeProfit"), body.get("riskBudget")
                buy = body.get("side") == "buy"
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
                if spread < 0 or spread > 2 or chase > 2:
                    raise BridgeError("BERTO native spread/chase limit exceeded.", 409)
                market = chase >= 0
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
                if not market and not (field(info, "expiration_mode", 0) & 4):
                    raise BridgeError("Axi contract cannot expire this pending order at session close.", 409)
                request.update(action=mt5.TRADE_ACTION_DEAL if market else mt5.TRADE_ACTION_PENDING,
                               type=side if market else (mt5.ORDER_TYPE_BUY_STOP if buy else mt5.ORDER_TYPE_SELL_STOP),
                               volume=volume, price=price, sl=sl, tp=tp or 0.0, deviation=0,
                               type_time=mt5.ORDER_TIME_GTC if market else mt5.ORDER_TIME_SPECIFIED,
                               type_filling=mt5.ORDER_FILLING_FOK if market else mt5.ORDER_FILLING_RETURN)
                if not market:
                    request["expiration"] = int(session_exit.timestamp())
            elif action == "cancel":
                orders = mt5.orders_get(ticket=int(body["ticket"]))
                if not orders or len(orders) != 1 or field(orders[0], "magic") != MAGIC or field(orders[0], "symbol") != symbol:
                    raise BridgeError("BERTO cancellation does not own this order.", 409)
                request.update(action=mt5.TRADE_ACTION_REMOVE, order=int(body["ticket"]))
            else:
                positions = mt5.positions_get(ticket=int(body["ticket"]))
                if not positions or len(positions) != 1 or field(positions[0], "magic") != MAGIC or field(positions[0], "symbol") != symbol:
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
                return {"status": "REJECTED", "requestId": body["requestId"], "accountId": body["accountId"],
                        "retcode": retcode}
            return {"status": "CONFIRMED", "requestId": body["requestId"], "accountId": body["accountId"],
                    "orderId": str(field(result, "order")), "dealId": str(field(result, "deal")),
                    "price": field(result, "price"), "volume": field(result, "volume"), "retcode": retcode}
        try:
            result = service._with_terminal(send)
        except BridgeError:
            if attempted:
                raise
            result = {"status": "REJECTED", "requestId": body["requestId"], "accountId": body["accountId"],
                      "reason": "Native DEMO preflight refused this intent; no order was sent."}
        journal.execute("UPDATE intents SET result=? WHERE id=?", (json.dumps(result), body["requestId"]))
        journal.commit()
        return result
    finally:
        journal.close()
