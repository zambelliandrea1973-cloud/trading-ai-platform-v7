import unittest
from datetime import datetime, timezone, timedelta
from types import SimpleNamespace as NS
from statistical_swap import swap_expense
from berto_demo import axi_offset


class Native:
    ORDER_TYPE_BUY, ORDER_TYPE_SELL = 0, 1

    def __init__(self):
        now = datetime.now(timezone.utc)
        self.tick = NS(bid=1.2, ask=1.21, time=int((now + timedelta(hours=axi_offset(now))).timestamp()))
        self.pairs = [NS(name="EURUSD.ax", currency_base="EUR", currency_profit="USD", visible=True)]

    def symbols_get(self):
        return self.pairs

    def symbol_info_tick(self, name):
        return self.tick

    def order_calc_profit(self, side, symbol, volume, entry, exit):
        return (exit - entry) * volume * (1 if side == 0 else -1)

    def order_send(self, *args):
        raise AssertionError("No order is allowed")


class SwapTests(unittest.TestCase):
    def setUp(self):
        self.mt5 = Native()
        self.account = NS(currency="EUR")
        self.info = NS(name="US500", swap_mode=4, swap_long=-12., swap_short=-6.,
                       point=.01, trade_contract_size=10.,
                       currency_base="USD", currency_margin="USD", currency_profit="USD")

    def cost(self, mode, side=0, price=360.):
        self.info.swap_mode = mode
        return swap_expense(self.mt5, self.info, self.account, side, price,
                            "swap_long" if side == 0 else "swap_short")

    def test_disabled_deposit_points_and_both_directions(self):
        self.assertEqual(self.cost(0)[0], 0)
        self.assertEqual(self.cost(4)[0], 12)
        self.assertAlmostEqual(self.cost(1)[0], .12)
        self.assertAlmostEqual(self.cost(1, side=1)[0], .06)

    def test_base_margin_and_profit_currency_use_native_fx_metadata(self):
        for mode in (2, 3):
            self.assertAlmostEqual(self.cost(mode)[0], 10.)
        self.mt5.SYMBOL_SWAP_MODE_CURRENCY_PROFIT = 9
        self.assertAlmostEqual(self.cost(9)[0], 10.)
        self.mt5.pairs = [NS(name="USDEUR.alias", currency_base="USD", currency_profit="EUR", visible=True)]
        self.mt5.tick.bid, self.mt5.tick.ask = .8, .9
        self.assertAlmostEqual(self.cost(2)[0], 10.8)

    def test_annual_interest_360_contract_price_and_deposit_conversion(self):
        for mode in (5, 6):
            cost, proof = self.cost(mode)
            self.assertAlmostEqual(cost, 1.)  # 12% * 10 * 360 / 360 / EURUSD bid 1.2
            self.assertEqual(proof["basis"], "ANNUAL_INTEREST_360_ENTRY_PROJECTION")
            self.assertAlmostEqual(self.cost(mode, side=1)[0], .5)

    def test_missing_or_stale_fx_never_becomes_zero_cost(self):
        self.mt5.tick.time -= 11
        with self.assertRaisesRegex(ValueError, "SWAP_FX_UNAVAILABLE"):
            self.cost(5)
        self.mt5.pairs = []
        with self.assertRaisesRegex(ValueError, "SWAP_FX_UNAVAILABLE"):
            self.cost(2)
        self.info.currency_profit = None
        with self.assertRaisesRegex(ValueError, "SWAP_CURRENCY_MISSING"):
            self.cost(5)

    def test_invalid_contract_rates_and_reopening_modes_fail_explicitly(self):
        self.info.trade_contract_size = 0
        with self.assertRaisesRegex(ValueError, "SWAP_CONTRACT_UNAVAILABLE"):
            self.cost(5)
        self.info.swap_long = float("nan")
        with self.assertRaisesRegex(ValueError, "SWAP_RATE_UNAVAILABLE"):
            self.cost(4)
        self.info.swap_long = -12
        for mode in (7, 8, 999):
            with self.assertRaisesRegex(ValueError, "SWAP_UNSUPPORTED_MODE"):
                self.cost(mode)

    def test_positive_credits_never_increase_budget(self):
        self.info.swap_long = 12
        for mode in (1, 2, 3, 4, 5, 6):
            self.assertEqual(self.cost(mode)[0], 0)


if __name__ == "__main__":
    unittest.main()
