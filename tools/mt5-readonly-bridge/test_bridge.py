import datetime as dt
import http.client
import json
import threading
import unittest
from pathlib import Path
from unittest import mock

import numpy as np

import bridge


class FakeMT5:
    ACCOUNT_TRADE_MODE_DEMO = 0
    ACCOUNT_TRADE_MODE_REAL = 2
    TIMEFRAME_M1 = 1
    DEAL_TYPE_BUY = 0
    DEAL_TYPE_SELL = 1
    DEAL_ENTRY_IN = 0
    DEAL_ENTRY_OUT = 1
    DEAL_ENTRY_INOUT = 2
    DEAL_ENTRY_OUT_BY = 3

    def __init__(self):
        self.trade_mode = self.ACCOUNT_TRADE_MODE_DEMO
        self.logins = ["12345"]
        self.account_reads = 0
        self.init_calls = []
        self.shutdown_calls = 0
        self.rates = []
        self.history = []
        self.positions = []

    def initialize(self, path):
        self.init_calls.append(path)
        return True

    def shutdown(self):
        self.shutdown_calls += 1

    def terminal_info(self):
        return {"connected": True}

    def account_info(self):
        login = self.logins[min(self.account_reads, len(self.logins) - 1)]
        self.account_reads += 1
        return {
            "login": int(login),
            "trade_mode": self.trade_mode,
            "balance": 1234.5,
            "equity": 1240.0,
            "currency": "EUR",
            "margin": 10.0,
            "margin_free": 1230.0,
        }

    def symbols_get(self):
        return [{"name": "US500.cash"}, {"name": "EURUSD"}]

    def symbol_info(self, symbol):
        return {"name": symbol} if symbol in ("US500.cash", "EURUSD") else None

    def symbol_select(self, symbol, selected):
        return symbol in ("US500.cash", "EURUSD")

    def symbol_info_tick(self, symbol):
        return {"bid": 6000.0, "ask": 6000.5, "time": 1_750_000_000}

    def positions_get(self):
        return self.positions

    def history_deals_get(self, start, end):
        return self.history

    def copy_rates_from_pos(self, symbol, timeframe, start_pos, count):
        return self.rates

    def copy_rates_range(self, symbol, timeframe, start, end):
        return self.rates


def sample_rate(timestamp):
    moment = dt.datetime.fromisoformat(timestamp.replace("Z", "+00:00"))
    return {
        "time": int(moment.timestamp()),
        "open": 6000.0,
        "high": 6002.0,
        "low": 5998.0,
        "close": 6001.0,
        "tick_volume": 18,
    }

def native_rates(timestamps):
    """Actual documented MT5 return shape: ndarray of numpy.void records."""
    return np.array([
        (sample_rate(timestamp)["time"], 6000.0, 6002.0, 5998.0, 6001.0, 18, 2, 0)
        for timestamp in timestamps
    ], dtype=[
        ("time", "<i8"), ("open", "<f8"), ("high", "<f8"),
        ("low", "<f8"), ("close", "<f8"), ("tick_volume", "<u8"),
        ("spread", "<i4"), ("real_volume", "<u8"),
    ])


class NativeFieldTests(unittest.TestCase):
    def test_structured_scalar_fields_and_missing_field(self):
        row = native_rates(["2026-08-24T12:00:00Z"])[0]
        self.assertIsInstance(row, np.void)
        self.assertEqual(bridge.field(row, "time"), 1787572800)
        self.assertEqual(bridge.field(row, "open"), 6000.0)
        self.assertEqual(bridge.field(row, "missing", "absent"), "absent")

    def test_namedtuple_and_mapping_remain_supported(self):
        from collections import namedtuple
        Account = namedtuple("Account", ["login", "trade_mode"])
        self.assertEqual(bridge.field(Account(12345, 0), "login"), 12345)
        self.assertEqual(bridge.field({"login": 12345}, "login"), 12345)
        self.assertIsNone(bridge.field(Account(12345, 0), "missing"))


