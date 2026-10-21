import unittest
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace as Obj
from account_cash_flows import read_account_cash_flows
from berto_demo import axi_offset, native_utc, native_account_history
from outbound_client import _safe_command_path


class CashFlowsTests(unittest.TestCase):
    def setUp(self):
        self.now = datetime(2026, 10, 12, 15, tzinfo=timezone.utc)
        self.account = Obj(login=12345, currency="USD")
        self.deals = []
        self.count = None
        self.calls = []
        # A deliberately read-only fake: no order_send/order_check methods.
        self.mt5 = Obj(history_deals_get=self.get_deals, history_deals_total=self.get_total)

    def get_deals(self, start, end):
        self.calls.append((start, end))
        return self.deals

    def get_total(self, start, end):
        self.assertEqual((start, end), self.calls[-1])
        return len(self.deals) if self.count is None else self.count

    def deal(self, ticket, kind, profit, **kw):
        at = kw.pop("at", self.now - timedelta(hours=1))
        epoch = (at + axi_offset(at)).timestamp()
        return Obj(ticket=ticket, type=kind, profit=profit, commission=0, swap=0, fee=0,
                   time=int(epoch), time_msc=int(epoch * 1000), magic=0, **kw)

    def read(self):
        return read_account_cash_flows(self.mt5, self.account, self.now, native_utc, axi_offset)

    def test_compensated_transfers_credit_costs_and_unrelated_trades(self):
        self.deals = [self.deal(1, 2, 1000), self.deal(2, 2, -1000), self.deal(3, 3, 200),
                      self.deal(4, 7, -7), self.deal(5, 5, 3), self.deal(6, 0, 99)]
        self.deals[0].commission = -1
        self.deals[2].fee = -2
        self.deals[3].swap = -3
        e = self.read()
        self.assertTrue(e["windows"][0]["complete"])
        self.assertEqual([m["kind"] for m in e["movements"]],
                         ["DEPOSIT", "WITHDRAWAL", "CREDIT", "COST", "ADJUSTMENT"])
        self.assertEqual([m["amount"] for m in e["movements"]], [999, -1000, 198, -10, 3])
        self.assertEqual(sum(m["balanceEffect"] for m in e["movements"]), -10)
        self.assertEqual(e["excludedTradeTickets"], ["6"])
        self.assertEqual(e["movements"][0]["at"], (self.now - timedelta(hours=1)).isoformat())
        self.assertEqual(e["currency"], "USD")
        self.assertEqual(e["movements"][0]["currency"], "USD")

    def test_empty_success_and_truncation_are_distinct(self):
        self.assertTrue(self.read()["windows"][0]["complete"])
        self.count = 1
        e = self.read()
        self.assertFalse(e["windows"][0]["complete"])
        self.assertEqual(e["windows"][0]["reason"], "NATIVE_HISTORY_TRUNCATED")
        self.assertEqual(e["movements"], [])

    def test_unknown_types_duplicates_and_invalid_money_never_verify(self):
        for deals in ([self.deal(1, 99, 5)], [self.deal(1, 2, 5), self.deal(1, 2, 5)],
                      [self.deal(1, 2, float("nan"))]):
            self.deals = deals
            self.assertFalse(self.read()["windows"][0]["complete"])

    def test_bounds_and_dst_use_each_event_clock_not_current_offset(self):
        first = self.now - timedelta(days=90)
        self.deals = [self.deal(1, 2, 10, at=first), self.deal(2, 2, 20, at=first + timedelta(seconds=1)),
                      self.deal(3, 2, 30, at=self.now), self.deal(4, 2, 40, at=self.now + timedelta(seconds=1))]
        self.assertEqual([m["ticket"] for m in self.read()["movements"]], ["2", "3"])
        self.now = datetime(2026, 3, 20, 12, tzinfo=timezone.utc)
        at = datetime(2026, 2, 1, 12, tzinfo=timezone.utc)
        self.deals = [self.deal(5, 2, 10, at=at)]
        self.assertEqual(self.read()["movements"][0]["at"], at.isoformat())

    def test_ambiguous_clock_and_history_error_remain_explicit(self):
        # The repeated 08:30 server-wall hour at US DST fall-back has two UTC candidates.
        wall = datetime(2026, 11, 1, 8, 30, tzinfo=timezone.utc)
        self.now = datetime(2026, 11, 2, 12, tzinfo=timezone.utc)
        self.deals = [self.deal(1, 2, 20)]
        self.deals[0].time_msc = int(wall.timestamp() * 1000)
        self.assertFalse(self.read()["windows"][0]["complete"])
        self.mt5.history_deals_get = lambda *args: None
        self.assertFalse(self.read()["windows"][0]["complete"])

    def test_independent_read_requires_neither_quotes_nor_execution_switch(self):
        service = Obj(mt5=self.mt5, _with_terminal=lambda fn: fn(self.account))
        e = native_account_history(service)
        self.assertTrue(e["readOnly"])
        self.assertEqual(e["accountId"], "12345")
        self.assertTrue(e["windows"][0]["complete"])
        self.assertEqual(_safe_command_path("/api/berto/account-history"), ("berto/account-history", {}))
        self.assertIsNone(_safe_command_path("/api/berto/account-history?action=place"))


if __name__ == "__main__":
    unittest.main()
