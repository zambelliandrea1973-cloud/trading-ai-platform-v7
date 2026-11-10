import base64
import json
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace as NS

from bridge import BridgeError
from andrea10_demo import decode, execute, preflight, state, MAGIC, PREFIX
from berto_demo import axi_offset
from outbound_client import _safe_command_path


class FakeMT5:
    ACCOUNT_TRADE_MODE_DEMO = 0
    ORDER_TYPE_BUY = 0
    ORDER_TYPE_SELL = 1
    POSITION_TYPE_BUY = 0
    DEAL_TYPE_BUY = 0
    DEAL_TYPE_SELL = 1
    TRADE_ACTION_DEAL = 1
    TRADE_ACTION_SLTP = 6
    ORDER_TIME_GTC = 0
    ORDER_FILLING_FOK = 0
    SYMBOL_FILLING_FOK = 1

    def __init__(self):
        self.sent = 0
        self.positions = []
        self.orders = []
        self.deals = []
        self.crash = False

    def positions_get(self, **_kw):
        return self.positions

    def orders_get(self):
        return self.orders

    def history_deals_get(self, *_args):
        return self.deals

    def symbol_info(self, _symbol):
        return NS(volume_min=.01, volume_max=10., volume_step=.01, filling_mode=1, digits=2,
                  swap_mode=0, swap_long=0., swap_short=0., swap_rollover3days=3)

    def symbol_info_tick(self, _symbol):
        now = datetime.now(timezone.utc)
        epoch = (now + axi_offset(now)).timestamp()
        return NS(bid=102., ask=102.1, time=int(epoch), time_msc=int(epoch * 1000))

    def order_calc_profit(self, side, _sym, volume, entry, price):
        return (price - entry) * volume * (1 if side == 0 else -1)

    def order_calc_margin(self, *_args):
        return 100.

    def terminal_info(self):
        return NS(trade_allowed=True)

    def order_check(self, _r):
        return NS(retcode=0)

    def order_send(self, _r):
        self.sent += 1
        if self.crash:
            raise RuntimeError("simulated crash after possible broker effect")
        return NS(retcode=10009, order=17, deal=18, price=102.1, volume=1.)


