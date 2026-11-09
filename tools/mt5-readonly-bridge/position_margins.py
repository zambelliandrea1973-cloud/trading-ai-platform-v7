"""Independent MT5 margin calculations only. Never reserve funds or place orders."""
import base64
import json
import math
from datetime import datetime, timezone
from bridge import BridgeError, field, validate_query_keys


def positive(value):
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value) and value > 0


def handle(service, query):
    validate_query_keys(query, {"accountId", "items", "native"})
    if any(len(values) != 1 for values in query.values()) or set(query) != {"accountId", "items", "native"}:
        raise BridgeError("Invalid margin calculation query.", 400)
    try:
        encoded = query["items"][0]
        if len(encoded) > 900:
            raise ValueError()
        items = json.loads(base64.b64decode(encoded + "=" * (-len(encoded) % 4), altchars=b"-_", validate=True))
        if not isinstance(items, list) or len(items) > 10 or query["native"][0] not in ("0", "1"):
            raise ValueError()
        keys = set()
        for item in items:
            if (not isinstance(item, list) or len(item) != 4 or
                    not isinstance(item[0], int) or isinstance(item[0], bool) or item[0] < 0 or item[0] in keys or
                    not isinstance(item[1], str) or not 1 <= len(item[1]) <= 64 or
                    item[2] not in ("buy", "sell") or not positive(item[3])):
                raise ValueError()
            keys.add(item[0])
    except (ValueError, TypeError, KeyError):
        raise BridgeError("Invalid margin calculation items.", 400)

    def read(account):
        from berto_demo import MAGIC, PREFIX, native_utc
        mt5 = service.mt5
        observed_at = datetime.now(timezone.utc).isoformat()
        if str(field(account, "login")) != query["accountId"][0]:
            raise BridgeError("Margin calculation account changed.", 409)
        if field(account, "trade_mode") != getattr(mt5, "ACCOUNT_TRADE_MODE_DEMO", 0):
            raise BridgeError("Margin reporting requires the paired DEMO account.", 403)

        def calculate(symbol, side, volume):
            try:
                info = mt5.symbol_info(symbol)
                if info is None or field(info, "name") != symbol or not positive(volume):
                    return None
                minimum, maximum, step = (field(info, k) for k in ("volume_min", "volume_max", "volume_step"))
                if not all(positive(v) for v in (minimum, maximum, step)) or not minimum <= volume <= maximum:
                    return None
                if abs(volume / step - round(volume / step)) > 1e-6:
                    return None
                if not field(info, "visible", True) and not mt5.symbol_select(symbol, True):
                    return None
                tick = mt5.symbol_info_tick(symbol)
                now = datetime.now(timezone.utc)
                if tick is None or not -1 <= (now - native_utc(field(tick, "time"))).total_seconds() <= 10:
                    return None
                price = field(tick, "ask" if side == "buy" else "bid")
                if not positive(price):
                    return None
                margin = mt5.order_calc_margin(mt5.ORDER_TYPE_BUY if side == "buy" else mt5.ORDER_TYPE_SELL,
                                              symbol, volume, price)
                # Zero is valid only when MT5 explicitly returns it.
                return float(margin) if isinstance(margin, (int, float)) and not isinstance(margin, bool) and math.isfinite(margin) and margin >= 0 else None
            except Exception:
                return None

        values = [{"key": key, "margin": calculate(symbol, side, volume)} for key, symbol, side, volume in items]
        native = None
        if query["native"][0] == "1":
            rows = mt5.positions_get()
            if rows is not None:
                symbol = service.config.get("symbols", {}).get("US500", {}).get("broker_symbol")
                own = [p for p in rows if field(p, "magic") == MAGIC and field(p, "symbol") == symbol and
                       str(field(p, "comment", "")).startswith(PREFIX)]
                native = [{"id": str(field(p, "identifier")), "ticket": str(field(p, "ticket")),
                           "margin": calculate(symbol, "buy" if field(p, "type") == mt5.ORDER_TYPE_BUY else "sell",
                                               field(p, "volume"))} for p in own]
        return {"accountId": str(field(account, "login")), "currency": field(account, "currency"),
                "environment": "DEMO", "observedAt": observed_at,
                "source": "MT5_ORDER_CALC_MARGIN", "readOnly": True, "items": values, "native": native}
    return service._with_terminal(read)
