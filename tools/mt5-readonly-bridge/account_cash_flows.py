"""Native account accounting evidence. No strategy filter and no trading calls."""
import math
from datetime import timedelta
from bridge import field


def read_account_cash_flows(mt5, account, now, native_utc, axi_offset):
    start = now - timedelta(days=90)
    # MT5 history queries use broker wall time. Pad both sides over DST changes,
    # then qualify every returned timestamp and clip to the exact UTC window.
    query_start = start + axi_offset(start) - timedelta(hours=1)
    query_end = now + axi_offset(now) + timedelta(hours=1)
    window = dict(from_=start.isoformat(), through=now.isoformat(), observedAt=now.isoformat(),
                  complete=False, reason="NATIVE_HISTORY_UNAVAILABLE", returnedCount=None, totalCount=None)
    window["from"] = window.pop("from_")
    result = dict(source="MT5_NATIVE_ACCOUNT_DEALS", readOnly=True,
                  accountId=str(field(account, "login")), currency=field(account, "currency", ""),
                  clock="AXI_SERVER_WALL_TO_UTC", windows=[window], movements=[],
                  excludedTradeTickets=[], exclusions=[])
    try:
        deals = mt5.history_deals_get(query_start, query_end)
        count = mt5.history_deals_total(query_start, query_end)
        if deals is None or not isinstance(count, int) or isinstance(count, bool) or count < 0:
            return result
        window.update(returnedCount=len(deals), totalCount=count)
        if len(deals) != count:
            window["reason"] = "NATIVE_HISTORY_TRUNCATED"
            return result
        tickets = set()
        for d in deals:
            ticket = str(field(d, "ticket"))
            if not ticket.isdigit() or int(ticket) <= 0 or ticket in tickets:
                raise ValueError("INVALID_OR_DUPLICATE_TICKET")
            tickets.add(ticket)
            msc = field(d, "time_msc", 0)
            epoch = msc / 1000 if isinstance(msc, (float, int)) and msc > 0 else field(d, "time")
            at = native_utc(epoch)
            if not start < at <= now:
                continue
            native_type = field(d, "type")
            if not isinstance(native_type, int) or isinstance(native_type, bool):
                raise ValueError("INVALID_NATIVE_TYPE")
            if native_type in (0, 1):
                result["excludedTradeTickets"].append(ticket)
                continue
            if native_type not in range(2, 18):
                result["exclusions"].append("UNKNOWN_NATIVE_TYPE:" + ticket)
                continue
            amounts = {k: field(d, k) for k in ("profit", "commission", "swap", "fee")}
            if not all(isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)
                       for v in amounts.values()):
                raise ValueError("INVALID_NATIVE_AMOUNT")
            amount = sum(amounts.values())
            kind = ("DEPOSIT" if amounts["profit"] >= 0 else "WITHDRAWAL") if native_type == 2 else (
                "CREDIT" if native_type == 3 else "COST" if native_type in (4, 7, 8, 9, 10, 11, 17) else "ADJUSTMENT")
            result["movements"].append(dict(ticket=ticket, nativeType=native_type, kind=kind,
                at=at.isoformat(), nativeTimeMsc=round(epoch * 1000), currency=result["currency"],
                **amounts, amount=amount, balanceEffect=sum(amounts[k] for k in ("commission", "swap", "fee"))
                if native_type == 3 else amount))
        window["complete"] = bool(result["currency"]) and not result["exclusions"]
        window["reason"] = "NATIVE_COUNT_VERIFIED_BOUNDED_WINDOW" if window["complete"] else "EXCLUDED_UNQUALIFIED_DEALS"
    except Exception:
        # Failure is evidence of missing coverage, never evidence of zero flows.
        window["complete"] = False
        window["reason"] = "NATIVE_HISTORY_OR_CLOCK_UNQUALIFIED"
    return result