class Andrea10NativeTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.account = NS(login=123, trade_mode=0, margin_mode=2, equity=5000., balance=5000.,
                          margin_free=5000., trade_allowed=True, trade_expert=True)
        self.mt5 = FakeMT5()
        self.service = NS(mt5=self.mt5, config={"account_id": "123"},
                          andrea10_storage=Path(self.temp.name), berto_demo_enabled=True,
                          _with_terminal=lambda fn: fn(self.account))
        self.body = {"action": "place", "requestId": "a" * 64, "accountId": "123",
                     "brokerSymbol": "US500", "expiresAt": (datetime.now(timezone.utc) + timedelta(seconds=10)).isoformat(),
                     "side": "BUY", "entry": 102.1, "stop": 99., "target": 105.2, "volume": 1.,
                     "commissionPerLot": .5, "slippagePoints": .2,
                     "riskLimits": {"riskPerTradePct": .25, "dailyLossPct": 2., "openExposurePct": 5., "positionCount": 3}}

    def encoded(self, body=None):
        return base64.urlsafe_b64encode(json.dumps(body or self.body).encode()).decode().rstrip("=")

    def consent(self):
        (Path(self.temp.name) / "andrea10-consent.json").write_text(
            json.dumps({"botId": "ANDREA10", "accountId": "123", "demo": True}))

    def test_berto_authorization_cannot_authorize_andrea10(self):
        with self.assertRaisesRegex(BridgeError, "consent"):
            execute(self.service, self.encoded())
        self.assertEqual(self.mt5.sent, 0)

    def test_preflight_is_readonly_and_exact_native_risk(self):
        proof = preflight(self.service, decode(self.encoded()), self.account)
        self.assertLessEqual(proof["riskAmount"], 12.5)
        self.assertEqual(proof["margin"], 100.)
        self.assertEqual(self.mt5.sent, 0)

    def test_live_always_rejected(self):
        self.consent()
        self.account.trade_mode = 2
        result = execute(self.service, self.encoded())
        self.assertEqual(result["outcome"], "NOT_SENT")
        self.assertIn("LIVE", result["reason"])
        self.assertEqual(self.mt5.sent, 0)

    def test_duplicate_send_is_returned_without_second_broker_effect(self):
        self.consent()
        first = execute(self.service, self.encoded())
        second = execute(self.service, self.encoded())
        self.assertEqual(first, second)
        self.assertEqual(self.mt5.sent, 1)

    def test_crash_does_not_replay_order(self):
        self.consent()
        self.mt5.crash = True
        with self.assertRaises(RuntimeError):
            execute(self.service, self.encoded())
        self.mt5.crash = False
        with self.assertRaisesRegex(BridgeError, "uncertain"):
            execute(self.service, self.encoded())
        self.assertEqual(self.mt5.sent, 1)

    def test_wrong_consent_account_rejected(self):
        self.consent()
        self.body["accountId"] = "999"
        result = execute(self.service, self.encoded())
        self.assertEqual(result["outcome"], "NOT_SENT")
        self.assertIn("binding", result["reason"])
        self.assertEqual(self.mt5.sent, 0)

    def test_own_or_foreign_exposure_blocks_entry_without_modifying_it(self):
        self.mt5.positions = [NS(symbol="US500", magic=868450, comment="BERTO_test")]
        with self.assertRaisesRegex(BridgeError, "exposure"):
            preflight(self.service, decode(self.encoded()), self.account)
        self.assertEqual(self.mt5.sent, 0)
        self.assertEqual(self.mt5.positions[0].magic, 868450)

    def test_expired_command_cannot_send(self):
        self.consent()
        self.body["expiresAt"] = (datetime.now(timezone.utc) - timedelta(seconds=1)).isoformat()
        with self.assertRaisesRegex(BridgeError, "expired"):
            execute(self.service, self.encoded())
        self.assertEqual(self.mt5.sent, 0)

    def test_read_state_never_includes_berto_positions(self):
        self.mt5.positions = [NS(symbol="US500", magic=868450, comment="BERTO_test")]
        result = state(self.service)
        self.assertEqual(result["positions"], [])
        self.assertEqual(self.mt5.sent, 0)

    def test_closed_command_family_and_no_futures_substitution(self):
        self.assertEqual(_safe_command_path("andrea10/execute?intent=" + self.encoded())[0], "andrea10/execute")
        self.body["brokerSymbol"] = "NAS100-F"
        with self.assertRaisesRegex(BridgeError, "Invalid"):
            decode(self.encoded())

    def test_proven_risk_refusal_is_not_an_uncertain_order(self):
        self.consent()
        self.body["riskLimits"]["dailyLossPct"] = .001
        self.account.equity = 4900.
        result = execute(self.service, self.encoded())
        self.assertEqual(result["outcome"], "NOT_SENT")
        self.assertEqual(self.mt5.sent, 0)

    def test_protect_reanchors_only_own_target_and_preserves_stop(self):
        self.consent()
        self.body.update(action="protect", positionId="5", stop=99.)
        self.mt5.positions = [NS(ticket=5, magic=MAGIC, comment=PREFIX + "a" * 20,
                                 symbol="US500", volume=1., type=0, price_open=102.5, sl=99.)]
        self.assertEqual(execute(self.service, self.encoded())["retcode"], 10009)
        self.assertEqual(self.mt5.sent, 1)

    def test_netting_cannot_allow_future_berto_position_merging(self):
        self.consent()
        self.account.margin_mode = 0
        result = execute(self.service, self.encoded())
        self.assertEqual(result["outcome"], "NOT_SENT")
        self.assertIn("netting", result["reason"])
        self.assertEqual(self.mt5.sent, 0)


if __name__ == "__main__":
    unittest.main()
