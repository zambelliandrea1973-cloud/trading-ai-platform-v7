"""Dedicated ANDREA10 DEMO boundary. No BERTO consent, identity or journal reuse.

The module is inert unless routed explicitly. Read/preflight do not send orders.
Execution additionally requires andrea10-consent.json in private config storage.
"""
import base64
import hashlib
import json
import math
import sqlite3
import time
from datetime import datetime, timezone, timedelta
from pathlib import Path
from bridge import BridgeError, field

MAGIC = 1081010
PREFIX = "A10_"
SYMBOLS = ("US500", "USTECH")


def number(v, positive=False):
    return type(v) in (int, float) and math.isfinite(v) and (v > 0 if positive else v >= 0)


def decode(encoded):
    try:
        if not isinstance(encoded, str) or len(encoded) > 1800:
            raise ValueError()
        b = json.loads(base64.urlsafe_b64decode(encoded + "=" * (-len(encoded) % 4)))
        allowed = {"action", "requestId", "accountId", "brokerSymbol", "expiresAt", "side",
                   "entry", "stop", "target", "volume", "commissionPerLot", "slippagePoints", "positionId", "riskLimits"}
        if not isinstance(b, dict) or set(b) - allowed or b.get("action") not in ("place", "close", "protect"):
            raise ValueError()
        if b.get("brokerSymbol") not in SYMBOLS or b.get("side") not in ("BUY", "SELL"):
            raise ValueError()
        if not isinstance(b.get("accountId"), str) or not b["accountId"].isdigit():
            raise ValueError()
        if len(b["requestId"]) != 64 or any(c not in "0123456789abcdef" for c in b["requestId"]):
            raise ValueError()
        if not all(number(b.get(k), True) for k in ("entry", "stop", "target", "volume")):
            raise ValueError()
        if not all(number(b.get(k)) for k in ("commissionPerLot", "slippagePoints")):
            raise ValueError()
        expiry = datetime.fromisoformat(b["expiresAt"].replace("Z", "+00:00"))
        if expiry.tzinfo is None:
            raise ValueError()
        b["_expiry"] = expiry.timestamp()
        return b
    except (ValueError, KeyError, TypeError):
        raise BridgeError("Invalid dedicated ANDREA10 intent.", 400) from None


def owned(p):
    return field(p, "magic") == MAGIC and str(field(p, "comment", "")).startswith(PREFIX)


def private_paths(service):
    # config_path is not guaranteed on older bridge service objects. Never infer
    # a different account's private storage from cwd or the public ZIP location.
    directory = getattr(service, "andrea10_storage", None)
    if directory is None:
        raise BridgeError("ANDREA10 private storage is not configured.", 403)
    return Path(directory)


def require_demo(service, account):
    if str(field(account, "login")) != str(service.config["account_id"]) or \
            field(account, "trade_mode") != getattr(service.mt5, "ACCOUNT_TRADE_MODE_DEMO", 0):
        raise BridgeError("ANDREA10 bound DEMO account required; LIVE is disabled.", 403)


def quote(mt5, symbol):
    q = mt5.symbol_info_tick(symbol)
    bid, ask = field(q, "bid"), field(q, "ask")
    # Native time_msc uses Axi server-wall epochs in this bridge contract.
    from berto_demo import native_utc
    raw = field(q, "time_msc", 0) / 1000 or field(q, "time", 0)
    stamp = native_utc(raw).timestamp()
    age = datetime.now(timezone.utc).timestamp() - stamp
    if not number(bid, True) or not number(ask, True) or ask < bid or not -1 <= age <= 10:
        raise BridgeError("ANDREA10 awaits a fresh native bid/ask.", 409)
    return bid, ask


