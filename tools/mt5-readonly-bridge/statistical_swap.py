"""Read-only swap expense in deposit currency, using native contract metadata.

MT5 units: https://www.mql5.com/en/book/automation/symbols/symbols_swaps
Annual interest uses 360 banking days. Positive credits never fund PAPER risk.
Reopening modes remain unsupported: they change position lifecycle, not just cost.
"""
import math
from bridge import field
from berto_demo import native_utc
from datetime import datetime, timezone


def finite(value):
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


def convert_expense(mt5, amount, source, target):
    if not source or not target:
        raise ValueError("SWAP_CURRENCY_MISSING: valuta dello swap o del deposito MT5 non verificata.")
    if source == target or amount == 0:
        return amount, {"currency": source, "depositCurrency": target, "rate": 1.}
    symbols = mt5.symbols_get()
    if symbols is None:
        raise ValueError("SWAP_FX_UNAVAILABLE: native currency-pair inventory is unavailable.")
    # Match metadata, never symbol names: suffixes and broker aliases are valid.
    # A risk read must not silently edit the user's Market Watch.
    for info in symbols:
        base, profit = field(info, "currency_base"), field(info, "currency_profit")
        direct = base == source and profit == target
        inverse = base == target and profit == source
        if not (direct or inverse):
            continue
        name = field(info, "name")
        if not field(info, "visible", False):
            continue
        tick = mt5.symbol_info_tick(name)
        bid, ask, stamp = [field(tick, k) for k in ("bid", "ask", "time")]
        if not all(finite(v) and v > 0 for v in (bid, ask, stamp)) or ask < bid:
            continue
        age = (datetime.now(timezone.utc) - native_utc(stamp)).total_seconds()
        if age < -1 or age > 10:
            continue
        # Cost of acquiring the owed source currency: direct ask / inverse bid.
        rate = ask if direct else 1. / bid
        return amount * rate, {"currency": source, "depositCurrency": target,
                               "pair": name, "rate": rate, "quoteTime": stamp}
    raise ValueError("SWAP_FX_UNAVAILABLE: manca una conversione MT5 recente e visibile da "
                     + source + " a " + target + ".")


def swap_expense(mt5, info, account, side, entry, swap_key):
    mode, swap = field(info, "swap_mode"), field(info, swap_key)
    evidence = {"mode": mode, "nativeRate": swap if finite(swap) else None}
    if mode == 0:
        return 0., {**evidence, "basis": "DISABLED"}
    if not finite(swap):
        raise ValueError("SWAP_RATE_UNAVAILABLE: native swap rate is missing or invalid.")
    expense = max(0., -swap)
    if mode == getattr(mt5, "SYMBOL_SWAP_MODE_POINTS", 1):
        point = field(info, "point")
        if not finite(point) or point <= 0:
            raise ValueError("SWAP_POINT_UNAVAILABLE: unità punti MT5 non verificata.")
        if expense == 0:
            return 0., {**evidence, "basis": "POINTS_NATIVE_PROFIT"}
        direction = 1 if side == mt5.ORDER_TYPE_BUY else -1
        loss = mt5.order_calc_profit(side, field(info, "name"), 1., entry,
                                     entry - direction * expense * point)
        if not finite(loss) or loss >= 0:
            raise ValueError("SWAP_POINT_CONVERSION_FAILED: conversione della perdita swap MT5 non verificata.")
        return -loss, {**evidence, "basis": "POINTS_NATIVE_PROFIT"}
    currencies = {
        getattr(mt5, "SYMBOL_SWAP_MODE_CURRENCY_SYMBOL", 2): field(info, "currency_base"),
        getattr(mt5, "SYMBOL_SWAP_MODE_CURRENCY_MARGIN", 3): field(info, "currency_margin"),
        getattr(mt5, "SYMBOL_SWAP_MODE_CURRENCY_DEPOSIT", 4): field(account, "currency"),
    }
    # Some terminals expose the additional profit-currency enumeration.
    profit_mode = getattr(mt5, "SYMBOL_SWAP_MODE_CURRENCY_PROFIT", None)
    if profit_mode is not None:
        currencies[profit_mode] = field(info, "currency_profit")
    if mode in currencies:
        cost, conversion = convert_expense(mt5, expense, currencies[mode], field(account, "currency"))
        return cost, {**evidence, "basis": "NATIVE_CURRENCY", "conversion": conversion}
    if mode in (getattr(mt5, "SYMBOL_SWAP_MODE_INTEREST_CURRENT", 5),
                getattr(mt5, "SYMBOL_SWAP_MODE_INTEREST_OPEN", 6)):
        contract = field(info, "trade_contract_size")
        if not finite(contract) or contract <= 0:
            raise ValueError("SWAP_CONTRACT_UNAVAILABLE: dimensione del contratto MT5 non verificata.")
        # At entry both bases coincide. This is a PAPER cost projection, not a
        # claim about the future rollover price or future broker interest rates.
        amount = expense / 100. * contract * entry / 360.
        cost, conversion = convert_expense(mt5, amount, field(info, "currency_profit"), field(account, "currency"))
        return cost, {**evidence, "basis": "ANNUAL_INTEREST_360_ENTRY_PROJECTION",
                      "price": entry, "contractSize": contract, "conversion": conversion}
    raise ValueError("SWAP_UNSUPPORTED_MODE: modalità swap MT5 " + str(mode)
                     + " non supportata senza cambiare la gestione del ciclo di vita della posizione.")
