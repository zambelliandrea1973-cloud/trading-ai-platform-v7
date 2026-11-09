"""Read-only native inputs for internal paper portfolios. No execution imports."""
from datetime import datetime, timezone
from bridge import BridgeError, field, validate_query_keys

METHOD_SYMBOLS = {
    "BERTO_VARIANT_2": "US500", "BERTO_VARIANT_10": "US500", "BERTO_DAX_0910": "DAX", "BERTO_FADE_QQQ": "US500",
    "BERTO_GBPUSD_ASIA": "GBPUSD", "BERTO_NASDAQ_ASIA": "NASDAQ",
    "BERTO_STRADDLE_QQQ": "US500", "BERTO_USDJPY_ASIA": "USDJPY",
}


def handle(service, endpoint, query):
    validate_query_keys(query, {"strategyId", "symbol", "brokerSymbol"} if endpoint == "simulation/market-data" else set())
    def read(account):
        mt5 = service.mt5
        if field(account, "trade_mode") != getattr(mt5, "ACCOUNT_TRADE_MODE_DEMO", 0):
            raise BridgeError("Internal simulation feed requires the paired DEMO account.", 403)
        if endpoint == "simulation/inventory":
            inventory = mt5.symbols_get()
            if inventory is None:
                raise BridgeError("Native symbol inventory unavailable.", 503)
            symbols = []
            for item in inventory[:4000]:
                name = field(item, "name")
                matches = [key for key, mapping in service.config["symbols"].items()
                           if mapping["broker_symbol"] == name]
                symbols.append({"brokerSymbol": name,
                                "description": str(field(item, "description", ""))[:160],
                                **({"symbol": matches[0]} if len(matches) == 1 else {})})
            return {"accountId": str(field(account, "login")), "environment": "DEMO", "symbols": symbols}
        ids = query.get("strategyId", [])
        symbols = query.get("symbol", [])
        shared = bool(symbols)
        if shared and (len(symbols) != 1 or symbols[0] not in set(METHOD_SYMBOLS.values()) or ids):
            raise BridgeError("One supported shared market symbol is required, without strategy identity.", 400)
        if not shared and (len(ids) != 1 or ids[0] not in METHOD_SYMBOLS):
            raise BridgeError("Unknown internal simulation method.", 400)
        strategy = ids[0] if not shared else None
        normalized = symbols[0] if shared else METHOD_SYMBOLS[strategy]
        names = query.get("brokerSymbol", [])
        if names and len(names) != 1:
            raise BridgeError("One exact broker symbol is required.", 400)
        symbol = names[0] if names else service.config["symbols"].get(normalized, {}).get("broker_symbol")
        if not symbol or len(symbol) > 64:
            raise BridgeError("Select an exact native broker symbol for this simulation.", 409)
        info = mt5.symbol_info(symbol)
        if info is None or field(info, "name") != symbol:
            raise BridgeError("The selected broker symbol does not exist.", 409)
        # Explicit selection is only a Market Watch subscription, never an order.
        if not field(info, "visible", True) and not mt5.symbol_select(symbol, True):
            raise BridgeError("Could not subscribe the selected symbol in Market Watch.", 503)
        tick = mt5.symbol_info_tick(symbol)
        if tick is None:
            raise BridgeError("Native quote unavailable.", 503)
        specs = {"m1": ("M1", 2000)}
        if shared or strategy == "BERTO_VARIANT_10":
            specs["h1"] = ("H1", 500)
        if shared or strategy not in ("BERTO_VARIANT_2", "BERTO_VARIANT_10", "BERTO_FADE_QQQ", "BERTO_USDJPY_ASIA"):
            specs["d1"] = ("D1", 70)
        if shared or strategy == "BERTO_DAX_0910":
            specs["m15"] = ("M15", 2500)
        if shared or strategy == "BERTO_STRADDLE_QQQ":
            specs["m5"] = ("M5", 30)
        bars = {"m1": [], "d1": [], "m5": [], "m15": [], "h1": []}
        frame_errors = {}
        cache = getattr(service, "_simulation_history", {})
        for key, (frame, count) in specs.items():
            seconds = {"M1": 60, "M5": 300, "M15": 900, "H1": 3600, "D1": 86400}[frame]
            period = int(field(tick, "time")) // seconds
            cache_key = (str(field(account, "login")), symbol, frame, count, period)
            rows = cache.get(cache_key)
            if rows is None:
                # MT5 shift=1 is the native closed bar, not a candle reconstructed
                # by the platform. Closed histories can be shared by strategies.
                rows = mt5.copy_rates_from_pos(symbol, getattr(mt5, "TIMEFRAME_" + frame), 1, count)
            if rows is None or len(rows) == 0:
                if shared:
                    frame_errors[frame] = "Native candle history unavailable."
                    continue
                raise BridgeError("Native candle history unavailable: " + frame, 503)
            if len(cache) > 32:
                cache.clear()
            cache[cache_key] = rows
            bars[key] = [{"time": int(row["time"]), **{k: float(row[k]) for k in ("open", "high", "low", "close")}} for row in rows]
        service._simulation_history = cache
        # History can take seconds to load. Never reuse the tick obtained before
        # it; neither refresh its timestamp nor loosen the server freshness limit.
        tick = mt5.symbol_info_tick(symbol)
        if tick is None:
            raise BridgeError("Native quote unavailable after history loading.", 503)
        digits, point = field(info, "digits"), field(info, "point")
        pip = point * (10 if digits in (3, 5) else 1) if normalized in ("GBPUSD", "USDJPY") else 1.0
        value = mt5.order_calc_profit(mt5.ORDER_TYPE_BUY, symbol, 1.0, field(tick, "ask"), field(tick, "ask") + 1.0)
        return {"accountId": str(field(account, "login")), "environment": "DEMO", "brokerSymbol": symbol,
                "observedAt": datetime.now(timezone.utc).isoformat(), "currency": field(account, "currency"),
                "bid": field(tick, "bid"), "ask": field(tick, "ask"), "quoteTime": int(field(tick, "time")),
                "pip": pip, "pointValue": abs(value) if value is not None else None,
                "minimumLot": field(info, "volume_min"), "maximumLot": field(info, "volume_max"),
                "lotStep": field(info, "volume_step"), "bars": bars, "frameErrors": frame_errors, "closedBars": True, "readOnly": True}
    return service._with_terminal(read)