class BridgeHTTPTests(unittest.TestCase):
    def setUp(self):
        self.mt5 = FakeMT5()
        self.config = {
            "api_key": "test-key-not-a-real-secret",
            "terminal_path": r"C:\Program Files\MetaTrader 5\terminal64.exe",
            "account_id": "12345",
            "symbols": {
                "US500": {"broker_symbol": "US500.cash", "timeframes": ["M1"]},
                "EURUSD": {"broker_symbol": "EURUSD", "timeframes": ["M1"]},
            },
        }
        self.server = bridge.create_server(self.config, self.mt5, port=0)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.port = self.server.server_address[1]

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=2)

    def request(self, path, method="GET", key="test-key-not-a-real-secret"):
        connection = http.client.HTTPConnection("127.0.0.1", self.port, timeout=3)
        headers = {}
        if key is not None:
            headers["x-mt5-bridge-key"] = key
        connection.request(method, path, headers=headers)
        response = connection.getresponse()
        data = response.read()
        connection.close()
        return response.status, json.loads(data) if data else {}

    def test_missing_and_wrong_keys_rejected_even_for_health(self):
        for key in (None, "wrong"):
            with self.subTest(key=key):
                status, payload = self.request("/api/health", key=key)
                self.assertEqual(status, 403)
                self.assertIn("error", payload)
        self.assertEqual(self.mt5.init_calls, [])

    def test_live_account_rejected(self):
        self.mt5.trade_mode = self.mt5.ACCOUNT_TRADE_MODE_REAL
        status, payload = self.request("/api/account")
        self.assertEqual(status, 403)
        self.assertIn("DEMO", payload["error"])
        self.assertEqual(self.mt5.shutdown_calls, 1)

    def test_financial_reads_prove_same_account_and_reject_mid_read_switch(self):
        for endpoint in ("/api/positions", "/api/history"):
            with self.subTest(endpoint=endpoint):
                self.mt5.account_reads = 0
                self.mt5.logins = ["12345"]
                status, payload = self.request(endpoint)
                self.assertEqual(status, 200)
                self.assertEqual(payload["account"]["externalAccountId"], "12345")
                self.assertTrue(payload["account"]["identityVerified"])
                self.mt5.account_reads = 0
                self.mt5.logins = ["12345", "99999"]
                status, payload = self.request(endpoint)
                self.assertEqual(status, 403)
                self.assertIn("error", payload)
                self.assertNotIn("positions", payload)
                self.assertNotIn("history", payload)

    def test_positions_include_readonly_strategy_attribution_fields(self):
        self.mt5.positions = [{
            "ticket": 101, "identifier": 1001, "symbol": "US500.cash", "type": 0,
            "volume": 0.2, "price_open": 6000.0, "sl": 5990.0, "tp": 6020.0,
            "time": 1_750_000_000, "comment": "BERTO_GOLDEN_SETUP-abc123",
            "magic": 730001, "profit": 12.5,
        }]

        status, payload = self.request("/api/positions")

        self.assertEqual(status, 200)
        self.assertEqual(payload["positions"], [{
            "externalId": "101",
            "identifier": "1001",
            "comment": "BERTO_GOLDEN_SETUP-abc123",
            "magic": 730001.0,
            "profit": 12.5,
            "symbol": "US500",
            "type": "buy",
            "volume": 0.2,
            "openPrice": 6000.0,
            "stopLoss": 5990.0,
            "takeProfit": 6020.0,
            "openTime": "2025-06-15T15:06:40.000Z",
        }])
        self.assertEqual(self.mt5.positions, [{
            "ticket": 101, "identifier": 1001, "symbol": "US500.cash", "type": 0,
            "volume": 0.2, "price_open": 6000.0, "sl": 5990.0, "tp": 6020.0,
            "time": 1_750_000_000, "comment": "BERTO_GOLDEN_SETUP-abc123",
            "magic": 730001, "profit": 12.5,
        }])

    def test_account_switch_during_read_fails_closed(self):
        self.mt5.logins = ["12345", "67890"]
        status, payload = self.request("/api/account")
        self.assertEqual(status, 403)
        self.assertIn("account", payload["error"].lower())
        self.assertEqual(self.mt5.shutdown_calls, 1)

    def test_symbol_mapping_is_exact_and_inventory_verified(self):
        status, payload = self.request(
            "/api/rates?accountId=12345&normalizedSymbol=US500"
            "&symbol=US500.cash.e&timeframe=M1&count=1"
        )
        self.assertEqual(status, 403)
        self.assertIn("exactly match", payload["error"])

    def test_symbols_inventory_does_not_guess_suffixes(self):
        self.mt5.symbols_get = lambda: [{"name": "US500"}]
        status, payload = self.request("/api/symbols?accountId=12345")
        self.assertEqual(status, 404)
        self.assertIn("inventory", payload["error"])

    def test_count_returns_exact_requested_native_rate_count(self):
        self.mt5.rates = [sample_rate("2026-08-24T12:00:00Z"),
                          sample_rate("2026-08-24T12:01:00Z")]
        status, payload = self.request(
            "/api/rates?accountId=12345&normalizedSymbol=US500"
            "&symbol=US500.cash&timeframe=M1&count=2"
        )
        self.assertEqual(status, 200, payload)
        self.assertEqual(len(payload["candles"]), 2)
        self.assertEqual(payload["provenance"], {
            "source": "mt5-terminal", "dataType": "native-rates"
        })
        self.assertEqual(self.mt5.shutdown_calls, 1)

    def test_count_fails_if_terminal_returns_partial_history(self):
        self.mt5.rates = [sample_rate("2026-08-24T12:00:00Z")]
        status, payload = self.request(
            "/api/rates?accountId=12345&normalizedSymbol=US500"
            "&symbol=US500.cash&timeframe=M1&count=2"
        )
        self.assertEqual(status, 503)
        self.assertIn("complete", payload["error"])

    def test_missing_native_history_is_not_a_successful_empty_response(self):
        self.mt5.rates = None
        status, payload = self.request(
            "/api/rates?accountId=12345&normalizedSymbol=US500"
            "&symbol=US500.cash&timeframe=M1&count=1"
        )
        self.assertEqual(status, 503)
        self.assertIn("complete", payload["error"])

    def test_malformed_native_ohlc_is_rejected(self):
        rate = sample_rate("2026-08-24T12:00:00Z")
        rate["high"] = 5999.0
        self.mt5.rates = [rate]
        status, payload = self.request(
            "/api/rates?accountId=12345&normalizedSymbol=US500"
            "&symbol=US500.cash&timeframe=M1&count=1"
        )
        self.assertEqual(status, 502)
        self.assertIn("OHLC", payload["error"])

    def test_malformed_and_mixed_rate_selectors_are_rejected(self):
        paths = (
            "/api/rates?accountId=12345&normalizedSymbol=US500&symbol=US500.cash"
            "&timeframe=M1&count=2&from=2026-08-24T12:00:00Z&to=2026-08-24T12:01:00Z",
            "/api/rates?accountId=12345&normalizedSymbol=US500&symbol=US500.cash"
            "&timeframe=M1&from=2026-08-24T12:00:00",
            "/api/rates?accountId=12345&normalizedSymbol=US500&symbol=US500.cash"
            "&timeframe=M1&count=0",
        )
        for path in paths:
            with self.subTest(path=path):
                status, _ = self.request(path)
                self.assertEqual(status, 400)

    def test_range_must_have_native_coverage_on_both_sides(self):
        self.mt5.rates = [sample_rate("2026-08-24T12:00:00Z")]
        status, payload = self.request(
            "/api/rates?accountId=12345&normalizedSymbol=US500"
            "&symbol=US500.cash&timeframe=M1"
            "&from=2026-08-24T12:00:00Z&to=2026-08-24T12:02:00Z"
        )
        self.assertEqual(status, 503)
        self.assertIn("coverage", payload["error"])

    def test_currency_is_preserved_without_conversion(self):
        status, payload = self.request("/api/account")
        self.assertEqual(status, 200)
        self.assertEqual(payload["account"]["currency"], "EUR")
        self.assertEqual(payload["account"]["balance"], 1234.5)
        self.assertEqual(payload["account"]["equity"], 1240.0)

    def test_history_pairs_native_deals_and_preserves_account_currency(self):
        self.mt5.history = [
            {"ticket": 10, "position_id": 9, "type": 0, "entry": 0,
             "symbol": "US500.cash", "volume": 1.0, "price": 6000.0,
             "profit": 0.0, "time": 1_750_000_000},
            {"ticket": 11, "position_id": 9, "type": 1, "entry": 1,
             "symbol": "US500.cash", "volume": 1.0, "price": 6001.0,
             "profit": 1.0, "time": 1_750_000_060},
        ]
        status, payload = self.request(
            "/api/history?from=2025-06-15T00:00:00Z&to=2025-06-16T00:00:00Z"
        )
        self.assertEqual(status, 200, payload)
        self.assertEqual(len(payload["history"]), 1)
        self.assertEqual(payload["history"][0]["status"], "closed")
        self.assertEqual(payload["history"][0]["openPrice"], 6000.0)
        self.assertEqual(payload["history"][0]["closePrice"], 6001.0)
        self.assertEqual(payload["history"][0]["currency"], "EUR")

    def test_unavailable_history_fails_explicitly(self):
        self.mt5.history = None
        status, payload = self.request(
            "/api/history?from=2025-06-15T00:00:00Z&to=2025-06-16T00:00:00Z"
        )
        self.assertEqual(status, 503)
        self.assertIn("unavailable", payload["error"])

    def test_mutating_methods_are_rejected(self):
        for method in ("POST", "PUT", "PATCH", "DELETE"):
            with self.subTest(method=method):
                status, payload = self.request("/api/account", method=method)
                self.assertEqual(status, 405)
                self.assertIn("Only GET", payload["error"])
        self.assertEqual(self.mt5.init_calls, [])

    def test_health_still_requires_connected_demo_terminal_and_explicit_path(self):
        status, payload = self.request("/api/health")
        self.assertEqual(status, 200)
        self.assertEqual(payload["status"], "healthy")
        self.assertEqual(self.mt5.init_calls, [self.config["terminal_path"]])
        self.assertEqual(self.mt5.shutdown_calls, 1)


    def test_native_structured_count_response_is_serializable(self):
        self.mt5.rates = native_rates([
            "2026-08-24T12:00:00Z", "2026-08-24T12:01:00Z"
        ])
        status, payload = self.request(
            "/api/rates?accountId=12345&normalizedSymbol=US500"
            "&symbol=US500.cash&timeframe=M1&count=2"
        )
        self.assertEqual(status, 200, payload)
        self.assertEqual(len(payload["candles"]), 2)
        self.assertEqual(payload["candles"][0]["open"], 6000.0)
        self.assertEqual(payload["candles"][0]["tickVolume"], 18)
        self.assertEqual(payload["provenance"]["dataType"], "native-rates")

    def test_native_structured_invalid_ohlc_still_fails_closed(self):
        self.mt5.rates = native_rates(["2026-08-24T12:00:00Z"])
        self.mt5.rates["high"][0] = 5900.0
        status, payload = self.request(
            "/api/rates?accountId=12345&normalizedSymbol=US500"
            "&symbol=US500.cash&timeframe=M1&count=1"
        )
        self.assertEqual(status, 502, payload)

    def test_current_collector_window_returns_only_completed_native_m1(self):
        fixtures = json.loads(
            Path(__file__).with_name("test-fixtures").joinpath("current-window.json").read_text()
        )
        for window in fixtures:
            with self.subTest(now=window["now"]):
                start = dt.datetime.fromisoformat(window["from"].replace("Z", "+00:00"))
                now = dt.datetime.fromisoformat(window["now"].replace("Z", "+00:00"))
                self.mt5.rates = native_rates([
                    (start + dt.timedelta(minutes=index)).isoformat()
                    for index in range(1441)
                ])
                with mock.patch.object(bridge, "utc_now", return_value=now):
                    status, payload = self.request(
                        "/api/rates?accountId=12345&normalizedSymbol=US500"
                        "&symbol=US500.cash&timeframe=M1"
                        f"&from={window['from']}&to={window['to']}"
                    )
                self.assertEqual(status, 200, payload)
                self.assertEqual(len(payload["candles"]), 1440)
                self.assertEqual(payload["candles"][-1]["timestamp"], window["to"])
                self.assertLess(len(json.dumps(payload).encode()), 2 * 1024 * 1024)
                self.assertEqual(payload["provenance"]["source"], "mt5-terminal")

    def test_completed_bar_proves_between_minute_upper_boundary(self):
        self.mt5.rates = [
            sample_rate("2026-10-02T14:29:00Z"), sample_rate("2026-10-02T14:30:00Z")
        ]
        now = dt.datetime(2026, 10, 2, 14, 32, tzinfo=dt.timezone.utc)
        with mock.patch.object(bridge, "utc_now", return_value=now):
            status, payload = self.request(
                "/api/rates?accountId=12345&normalizedSymbol=US500"
                "&symbol=US500.cash&timeframe=M1"
                "&from=2026-10-02T14:29:00Z&to=2026-10-02T14:30:25Z"
            )
        self.assertEqual(status, 200, payload)
        self.assertEqual(len(payload["candles"]), 2)

    def test_forming_bar_cannot_prove_current_upper_boundary(self):
        self.mt5.rates = [
            sample_rate("2026-10-02T14:29:00Z"), sample_rate("2026-10-02T14:30:00Z")
        ]
        now = dt.datetime(2026, 10, 2, 14, 30, 25, tzinfo=dt.timezone.utc)
        with mock.patch.object(bridge, "utc_now", return_value=now):
            status, payload = self.request(
                "/api/rates?accountId=12345&normalizedSymbol=US500"
                "&symbol=US500.cash&timeframe=M1"
                "&from=2026-10-02T14:29:00Z&to=2026-10-02T14:30:25Z"
            )
        self.assertEqual(status, 503, payload)

if __name__ == "__main__":
    unittest.main()