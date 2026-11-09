import unittest
from datetime import datetime, timezone
from types import SimpleNamespace
from bridge import BridgeError
from simulation_data import handle
from outbound_client import _safe_command_path


class Native:
    ACCOUNT_TRADE_MODE_DEMO = 0
    ORDER_TYPE_BUY = 0
    TIMEFRAME_M1, TIMEFRAME_M5, TIMEFRAME_M15, TIMEFRAME_H1, TIMEFRAME_D1 = 1, 5, 15, 60, 1440

    def __init__(self):
        self.calls = []
        self.symbols = ("US500.exact", "GBPUSD.exact")
        self.server_time = int(datetime.now(timezone.utc).timestamp())

    def symbols_get(self):
        return [SimpleNamespace(name=s, description="Native " + s) for s in self.symbols]

    def symbol_info(self, name):
        return SimpleNamespace(name=name, digits=5, point=.00001, visible=True,
                               volume_min=.01, volume_max=50, volume_step=.01) if name in self.symbols else None

    def symbol_info_tick(self, name):
        return SimpleNamespace(bid=100, ask=100.5, time=self.server_time)

    def copy_rates_from_pos(self, symbol, frame, start, count):
        self.calls.append((symbol, frame, start, count))
        seconds = {1: 60, 5: 300, 15: 900, 60: 3600, 1440: 86400}[frame]
        period = self.server_time // seconds * seconds
        return [dict(time=period - n * seconds, open=100, high=101, low=99, close=100)
                for n in (3, 2, 1)]

    def order_calc_profit(self, *_):
        return 10

    def order_send(self, *_):
        raise AssertionError("Read-only simulation must never send an order.")