def preflight(service, b, account):
    require_demo(service, account)
    mt5, symbol = service.mt5, b["brokerSymbol"]
    positions, pending = mt5.positions_get(), mt5.orders_get()
    if positions is None or pending is None:
        raise BridgeError("ANDREA10 exposure unavailable.", 503)
    if pending:
        raise BridgeError("ANDREA10 cannot qualify unknown pending-order exposure.", 409)
    if b["action"] == "place" and (any(owned(p) for p in positions) or
                                  any(field(p, "symbol") == symbol for p in positions)):
        raise BridgeError("ANDREA10 position or foreign symbol exposure already exists.", 409)
    info = mt5.symbol_info(symbol)
    if info is None:
        raise BridgeError("ANDREA10 native contract unavailable.", 503)
    minimum, maximum, step = [field(info, k) for k in ("volume_min", "volume_max", "volume_step")]
    v = b["volume"]
    if not all(number(x, True) for x in (minimum, maximum, step)) or not minimum <= v <= maximum or \
            abs(v / step - round(v / step)) > 1e-6:
        raise BridgeError("ANDREA10 volume violates native contract.", 409)
    bid, ask = quote(mt5, symbol)
    sign = 1 if b["side"] == "BUY" else -1
    entry = ask if sign == 1 else bid
    side = mt5.ORDER_TYPE_BUY if sign == 1 else mt5.ORDER_TYPE_SELL
    if b["action"] == "place":
        if sign * (entry - b["stop"]) <= 0 or sign * (b["target"] - entry) <= 0 or \
                abs(entry - b["entry"]) > b["slippagePoints"] + 1e-8:
            raise BridgeError("ANDREA10 protection or entry chase no longer qualifies.", 409)
    loss = mt5.order_calc_profit(side, symbol, v, entry + sign * b["slippagePoints"],
                                 b["stop"] - sign * b["slippagePoints"])
    margin = mt5.order_calc_margin(side, symbol, v, entry)
    equity, balance, free = [field(account, k) for k in ("equity", "balance", "margin_free")]
    if not all(number(x, True) for x in (equity, balance, free, margin)) or loss is None or not math.isfinite(loss):
        raise BridgeError("ANDREA10 exact native risk or margin unavailable.", 503)
    risk = abs(loss) + 2 * b["commissionPerLot"] * v
    from statistical_swap import swap_expense
    try:
        swap, _ = swap_expense(mt5, info, account, side, entry, "swap_long" if sign == 1 else "swap_short")
    except ValueError as exc:
        raise BridgeError("ANDREA10 financing evidence unavailable: " + str(exc), 409) from None
    triple = field(info, "swap_rollover3days")
    if not number(swap) or (swap > 0 and (type(triple) is not int or triple not in (1, 2, 3, 4, 5))):
        raise BridgeError("ANDREA10 native rollover schedule unavailable.", 409)
    native_risk = 0.
    for p in positions:
        psl, volume, psym = field(p, "sl"), field(p, "volume"), field(p, "symbol")
        if not number(psl, True) or not number(volume, True):
            raise BridgeError("Unprotected native exposure blocks ANDREA10 entries.", 409)
        pbid, pask = quote(mt5, psym)
        pside = mt5.ORDER_TYPE_BUY if field(p, "type") == mt5.POSITION_TYPE_BUY else mt5.ORDER_TYPE_SELL
        ploss = mt5.order_calc_profit(pside, psym, volume,
                                      pbid if pside == mt5.ORDER_TYPE_BUY else pask, psl)
        if ploss is None or not math.isfinite(ploss):
            raise BridgeError("Native portfolio risk cannot be measured.", 503)
        native_risk += max(0, -ploss)
    now = datetime.now(timezone.utc)
    from berto_demo import native_utc
    day_start = now.replace(hour=0, minute=0, second=0, microsecond=0)
    deals = mt5.history_deals_get(day_start, now + timedelta(hours=4))
    if deals is None:
        raise BridgeError("ANDREA10 daily realized results unavailable.", 503)
    deals = [d for d in deals if day_start <= native_utc(field(d, "time")) <= now]
    realized = sum(sum(float(field(d, k, 0)) for k in ("profit", "commission", "swap", "fee"))
                   for d in deals if field(d, "type") in (mt5.DEAL_TYPE_BUY, mt5.DEAL_TYPE_SELL))
    if not math.isfinite(realized) or any(field(d, "type") not in (mt5.DEAL_TYPE_BUY, mt5.DEAL_TYPE_SELL) for d in deals):
        raise BridgeError("ANDREA10 daily cash-flow baseline needs explicit reconciliation.", 409)
    baseline = balance - realized
    if not number(baseline, True):
        raise BridgeError("ANDREA10 daily risk baseline unavailable.", 503)
    daily_loss = 100 * max(0, -(realized + min(0, equity - balance))) / baseline
    if b["action"] == "place" and (risk > min(equity, balance) * .0025 + 1e-8 or margin > free):
        raise BridgeError("ANDREA10 native risk exceeds 0.25% or free margin.", 409)
    return {"riskAmount": risk, "margin": margin, "freeMargin": free, "equity": min(equity, balance),
            "nativeRisk": native_risk, "nativeProtected": True, "dailyLossPct": daily_loss,
            "openPositionCount": len(positions), "exposureSymbols": [field(p, "symbol") for p in positions],
            "swapPerLotPerDay": swap, "swapTripleDay": triple if triple in (1, 2, 3, 4, 5) else 3,
            "observedAt": now.isoformat(), "entry": entry}


