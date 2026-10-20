"""Explicit symbol bindings and read-only evidence for the numbered guide methods."""
from datetime import datetime, timezone
from bridge import BridgeError, field

METHODS = {
    "BERTO_DAX_0910": ("DAX", 4.0, 0.5),
    "BERTO_FADE_QQQ": ("US500", 2.0, 3.0),
    "BERTO_GBPUSD_ASIA": ("GBPUSD", 3.0, 0.5),
    "BERTO_NASDAQ_ASIA": ("NASDAQ", 5.0, 0.04),
    "BERTO_STRADDLE_QQQ": ("US500", 2.0, 0.21),
    "BERTO_USDJPY_ASIA": ("USDJPY", 2.0, 0.15),
}


def mapping(service, strategy):
    normalized = METHODS.get(strategy, ("US500",))[0]
    value = service.config["symbols"].get(normalized, {}).get("broker_symbol")
    if not value:
        raise BridgeError(f"Configure an explicit {normalized} broker symbol mapping before qualification.", 409)
    # Never infer a suffix or use another symbol when the configured one fails.
    return value


def evidence(service, symbol, strategy, info, account):
    if strategy not in METHODS:
        return {}
    mt5 = service.mt5
    specs = {"m1": ("M1", 2000), "d1": ("D1", 70)}
    if strategy == "BERTO_DAX_0910":
        specs["m15"] = ("M15", 2500)
    if strategy == "BERTO_STRADDLE_QQQ":
        specs["m5"] = ("M5", 30)
    result = {"m1": [], "d1": [], "m5": [], "m15": []}
    # Only closed bars. D1 uses broker day boundaries, timestamps remain native
    # Axi wall epochs and are converted by the server's qualified clock adapter.
    for key, (frame, count) in specs.items():
        rows = mt5.copy_rates_from_pos(symbol, getattr(mt5, "TIMEFRAME_" + frame), 1, count)
        if rows is None or len(rows) < (20 if key == "d1" else 15 if key == "m5" else 60):
            raise BridgeError(f"Insufficient native {frame} history for {strategy}.", 503)
        result[key] = [{"time": int(row["time"]), **{k: float(row[k]) for k in ("open", "high", "low", "close")}}
                       for row in rows]
    digits, point = field(info, "digits"), field(info, "point")
    pip = point * (10 if digits in (3, 5) else 1) if METHODS[strategy][0] in ("GBPUSD", "USDJPY") else 1.0
    if not isinstance(pip, (float, int)) or pip <= 0:
        raise BridgeError("Native pip size unavailable.", 503)
    return {"guideData": result, "pipSize": pip, "equity": field(account, "equity"),
            "guideExecutionVersion": 1}
