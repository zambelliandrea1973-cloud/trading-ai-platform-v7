"""Andrea9 native H1/H4 and MT5 risk calculations. This module never sends orders."""
import math
from datetime import datetime, timezone
from bridge import BridgeError, field, validate_query_keys
from statistical_swap import swap_expense


def positive(value):
    return isinstance(value, (int, float)) and math.isfinite(value) and value > 0


def handle(service, query):
    validate_query_keys(query, {"symbol", "brokerSymbol", "riskBudget", "atrPeriod", "stopAtr", "slippageAtr", "commissionPerLot"})

    def one(key):
        values = query.get(key, [])
        if len(values) != 1:
            raise BridgeError("One statistical read parameter is required: " + key, 400)
        return values[0]

    normalized, symbol = one("symbol"), one("brokerSymbol")
    if normalized not in ("US500", "NASDAQ") or not symbol or len(symbol) > 64:
        raise BridgeError("Andrea9 only reads the selected US500 / Nasdaq contract.", 400)
    try:
        budget = float(one("riskBudget"))
        period = int(one("atrPeriod"))
        stop_atr, slip_atr, commission = [float(one(k)) for k in ("stopAtr", "slippageAtr", "commissionPerLot")]
    except (ValueError, TypeError) as exc:
        raise BridgeError("Invalid statistical risk parameters.", 400) from exc
    if not (positive(budget) and 5 <= period <= 50 and 1 <= stop_atr <= 3 and
            .01 <= slip_atr <= .1 and math.isfinite(commission) and 0 <= commission <= 100):
        raise BridgeError("Statistical risk parameters exceed approved limits.", 400)

    def read(account):
        mt5 = service.mt5
        equity, balance, free = [field(account, key) for key in ("equity", "balance", "margin_free")]
        if field(account, "trade_mode") != getattr(mt5, "ACCOUNT_TRADE_MODE_DEMO", 0) or field(account, "currency") != "EUR":
            raise BridgeError("Andrea9 requires the existing EUR DEMO account.", 403)
        if not all(positive(v) for v in (equity, balance, free)):
            raise BridgeError("Account equity or available margin cannot be verified.", 503)
        budget_capped = min(budget, equity * .005)
        info = mt5.symbol_info(symbol)
        if info is None or field(info, "name") != symbol:
            raise BridgeError("Selected statistical symbol does not exist.", 409)
        if not field(info, "visible", True) and not mt5.symbol_select(symbol, True):
            raise BridgeError("Native Market Watch subscription failed.", 503)
        bars = {}
        for key, frame, count in (("m1", "M1", 2000), ("h1", "H1", 500), ("h4", "H4", 300)):
            native = getattr(mt5, "TIMEFRAME_" + frame, None)
            if native is None:
                raise BridgeError("MT5 native timeframe unavailable: " + frame, 503)
            # Shift 1 excludes the current MT5 forming bar. No aggregation.
            values = mt5.copy_rates_from_pos(symbol, native, 1, count)
            if values is None or len(values) < (2 if key == "m1" else 220):
                raise BridgeError("Native closed history incomplete: " + frame, 503)
            bars[key] = [{k: (int(row[k]) if k == "time" else float(row[k]))
                          for k in ("time", "open", "high", "low", "close")} for row in values]
        ranges = [max(b["high"] - b["low"], abs(b["high"] - bars["h1"][i]["close"]),
                      abs(b["low"] - bars["h1"][i]["close"])) for i, b in enumerate(bars["h1"][1:])]
        atr = sum(ranges[:period]) / period
        for value in ranges[period:]:
            atr = (atr * (period - 1) + value) / period
        if not positive(atr):
            raise BridgeError("Native ATR cannot be calculated.", 503)
        tick = mt5.symbol_info_tick(symbol)  # Quote after the potentially slow history reads.
        if tick is None or not all(positive(field(tick, k)) for k in ("bid", "ask", "time")):
            raise BridgeError("Native statistical quote unavailable.", 503)
        bid, ask = field(tick, "bid"), field(tick, "ask")
        minimum, maximum, step = [field(info, k) for k in ("volume_min", "volume_max", "volume_step")]
        if ask < bid or not all(positive(v) for v in (minimum, maximum, step)):
            raise BridgeError("Native spread or lot constraints unavailable.", 503)
        point_value = mt5.order_calc_profit(mt5.ORDER_TYPE_BUY, symbol, 1., ask, ask + 1.)
        if not positive(point_value):
            raise BridgeError("MT5 P&L conversion unavailable.", 503)
        checks = {}
        for name, side, entry, direction, swap_key in (
                ("buy", mt5.ORDER_TYPE_BUY, ask, 1, "swap_long"),
                ("sell", mt5.ORDER_TYPE_SELL, bid, -1, "swap_short")):
            entry += direction * slip_atr * atr
            stop = entry - direction * stop_atr * atr
            unit_loss = mt5.order_calc_profit(side, symbol, 1., entry, stop)
            if unit_loss is None or not isinstance(unit_loss, (int, float)) or not math.isfinite(unit_loss) or unit_loss >= 0:
                checks[name] = {"ready": False, "reason": "MT5_LOSS_UNVERIFIED: native stop-loss calculation is unavailable or not negative.",
                                "swapMode": field(info, "swap_mode")}
                continue
            try:
                swap_day, swap_evidence = swap_expense(mt5, info, account, side, entry, swap_key)
                if not math.isfinite(swap_day) or swap_day < 0:
                    raise ValueError("SWAP_INVALID_COST: native swap conversion produced an invalid expense.")
            except ValueError as exc:
                checks[name] = {"ready": False, "reason": str(exc), "swapMode": field(info, "swap_mode")}
                continue
            # Explicit conservative PAPER costs, not a claim of actual broker fills.
            reserve = 2 * commission + 2 * slip_atr * atr * point_value + 30 * swap_day
            unit_risk = abs(unit_loss) + reserve
            volume = min(maximum, math.floor((budget_capped / unit_risk + 1e-10) / step) * step)
            volume = round(volume, 8)
            if volume < minimum:
                checks[name] = {"ready": False, "reason": "Minimum lot exceeds the risk budget."}
                continue
            loss = mt5.order_calc_profit(side, symbol, volume, entry, stop)
            margin = mt5.order_calc_margin(side, symbol, volume, entry)
            ready = loss is not None and margin is not None and math.isfinite(loss) and positive(margin) and margin <= free
            total_risk = abs(loss) + reserve * volume if ready else None
            ready = ready and total_risk <= budget_capped + .00000001
            checks[name] = {"ready": bool(ready), "reason": None if ready else "MT5 risk or free margin check failed.",
                            "entry": entry, "stop": stop, "volume": volume, "lossAtStop": abs(loss) if loss is not None else None,
                            "riskAmount": total_risk, "margin": margin, "swapPerLotPerDay": swap_day,
                            "swapEvidence": swap_evidence}
        exposure = mt5.positions_get()
        pending = mt5.orders_get()
        if exposure is None or pending is None:
            raise BridgeError("Native account exposure cannot be verified.", 503)
        aggregate = 0.
        protected = True
        symbols = []
        for p in exposure:
            name, sl, volume = [field(p, key) for key in ("symbol", "sl", "volume")]
            symbols.append(name)
            quote = mt5.symbol_info_tick(name)
            buy = field(p, "type") == getattr(mt5, "POSITION_TYPE_BUY", 0)
            if field(p, "type") not in (getattr(mt5, "POSITION_TYPE_BUY", 0), getattr(mt5, "POSITION_TYPE_SELL", 1)) or quote is None or not positive(sl) or not positive(volume):
                protected = False
                continue
            loss = mt5.order_calc_profit(mt5.ORDER_TYPE_BUY if buy else mt5.ORDER_TYPE_SELL,
                                         name, volume, field(quote, "bid" if buy else "ask"), sl)
            if loss is None or not math.isfinite(loss):
                protected = False
            else:
                aggregate += max(0., -loss)
        for p in pending:
            name, sl, volume, entry = [field(p, key) for key in ("symbol", "sl", "volume_current", "price_open")]
            symbols.append(name)
            buy = field(p, "type") in (getattr(mt5, "ORDER_TYPE_BUY_LIMIT", 2), getattr(mt5, "ORDER_TYPE_BUY_STOP", 4),
                                       getattr(mt5, "ORDER_TYPE_BUY_STOP_LIMIT", 6))
            if field(p, "type") not in (2, 3, 4, 5, 6, 7) or not all(positive(v) for v in (sl, volume, entry)):
                protected = False
                continue
            loss = mt5.order_calc_profit(mt5.ORDER_TYPE_BUY if buy else mt5.ORDER_TYPE_SELL, name, volume, entry, sl)
            if loss is None or not math.isfinite(loss):
                protected = False
            else:
                aggregate += max(0., -loss)
        # Refresh once again: risk/exposure calculations must not relabel an old quote as fresh.
        return {"accountId": str(field(account, "login")), "environment": "DEMO", "currency": "EUR",
                "readOnly": True, "source": "MT5_NATIVE_STATISTICAL_V1", "brokerSymbol": symbol,
                "observedAt": datetime.now(timezone.utc).isoformat(), "quoteTime": int(field(tick, "time")),
                "bid": bid, "ask": ask, "pointValue": point_value, "atr": atr, "riskBudget": budget_capped,
                "minimumLot": minimum, "maximumLot": maximum, "lotStep": step, "bars": bars,
                "accountEquity": equity, "accountBalance": balance, "freeMargin": free,
                "nativeRisk": aggregate, "nativeProtected": protected, "exposureSymbols": symbols,
                "riskChecks": checks, "costModel": "PAPER_CONSERVATIVE_SLIPPAGE_COMMISSION_SWAP"}
    return service._with_terminal(read)
