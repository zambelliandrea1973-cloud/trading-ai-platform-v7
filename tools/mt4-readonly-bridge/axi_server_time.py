"""Axi MT4 server-time conversion without external time-zone packages.

Axi's MetaTrader server clock follows New York time plus seven hours
(GMT+2 in the northern winter, GMT+3 while US daylight saving applies).
The US rule since 2007: DST starts on the second Sunday of March at 02:00
local standard time and ends on the first Sunday of November at 02:00 local
daylight time. Wall times that do not exist or that occur twice are refused
rather than guessed.
"""

from __future__ import annotations

import datetime as dt

SERVER_MINUS_NEW_YORK = dt.timedelta(hours=7)
UTC = dt.timezone.utc


class AmbiguousServerTime(ValueError):
    """Raised for server wall times that do not map to exactly one UTC instant."""


def _nth_sunday(year: int, month: int, n: int) -> dt.date:
    first = dt.date(year, month, 1)
    offset = (6 - first.weekday()) % 7
    return first + dt.timedelta(days=offset + 7 * (n - 1))


def _dst_bounds_utc(year: int) -> tuple[dt.datetime, dt.datetime]:
    start = _nth_sunday(year, 3, 2)
    end = _nth_sunday(year, 11, 1)
    # 02:00 EST = 07:00 UTC; 02:00 EDT = 06:00 UTC.
    return (dt.datetime(start.year, start.month, start.day, 7, tzinfo=UTC),
            dt.datetime(end.year, end.month, end.day, 6, tzinfo=UTC))


def new_york_offset_hours(instant: dt.datetime) -> int:
    """UTC offset of New York (−4 or −5) at an aware UTC instant."""
    if instant.tzinfo is None:
        raise ValueError("instant must be timezone-aware")
    utc = instant.astimezone(UTC)
    start, end = _dst_bounds_utc(utc.year)
    return -4 if start <= utc < end else -5


def server_offset_hours(instant: dt.datetime) -> int:
    """Axi server offset from UTC (+2 or +3) at an aware UTC instant."""
    return new_york_offset_hours(instant) + 7


def server_epoch_to_utc(server_seconds: int) -> dt.datetime:
    """Convert an MT4 datetime (server wall clock encoded as epoch seconds) to UTC.

    Both candidate offsets are tried; exactly one must be consistent with the
    US DST rule at the resulting instant.
    """
    if not isinstance(server_seconds, int) or isinstance(server_seconds, bool) or server_seconds <= 0:
        raise ValueError("server time must be a positive integer")
    wall = dt.datetime.fromtimestamp(server_seconds, tz=UTC)
    matches = []
    for hours in (2, 3):
        candidate = wall - dt.timedelta(hours=hours)
        if server_offset_hours(candidate) == hours:
            matches.append(candidate)
    if len(matches) != 1:
        raise AmbiguousServerTime("Axi server time is ambiguous or does not exist at a DST change.")
    return matches[0]


def utc_to_server_epoch(instant: dt.datetime) -> int:
    """Convert an aware UTC instant to MT4 server wall-clock epoch seconds."""
    if instant.tzinfo is None:
        raise ValueError("instant must be timezone-aware")
    utc = instant.astimezone(UTC)
    wall = utc + dt.timedelta(hours=server_offset_hours(utc))
    return int(wall.replace(tzinfo=UTC).timestamp())


def iso_utc_ms(epoch_ms: int) -> str:
    value = dt.datetime.fromtimestamp(epoch_ms / 1000, tz=UTC)
    return value.isoformat(timespec="milliseconds").replace("+00:00", "Z")