class FeedTests(unittest.TestCase):
    def setUp(self):
        self.account = SimpleNamespace(login=12345, trade_mode=0, currency="EUR")
        self.mt5 = Native()
        self.service = SimpleNamespace(mt5=self.mt5, config={"symbols": {"US500": {"broker_symbol": "US500.exact"}}},
                                       _with_terminal=lambda fn: fn(self.account))

    def test_outbound_whitelist_allows_only_read_family_and_known_parameters(self):
        self.assertEqual(_safe_command_path("simulation/inventory"), ("simulation/inventory", {}))
        self.assertIsNotNone(_safe_command_path("simulation/market-data?strategyId=BERTO_FADE_QQQ"))
        self.assertIsNone(_safe_command_path("simulation/market-data?action=place"))

    def test_shared_us500_mapping_is_read_without_execution_consent(self):
        r = handle(self.service, "simulation/market-data", {"strategyId": ["BERTO_FADE_QQQ"]})
        self.assertEqual(r["brokerSymbol"], "US500.exact")
        self.assertTrue(r["readOnly"])
        self.assertEqual(r["environment"], "DEMO")
        self.assertEqual(len(r["bars"]["m1"]), 3)
        self.assertIn(("US500.exact", 1, 1, 2000), self.mt5.calls)
        self.assertTrue(r["closedBars"])
        self.assertEqual(r["bars"]["m1"][-1]["time"], self.mt5.server_time // 60 * 60 - 60)

    def test_berto10_reads_native_h1_and_m1_without_orders_or_unused_daily_frames(self):
        r = handle(self.service, "simulation/market-data", {"strategyId": ["BERTO_VARIANT_10"]})
        self.assertEqual({frame for _, frame, _, _ in self.mt5.calls}, {1, 60})
        self.assertIn(("US500.exact", 60, 1, 500), self.mt5.calls)
        self.assertEqual(len(r["bars"]["h1"]), 3)
        self.assertTrue(r["readOnly"])

    def test_unused_daily_history_cannot_block_breakout_fade_or_usdjpy(self):
        self.mt5.symbols += ("USDJPY",)
        for strategy, symbol in (("BERTO_VARIANT_2", "US500.exact"), ("BERTO_FADE_QQQ", "US500.exact"),
                                 ("BERTO_USDJPY_ASIA", "USDJPY")):
            with self.subTest(strategy=strategy):
                self.mt5.calls.clear()
                r = handle(self.service, "simulation/market-data",
                           {"strategyId": [strategy], "brokerSymbol": [symbol]})
                self.assertEqual(r["bars"]["d1"], [])
                self.assertTrue(all(frame == 1 for _, frame, _, _ in self.mt5.calls))

    def test_native_closed_history_is_shared_until_the_next_native_minute(self):
        handle(self.service, "simulation/market-data", {"strategyId": ["BERTO_VARIANT_2"]})
        handle(self.service, "simulation/market-data", {"strategyId": ["BERTO_FADE_QQQ"]})
        self.assertEqual(len(self.mt5.calls), 1)
        self.mt5.server_time += 60
        r = handle(self.service, "simulation/market-data", {"strategyId": ["BERTO_FADE_QQQ"]})
        self.assertEqual(len(self.mt5.calls), 2)
        self.assertEqual(r["bars"]["m1"][-1]["time"], self.mt5.server_time // 60 * 60 - 60)

    def test_price_is_read_again_after_potentially_slow_history(self):
        ticks = iter([SimpleNamespace(bid=90, ask=90.5, time=self.mt5.server_time - 8),
                      SimpleNamespace(bid=100, ask=100.5, time=self.mt5.server_time)])
        self.mt5.symbol_info_tick = lambda _: next(ticks)
        r = handle(self.service, "simulation/market-data", {"strategyId": ["BERTO_VARIANT_2"]})
        self.assertEqual(r["bid"], 100)
        self.assertEqual(r["quoteTime"], self.mt5.server_time)

    def test_failed_new_tick_cannot_fall_back_to_the_old_quote(self):
        ticks = iter([SimpleNamespace(bid=90, ask=90.5, time=self.mt5.server_time - 8), None])
        self.mt5.symbol_info_tick = lambda _: next(ticks)
        with self.assertRaises(BridgeError):
            handle(self.service, "simulation/market-data", {"strategyId": ["BERTO_VARIANT_2"]})

    def test_methods_keep_native_daily_and_atr_frames_when_the_rules_need_them(self):
        self.mt5.symbols += ("DAX", "NASDAQ", "USDJPY")
        for strategy, symbol, frames in (
                ("BERTO_DAX_0910", "DAX", {1, 15, 1440}),
                ("BERTO_GBPUSD_ASIA", "GBPUSD.exact", {1, 1440}),
                ("BERTO_NASDAQ_ASIA", "NASDAQ", {1, 1440}),
                ("BERTO_STRADDLE_QQQ", "US500.exact", {1, 5, 1440})):
            with self.subTest(strategy=strategy):
                self.mt5.calls.clear()
                self.service._simulation_history = {}
                handle(self.service, "simulation/market-data",
                       {"strategyId": [strategy], "brokerSymbol": [symbol]})
                self.assertEqual({frame for _, frame, _, _ in self.mt5.calls}, frames)
                self.assertTrue(all(start == 1 for _, _, start, _ in self.mt5.calls))

    def test_non_us500_requires_exact_explicit_symbol_and_never_guesses_suffix(self):
        with self.assertRaises(BridgeError):
            handle(self.service, "simulation/market-data", {"strategyId": ["BERTO_GBPUSD_ASIA"]})
        with self.assertRaises(BridgeError):
            handle(self.service, "simulation/market-data", {"strategyId": ["BERTO_GBPUSD_ASIA"], "brokerSymbol": ["GBPUSD"]})
        r = handle(self.service, "simulation/market-data", {"strategyId": ["BERTO_GBPUSD_ASIA"], "brokerSymbol": ["GBPUSD.exact"]})
        self.assertAlmostEqual(r["pip"], .0001)
        self.assertEqual(r["brokerSymbol"], "GBPUSD.exact")

    def test_live_account_and_invented_methods_are_rejected(self):
        self.account.trade_mode = 2
        with self.assertRaises(BridgeError):
            handle(self.service, "simulation/inventory", {})
        self.account.trade_mode = 0
        with self.assertRaises(BridgeError):
            handle(self.service, "simulation/market-data", {"strategyId": ["INVENTED"]})

    def test_inventory_reports_native_evidence_only(self):
        r = handle(self.service, "simulation/inventory", {})
        self.assertEqual(r["accountId"], "12345")
        self.assertEqual([s["brokerSymbol"] for s in r["symbols"]], list(self.mt5.symbols))
        self.assertEqual(r["symbols"][0]["symbol"], "US500")

    def test_all_assets_have_identical_strategy_free_access_to_native_frames(self):
        self.mt5.symbols += ("DAX", "NASDAQ", "USDJPY")
        for asset, broker in (("US500", "US500.exact"), ("DAX", "DAX"),
                              ("NASDAQ", "NASDAQ"), ("GBPUSD", "GBPUSD.exact"),
                              ("USDJPY", "USDJPY")):
            with self.subTest(asset=asset):
                self.mt5.calls.clear()
                self.service._simulation_history = {}
                result = handle(self.service, "simulation/market-data",
                                {"symbol": [asset], "brokerSymbol": [broker]})
                self.assertTrue(result["readOnly"])
                self.assertEqual(result["brokerSymbol"], broker)
                self.assertEqual({frame for _, frame, _, _ in self.mt5.calls}, {1, 5, 15, 60, 1440})
                self.assertEqual(set(result["bars"]), {"m1", "m5", "m15", "h1", "d1"})
                self.assertIsNotNone(_safe_command_path(
                    "simulation/market-data?symbol=" + asset + "&brokerSymbol=" + broker))

    def test_missing_optional_history_is_reported_without_denying_other_native_data(self):
        original = self.mt5.copy_rates_from_pos
        self.mt5.copy_rates_from_pos = lambda symbol, frame, start, count: (
            None if frame == self.mt5.TIMEFRAME_D1 else original(symbol, frame, start, count))
        result = handle(self.service, "simulation/market-data",
                        {"symbol": ["US500"], "brokerSymbol": ["US500.exact"]})
        self.assertTrue(result["bars"]["m1"])
        self.assertEqual(result["bars"]["d1"], [])
        self.assertIn("D1", result["frameErrors"])

    def test_shared_access_rejects_strategy_identity_and_unknown_assets(self):
        for query in ({"symbol": ["US500"], "strategyId": ["BERTO_VARIANT_2"]},
                      {"symbol": ["INVENTED"]},
                      {"symbol": ["US500", "DAX"]}):
            with self.subTest(query=query), self.assertRaises(BridgeError):
                handle(self.service, "simulation/market-data", query)

    def test_history_cache_is_account_scoped_even_for_identical_contract_names(self):
        query = {"symbol": ["US500"], "brokerSymbol": ["US500.exact"]}
        handle(self.service, "simulation/market-data", query)
        self.assertEqual(len(self.mt5.calls), 5)
        handle(self.service, "simulation/market-data", query)
        self.assertEqual(len(self.mt5.calls), 5)
        self.account.login = "other-demo"
        handle(self.service, "simulation/market-data", query)
        self.assertEqual(len(self.mt5.calls), 10)


if __name__ == "__main__":
    unittest.main()