def state(service):
    def read(account):
        require_demo(service, account)
        positions, orders = service.mt5.positions_get(), service.mt5.orders_get()
        if positions is None or orders is None:
            raise BridgeError("ANDREA10 native state unavailable.", 503)
        now = datetime.now(timezone.utc)
        # Deals include only this dedicated magic. Positions are never inferred
        # closed from a timeout or from a different account.
        deals = service.mt5.history_deals_get(now - timedelta(days=366), now + timedelta(hours=4))
        if deals is None:
            raise BridgeError("ANDREA10 reconciliation history unavailable.", 503)
        position_ids = {field(d, "position_id") for d in deals if field(d, "magic") == MAGIC}
        from berto_demo import native_utc
        return {"accountId": str(field(account, "login")), "environment": "DEMO",
                "observedAt": now.isoformat(),
                "positions": [{k: field(p, k) for k in ("ticket", "identifier", "symbol", "type", "volume",
                                                        "price_open", "sl", "tp", "profit", "comment")}
                              for p in positions if owned(p)],
                "orders": [{k: field(o, k) for k in ("ticket", "symbol", "comment")} for o in orders if owned(o)],
                "deals": [{**{k: field(d, k) for k in ("ticket", "position_id", "entry", "volume", "profit",
                                                      "commission", "swap", "fee", "comment")},
                           "time": native_utc(field(d, "time")).timestamp()}
                          for d in deals if field(d, "magic") == MAGIC or field(d, "position_id") in position_ids]}
    return service._with_terminal(read)


