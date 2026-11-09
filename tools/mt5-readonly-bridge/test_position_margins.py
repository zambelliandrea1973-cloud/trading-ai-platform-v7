import base64
import json
import unittest
from datetime import datetime, timezone
from types import SimpleNamespace as NS
from unittest.mock import Mock
from bridge import BridgeError
from berto_demo import axi_offset, MAGIC, PREFIX
from position_margins import handle
from outbound_client import _safe_command_path


class MarginTests(unittest.TestCase):
    def setUp(self):
        now = datetime.now(timezone.utc)
        tick = NS(time=int((now + axi_offset(now)).timestamp()), ask=101.0, bid=100.0)
        self.mt5 = NS(ACCOUNT_TRADE_MODE_DEMO=0, ORDER_TYPE_BUY=0, ORDER_TYPE_SELL=1,
                      symbol_info=lambda s: NS(name=s, visible=True, volume_min=.1, volume_max=100, volume_step=.1),
                      symbol_info_tick=lambda s: tick,
                      positions_get=lambda: [], order_calc_margin=Mock(side_effect=lambda side, symbol, volume, price: volume * 125),
                      order_send=Mock(side_effect=AssertionError("Orders forbidden.")))
        self.account = NS(login=123, trade_mode=0, currency="EUR")
        self.service = NS(mt5=self.mt5, config={"symbols": {"US500": {"broker_symbol": "US500.exact"}}},
                          _with_terminal=lambda read: read(self.account))

    def query(self, items=None, native="1"):
        return {"accountId": ["123"], "items": [base64.urlsafe_b64encode(json.dumps(
            [[0, "US500.exact", "buy", 2.6]] if items is None else items).encode()).decode().rstrip("=")], "native": [native]}

    def test_exact_lot_margin_in_account_currency_and_no_execution(self):
        result = handle(self.service, self.query())
        self.assertEqual(result["items"], [{"key": 0, "margin": 325.0}])
        self.assertEqual(result["currency"], "EUR")
        self.assertEqual(result["source"], "MT5_ORDER_CALC_MARGIN")
        self.mt5.order_calc_margin.assert_called_once_with(0, "US500.exact", 2.6, 101.0)
        self.mt5.order_send.assert_not_called()

    def test_native_positions_are_filtered_by_magic_symbol_and_comment(self):
        self.mt5.positions_get = lambda: [
            NS(magic=MAGIC, symbol="US500.exact", comment=PREFIX+"level", identifier=20, ticket=21, type=1, volume=1.2),
            NS(magic=99, symbol="US500.exact", comment=PREFIX, identifier=22),
            NS(magic=MAGIC, symbol="OTHER", comment=PREFIX, identifier=23),
            NS(magic=MAGIC, symbol="US500.exact", comment="OTHER", identifier=24),
        ]
        result = handle(self.service, self.query([]))
        self.assertEqual(result["native"], [{"id": "20", "ticket": "21", "margin": 150.0}])
        self.mt5.order_send.assert_not_called()

    def test_missing_native_snapshot_is_not_flat(self):
        self.mt5.positions_get = lambda: None
        self.assertIsNone(handle(self.service, self.query([]))["native"])

    def test_unknown_margin_is_null_and_explicit_zero_is_preserved(self):
        for returned, expected in [(None, None), (-1, None), (float("nan"), None), (float("inf"), None), (0, 0)]:
            with self.subTest(returned=returned):
                self.mt5.order_calc_margin = lambda *args: returned
                self.assertEqual(handle(self.service, self.query())["items"][0]["margin"], expected)

    def test_live_and_account_changes_are_rejected(self):
        self.account.trade_mode = 2
        with self.assertRaises(BridgeError):
            handle(self.service, self.query())
        self.account.trade_mode = 0
        self.account.login = 456
        with self.assertRaises(BridgeError):
            handle(self.service, self.query())

    def test_invalid_or_duplicate_items_are_rejected(self):
        for items in ([[0, "x", "buy", -1]], [[0, "x", "buy", True]],
                      [[0, "x", "execute", 1]], [[0, "x", "buy", 1], [0, "x", "sell", 1]],
                      [[n, "x", "buy", 1] for n in range(11)]):
            with self.subTest(items=items), self.assertRaises(BridgeError):
                handle(self.service, self.query(items))

    def test_bad_lot_and_stale_quote_fail_closed(self):
        self.assertIsNone(handle(self.service, self.query([[0, "x", "buy", .15]]))["items"][0]["margin"])
        self.mt5.symbol_info_tick = lambda s: NS(time=0, bid=100, ask=101)
        self.assertIsNone(handle(self.service, self.query())["items"][0]["margin"])

    def test_endpoint_uses_the_readonly_command_allowlist(self):
        query = self.query()
        path = "simulation/position-margins?accountId=123&items=" + query["items"][0] + "&native=1"
        endpoint, checked = _safe_command_path(path)
        self.assertEqual(endpoint, "simulation/position-margins")
        self.assertEqual(checked, query)
        self.assertIsNone(_safe_command_path(path + "&intent=trade"))
        with self.assertRaises(BridgeError):
            handle(self.service, {**query, "intent": ["trade"]})


if __name__ == "__main__":
    unittest.main()
