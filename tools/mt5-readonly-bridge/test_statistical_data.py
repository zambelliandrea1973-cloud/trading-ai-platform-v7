import unittest
from datetime import datetime, timezone
from types import SimpleNamespace
from bridge import BridgeError
from statistical_data import handle
from outbound_client import _safe_command_path


class Native:
    ACCOUNT_TRADE_MODE_DEMO = 0
    ORDER_TYPE_BUY, ORDER_TYPE_SELL = 0, 1
    TIMEFRAME_M1, TIMEFRAME_H1, TIMEFRAME_H4 = 1, 60, 240

    def __init__(self):
        self.margin = 100.
        self.minimum = .1
        self.mode = 0
        self.exposure = []
        self.pending = []
        self.fail_profit = False
        self.calls = []

    def symbol_info(self, symbol):
        return SimpleNamespace(name=symbol, visible=True, volume_min=self.minimum,
                               volume_max=50., volume_step=.1, point=.01, trade_contract_size=1.,
                               currency_base="EUR", currency_margin="EUR", currency_profit="EUR",
                               swap_mode=self.mode, swap_long=-12., swap_short=-6.)

    def copy_rates_from_pos(self, symbol, frame, shift, count):
        self.calls.append((frame, shift))
        end = int(datetime.now(timezone.utc).timestamp()) // (frame * 60) * frame * 60
        return [{"time": end - (count - i) * frame * 60, "open": 100., "high": 101., "low": 99., "close": 100.}
                for i in range(count)]

    def symbol_info_tick(self, symbol):
        return SimpleNamespace(bid=100., ask=100.2, time=int(datetime.now(timezone.utc).timestamp()))

    def order_calc_profit(self, side, symbol, volume, entry, exit):
        if self.fail_profit:
            return None
        return (exit - entry) * volume * (1 if side == 0 else -1)

    def order_calc_margin(self, *args):
        return self.margin

    def positions_get(self):
        return self.exposure

    def orders_get(self):
        return self.pending

    def order_send(self, *args):
        raise AssertionError("Andrea9 must NEVER send an order")


class StatisticalReadTests(unittest.TestCase):
    def setUp(self):
        self.mt5 = Native()
        self.account = SimpleNamespace(login=123, trade_mode=0, currency="EUR", equity=5000., balance=5000., margin_free=4000.)
        self.service = SimpleNamespace(mt5=self.mt5, _with_terminal=lambda fn: fn(self.account))
        self.query = {key: [value] for key, value in {
            "symbol": "US500", "brokerSymbol": "US500", "riskBudget": "25", "atrPeriod": "14",
            "stopAtr": "1.5", "slippageAtr": ".02", "commissionPerLot": "1"}.items()}

    def test_closed_native_history_and_exact_mt5_risk_no_execution(self):
        result = handle(self.service, self.query)
        self.assertEqual(result["environment"], "DEMO")
        self.assertTrue(result["readOnly"])
        self.assertEqual(self.mt5.calls, [(1, 1), (60, 1), (240, 1)])
        for name, check in result["riskChecks"].items():
            self.assertTrue(check["ready"])
            self.assertLessEqual(check["riskAmount"], 25)
            self.assertAlmostEqual(abs(check["entry"] - check["stop"]), 3.)
            self.assertEqual(check["margin"], 100.)

    def test_minimum_lot_margin_and_swap_cannot_be_guessed(self):
        for setup in ("minimum", "margin", "swap"):
            with self.subTest(setup=setup):
                self.setUp()
                if setup == "minimum":
                    self.mt5.minimum = 10
                elif setup == "margin":
                    self.mt5.margin = 5000
                else:
                    self.mt5.mode = 999
                result = handle(self.service, self.query)
                self.assertFalse(result["riskChecks"]["buy"]["ready"])

    def test_live_non_eur_unprotected_and_pending_exposure(self):
        self.account.trade_mode = 2
        with self.assertRaises(BridgeError):
            handle(self.service, self.query)
        self.account.trade_mode = 0
        self.account.currency = "USD"
        with self.assertRaises(BridgeError):
            handle(self.service, self.query)
        self.account.currency = "EUR"
        self.mt5.exposure = [SimpleNamespace(symbol="USTECH", volume=1., sl=0., type=0)]
        self.assertFalse(handle(self.service, self.query)["nativeProtected"])
        self.mt5.exposure = []
        self.mt5.pending = [SimpleNamespace(symbol="USTECH", sl=95., volume_current=1., price_open=100., type=2)]
        result = handle(self.service, self.query)
        self.assertTrue(result["nativeProtected"])
        self.assertEqual(result["nativeRisk"], 5.)
        self.assertEqual(result["exposureSymbols"], ["USTECH"])

    def test_stop_loss_failure_and_unsupported_swap_are_distinct(self):
        self.mt5.mode = 999
        result = handle(self.service, self.query)
        self.assertTrue(result["riskChecks"]["buy"]["reason"].startswith("SWAP_UNSUPPORTED_MODE:"))
        original = self.mt5.order_calc_profit
        self.mt5.order_calc_profit = lambda side, symbol, volume, entry, exit: original(side, symbol, volume, entry, exit) if exit > entry else None
        result = handle(self.service, self.query)
        self.assertTrue(result["riskChecks"]["buy"]["reason"].startswith("MT5_LOSS_UNVERIFIED:"))

    def test_annual_swap_cost_is_verified_and_reserved_in_paper_risk(self):
        self.mt5.mode = 5
        result = handle(self.service, self.query)
        buy = result["riskChecks"]["buy"]
        self.assertTrue(buy["ready"], buy)
        self.assertLessEqual(buy["riskAmount"], result["riskBudget"])
        self.assertAlmostEqual(buy["swapPerLotPerDay"], 12 / 100 * buy["entry"] / 360)
        self.assertEqual(buy["swapEvidence"]["basis"], "ANNUAL_INTEREST_360_ENTRY_PROJECTION")
        self.assertEqual(self.mt5.calls, [(1, 1), (60, 1), (240, 1)])

    def test_read_whitelist_excludes_mutations_and_caps_budget(self):
        path = "simulation/statistical-data?" + "&".join(f"{key}={value[0]}" for key, value in self.query.items())
        self.assertIsNotNone(_safe_command_path(path))
        self.assertIsNone(_safe_command_path(path + "&action=place"))
        self.query["riskBudget"] = ["1000"]
        self.assertEqual(handle(self.service, self.query)["riskBudget"], 25.)
        self.query["action"] = ["place"]
        with self.assertRaises(BridgeError):
            handle(self.service, self.query)


if __name__ == "__main__":
    unittest.main()