def execute(service, encoded, deadline=None):
    b = decode(encoded)
    storage = private_paths(service)
    try:
        consent = json.loads((storage / "andrea10-consent.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        raise BridgeError("Dedicated ANDREA10 local DEMO consent is missing; BERTO consent is not applicable.", 403) from None
    if consent != {"botId": "ANDREA10", "accountId": str(service.config["account_id"]), "demo": True}:
        raise BridgeError("ANDREA10 local consent does not match this account.", 403)
    if datetime.now(timezone.utc).timestamp() >= b["_expiry"] or \
            b["_expiry"] - datetime.now(timezone.utc).timestamp() > 15 or \
            (deadline is not None and time.monotonic() >= deadline):
        raise BridgeError("ANDREA10 command expired; never resend automatically.", 410)
    fingerprint = hashlib.sha256(json.dumps({k: v for k, v in b.items()
                                            if k not in ("_expiry", "expiresAt")}, sort_keys=True).encode()).hexdigest()
    journal = sqlite3.connect(str(storage / "andrea10-orders.sqlite3"), timeout=5)
    try:
        journal.execute("CREATE TABLE IF NOT EXISTS intents (id TEXT PRIMARY KEY, fingerprint TEXT, result TEXT)")
        journal.commit()
        journal.execute("BEGIN IMMEDIATE")
        old = journal.execute("SELECT fingerprint,result FROM intents WHERE id=?", (b["requestId"],)).fetchone()
        if old:
            journal.rollback()
            if old[0] != fingerprint:
                raise BridgeError("ANDREA10 intent identity conflict.", 409)
            if old[1]:
                return json.loads(old[1])
            raise BridgeError("ANDREA10 outcome uncertain: reconcile; do not resend.", 409)
        # Persist before any broker side effect, even across process failure.
        journal.execute("INSERT INTO intents VALUES (?,?,NULL)", (b["requestId"], fingerprint))
        journal.commit()

        send_started = False

        def send(account):
            nonlocal send_started
            require_demo(service, account)
            if b["accountId"] != str(service.config["account_id"]):
                raise BridgeError("ANDREA10 intent account binding mismatch.", 409)
            mt5 = service.mt5
            if not field(account, "trade_allowed") or not field(account, "trade_expert") or \
                    not field(mt5.terminal_info(), "trade_allowed"):
                raise BridgeError("ANDREA10 automated trading is not authorized by MT5.", 403)
            if b["action"] == "place":
                # Without modifying BERTO, same-symbol future entries cannot be
                # made independent on a netting account. Refuse rather than
                # silently merge, reduce or reverse another bot's exposure.
                if field(account, "margin_mode") != getattr(mt5, "ACCOUNT_MARGIN_MODE_RETAIL_HEDGING", 2):
                    raise BridgeError("ANDREA10 DEMO requires a hedging account for independent bot ownership; netting is blocked.", 409)
                proof = preflight(service, b, account)
                # A second terminal-side risk ceiling is conservative; server
                # Risk Brain may impose stricter account-wide limits.
                limits = b.get("riskLimits", {})
                if set(limits) != {"riskPerTradePct", "dailyLossPct", "openExposurePct", "positionCount"} or \
                        not all(number(v, True) for v in limits.values()):
                    raise BridgeError("Dedicated server Risk Brain limits are required.", 403)
                if proof["dailyLossPct"] >= min(2, limits["dailyLossPct"]) or \
                        100 * (proof["nativeRisk"] + proof["riskAmount"]) / proof["equity"] > min(5, limits["openExposurePct"]) or \
                        100 * proof["riskAmount"] / proof["equity"] > min(.25, limits["riskPerTradePct"]) or \
                        proof["openPositionCount"] >= min(3, limits["positionCount"]):
                    raise BridgeError("ANDREA10 terminal portfolio-risk ceiling reached.", 409)
            bid, ask = quote(mt5, b["brokerSymbol"])
            sign = 1 if b["side"] == "BUY" else -1
            request = {"action": mt5.TRADE_ACTION_DEAL, "symbol": b["brokerSymbol"], "volume": b["volume"],
                       "type": mt5.ORDER_TYPE_BUY if sign == 1 else mt5.ORDER_TYPE_SELL,
                       "price": ask if sign == 1 else bid, "magic": MAGIC,
                       "comment": PREFIX + b["requestId"][:20], "type_time": mt5.ORDER_TIME_GTC,
                       "type_filling": mt5.ORDER_FILLING_FOK}
            if b["action"] == "place":
                info = mt5.symbol_info(b["brokerSymbol"])
                if not (field(info, "filling_mode", 0) & getattr(mt5, "SYMBOL_FILLING_FOK", 1)):
                    raise BridgeError("ANDREA10 requires native fill-or-kill support.", 409)
                distance = sign * (request["price"] - b["stop"])
                digits = field(info, "digits")
                if type(digits) is not int or not 0 <= digits <= 10:
                    raise BridgeError("ANDREA10 native price precision unavailable.", 409)
                request.update(sl=b["stop"], tp=round(request["price"] + sign * distance, digits))
            else:
                rows = mt5.positions_get(ticket=int(b.get("positionId", "0")))
                if rows is None or len(rows) != 1 or not owned(rows[0]) or \
                        field(rows[0], "symbol") != b["brokerSymbol"] or \
                        field(rows[0], "volume") != b["volume"]:
                    raise BridgeError("ANDREA10 close target is not its own verified position.", 409)
                same_side = (field(rows[0], "type") == mt5.POSITION_TYPE_BUY) == (b["side"] == "BUY")
                if b["action"] == "close":
                    if same_side:
                        raise BridgeError("ANDREA10 close direction is invalid.", 409)
                    request["position"] = int(b["positionId"])
                else:
                    actual = field(rows[0], "price_open")
                    sl = field(rows[0], "sl")
                    if not same_side or sl != b["stop"] or not number(actual, True) or sign * (actual - sl) <= 0:
                        raise BridgeError("ANDREA10 protection may only re-anchor TP, never change the stop.", 409)
                    request = {"action": mt5.TRADE_ACTION_SLTP, "symbol": b["brokerSymbol"],
                               "position": int(b["positionId"]), "sl": sl,
                               "tp": round(actual + sign * abs(actual - sl),
                                           field(mt5.symbol_info(b["brokerSymbol"]), "digits")), "magic": MAGIC}
            check = mt5.order_check(request)
            if check is None or field(check, "retcode") != 0:
                raise BridgeError("ANDREA10 native order_check rejected the request.", 409)
            if datetime.now(timezone.utc).timestamp() >= b["_expiry"] or \
                    (deadline is not None and time.monotonic() >= deadline):
                raise BridgeError("ANDREA10 expired before native send.", 410)
            send_started = True
            result = mt5.order_send(request)
            if result is None:
                raise BridgeError("ANDREA10 send outcome uncertain; reconcile.", 503)
            return {"retcode": field(result, "retcode"), "order": str(field(result, "order")),
                    "deal": str(field(result, "deal")), "price": field(result, "price"),
                    "volume": field(result, "volume"), "requestId": b["requestId"]}
        try:
            result = service._with_terminal(send)
        except BridgeError as exc:
            if send_started:
                raise
            # A native refusal BEFORE order_send is proven not sent, unlike a
            # transport timeout after dispatch. It must not freeze future signals.
            result = {"outcome": "NOT_SENT", "reason": str(exc), "requestId": b["requestId"]}
        journal.execute("UPDATE intents SET result=? WHERE id=?", (json.dumps(result), b["requestId"]))
        journal.commit()
        return result
    finally:
        journal.close()
