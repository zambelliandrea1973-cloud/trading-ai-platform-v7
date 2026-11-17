"""Offline safety tests; no actual terminal or broker order is used."""
import base64
import json
import tempfile
from contextlib import closing
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace as Obj
from unittest.mock import patch

from bridge import BridgeError
from berto_demo import execute, native_state, axi_offset, native_utc, enforce_session_exit, MAGIC, PROFILES, MAIN_ID, verify_quote, MAX_QUOTE_AGE_SECONDS


class QuoteAgePolicyTests(unittest.TestCase):
    def test_owner_approved_ten_second_boundary_and_future_clock_guard(self):
        now = datetime(2026, 11, 3, 16, 43, tzinfo=timezone.utc)

        class FrozenDateTime(datetime):
            @classmethod
            def now(cls, tz=None):
                return now

        self.assertEqual(MAX_QUOTE_AGE_SECONDS, 10)
        with patch("berto_demo.datetime", FrozenDateTime):
            for age in (6, 10, -1):
                tick = Obj(bid=6000, ask=6000.5, time=(now + axi_offset(now) - timedelta(seconds=age)).timestamp())
                verify_quote(tick)
            for age in (10.001, -1.001):
                tick = Obj(bid=6000, ask=6000.5, time=(now + axi_offset(now) - timedelta(seconds=age)).timestamp())
                with self.assertRaises(BridgeError):
                    verify_quote(tick)


class FakeMt5:
    ACCOUNT_TRADE_MODE_DEMO = 0
    ORDER_TYPE_BUY = 0
    ORDER_TYPE_SELL = 1
    ORDER_TYPE_BUY_STOP = 4
    ORDER_TYPE_SELL_STOP = 5
    POSITION_TYPE_BUY = 0
    TRADE_ACTION_DEAL = 1
    TRADE_ACTION_PENDING = 5
    TRADE_ACTION_SLTP = 6
    TRADE_ACTION_REMOVE = 8
    ORDER_TIME_GTC = 0
    ORDER_TIME_SPECIFIED = 2
    ORDER_FILLING_FOK = 0
    ORDER_FILLING_RETURN = 2
    TRADE_RETCODE_DONE = 10009
    TRADE_RETCODE_PLACED = 10008

    def __init__(self):
        now = datetime.now(timezone.utc)
        self.tick = Obj(bid=6000, ask=6000.5, time=int((now + axi_offset(now)).timestamp()), time_msc=0)
        self.info = Obj(volume_min=.01, volume_max=100, volume_step=.01, expiration_mode=4, filling_mode=1)
        self.positions, self.orders, self.deals, self.history_orders = [], [], [], []
        self.sent = []
        self.checkcode = 0
        self.resultcode = self.TRADE_RETCODE_PLACED
        self.empty_result = False

    def symbol_info(self, symbol): return self.info
    def symbol_info_tick(self, symbol): return self.tick
    def terminal_info(self): return Obj(trade_allowed=True)
    def positions_get(self, **kw):
        if self.positions is None: return None
        return [p for p in self.positions if
                (not kw.get("ticket") or p.ticket == kw["ticket"]) and
                (not kw.get("symbol") or getattr(p, "symbol", None) == kw["symbol"])]
    def orders_get(self, **kw):
        if self.orders is None: return None
        return [p for p in self.orders if
                (not kw.get("ticket") or p.ticket == kw["ticket"]) and
                (not kw.get("symbol") or getattr(p, "symbol", None) == kw["symbol"])]
    def history_deals_get(self, *args): return self.deals
    def history_orders_get(self, *args): return self.history_orders
    def order_calc_profit(self, side, symbol, volume, price, stop): return volume * (stop - price) * (1 if side == 0 else -1)
    def order_calc_margin(self, *args): return 100
    def order_check(self, request): return Obj(retcode=self.checkcode)
    def order_send(self, request):
        self.sent.append(request)
        if self.empty_result: return None
        return Obj(retcode=self.resultcode, order=1234, deal=0, price=request.get("price", 0), volume=request.get("volume", 0))


class SafetyTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.path = Path(self.temp.name) / "journal.sqlite"
        self.mt5 = FakeMt5()
        self.account = Obj(login=12345, trade_mode=0, server="Axi-Demo", company="Axi",
                           trade_allowed=True, balance=10000, equity=10000, margin_free=10000, currency="USD")
        self.service = Obj(mt5=self.mt5, config={"account_id": "12345", "symbols": {
            "US500": {"broker_symbol": "US500.cash", "timeframes": ["M1"]},
            "DAX": {"broker_symbol": "GER40.cash", "timeframes": ["M1", "M15", "D1"]},
        }},
                           berto_demo_enabled=True, berto_journal_path=self.path,
                           _with_terminal=lambda callback: callback(self.account))

    def tearDown(self): self.temp.cleanup()

    def test_variant2_has_separate_magic_comment_and_journal_identity(self):
        variant = self.intent(strategyId="BERTO_VARIANT_2")
        result = self.send(variant)
        self.assertEqual(result["status"], "CONFIRMED")
        self.assertEqual(self.mt5.sent[0]["magic"], PROFILES["BERTO_VARIANT_2"][0])
        self.assertTrue(self.mt5.sent[0]["comment"].startswith("BERTOV2_"))
        self.assertEqual(self.send(variant), result)
        self.assertEqual(len(self.mt5.sent), 1)
        # The same request identity cannot be repurposed for another strategy.
        with self.assertRaises(BridgeError):
            self.send(self.intent())

    def test_variant2_cannot_protect_close_or_cancel_principal_orders(self):
        position = Obj(ticket=777, magic=MAGIC, symbol="US500.cash", type=1, sl=6020, tp=0, volume=1,
                       comment="BERTO_" + "a" * 24)
        self.mt5.positions = [position]
        self.mt5.orders = [position]
        for action in ("protect", "close", "cancel"):
            result = self.send(self.intent(strategyId="BERTO_VARIANT_2", action=action,
                                           ticket="777", stopLoss=6010))
            self.assertEqual(result["status"], "REJECTED")
        self.assertEqual(self.mt5.sent, [])

    def test_profiles_reconcile_only_their_own_native_positions_orders_and_deals(self):
        main = Obj(ticket=11, identifier=11, position_id=11, magic=MAGIC, symbol="US500.cash",
                   comment="BERTO_" + "a" * 24)
        variant = Obj(ticket=22, identifier=22, position_id=22, magic=PROFILES["BERTO_VARIANT_2"][0],
                      symbol="US500.cash", comment="BERTOV2_" + "c" * 24)
        self.mt5.positions = [main, variant]
        self.mt5.orders = [main, variant]
        self.mt5.deals = [main, variant]
        self.mt5.history_orders = [main, variant]
        for profile, ticket in ((MAIN_ID, 11), ("BERTO_VARIANT_2", 22)):
            state = native_state(self.service, profile)
            self.assertEqual(state["strategyId"], profile)
            for field in ("positions", "orders", "deals", "historyOrders"):
                self.assertEqual([row["ticket"] for row in state[field]], [ticket])

    def test_berto3_native_state_reports_only_its_verified_dax_channel(self):
        magic, prefix = PROFILES["BERTO_DAX_0910_DEMO"]
        self.mt5.positions = [Obj(ticket=33, identifier=33, magic=magic, symbol="GER40.cash",
                                  comment=prefix + "d" * 24)]
        self.mt5.orders = [Obj(ticket=34, magic=magic, symbol="GER40.cash", comment=prefix + "e" * 24)]
        self.mt5.deals = [Obj(ticket=35, position_id=33, magic=magic, symbol="GER40.cash", entry=0)]
        self.mt5.history_orders = [Obj(ticket=34, magic=magic, symbol="GER40.cash", comment=prefix + "e" * 24)]
        state = native_state(self.service, "BERTO_DAX_0910_DEMO")
        self.assertEqual(state["normalizedSymbol"], "DAX")
        self.assertEqual(state["brokerSymbol"], "GER40.cash")
        self.assertEqual(state["equity"], 10000)
        self.assertEqual(state["marketOccupancy"], {"orders": 1, "positions": 1})
        self.assertEqual([row["ticket"] for row in state["positions"]], [33])
        self.assertEqual([row["ticket"] for row in state["orders"]], [34])
        self.assertEqual([row["ticket"] for row in state["deals"]], [35])

    def test_berto3_refuses_a_dax_alias_that_collides_with_us500(self):
        self.service.config["symbols"]["DAX"]["broker_symbol"] = "US500.cash"
        with self.assertRaises(BridgeError):
            native_state(self.service, "BERTO_DAX_0910_DEMO")
        result = self.send(self.intent(strategyId="BERTO_DAX_0910_DEMO",
                                       brokerSymbol="US500.cash", entry=6000,
                                       stopLoss=5990, riskBudget=50))
        self.assertEqual(result["status"], "REJECTED")
        self.assertEqual(self.mt5.sent, [])

    def test_open_profit_snapshot_excludes_manual_other_magic_comment_and_symbol(self):
        def position(ticket, magic, symbol, comment, profit):
            return Obj(ticket=ticket, identifier=ticket, magic=magic, symbol=symbol,
                       comment=comment, profit=profit)
        self.mt5.positions = [
            position(11, MAGIC, "US500.cash", "BERTO_" + "a" * 24, 7),
            position(12, MAGIC, "US500.cash", "BERTO_" + "b" * 24, -2),
            position(21, 0, "US500.cash", "manual", 100),
            position(22, 0, "US500.cash", "BERTO_" + "a" * 24, 200),
            position(23, MAGIC, "US500.cash", "another_bot", 300),
            position(24, MAGIC, "OTHER", "BERTO_" + "a" * 24, 400),
            position(25, PROFILES["BERTO_VARIANT_2"][0], "US500.cash", "BERTOV2_" + "c" * 24, 500),
        ]
        snapshot = native_state(self.service)
        self.assertEqual([row["ticket"] for row in snapshot["positions"]], [11, 12])
        self.assertEqual(sum(row["profit"] for row in snapshot["positions"]), 5)
        self.mt5.positions = []
        self.assertEqual(native_state(self.service)["positions"], [])

    def test_variant2_keeps_live_stale_tick_occupied_symbol_and_unknown_profile_guards(self):
        with self.assertRaises(BridgeError):
            self.send(self.intent(strategyId="UNKNOWN"))
        with self.assertRaises(BridgeError):
            native_state(self.service, "UNKNOWN")
        self.account.trade_mode = 2
        self.assertEqual(self.send(self.intent(strategyId="BERTO_VARIANT_2"))["status"], "REJECTED")
        self.account.trade_mode = 0
        self.mt5.tick.time -= 60
        self.assertEqual(self.send(self.intent(strategyId="BERTO_VARIANT_2"))["status"], "REJECTED")
        self.mt5.tick.time += 60
        self.mt5.positions = [Obj(ticket=9, symbol="US500.cash")]
        self.assertEqual(self.send(self.intent(strategyId="BERTO_VARIANT_2"))["status"], "REJECTED")
        self.assertEqual(self.mt5.sent, [])

    def test_berto3_uses_separate_magic_symbol_market_order_and_half_percent_risk(self):
        intent = self.intent(strategyId="BERTO_DAX_0910_DEMO", brokerSymbol="GER40.cash",
                             entry=6000, stopLoss=5990, riskBudget=50)
        self.assertEqual(self.send(intent)["status"], "CONFIRMED")
        self.assertEqual(len(self.mt5.sent), 1)
        request = self.mt5.sent[0]
        self.assertEqual(request["symbol"], "GER40.cash")
        self.assertEqual(request["magic"], PROFILES["BERTO_DAX_0910_DEMO"][0])
        self.assertTrue(request["comment"].startswith("BERTO3_"))
        self.assertEqual(request["action"], self.mt5.TRADE_ACTION_DEAL)
        self.assertIsNone(intent["takeProfit"])

    def test_berto3_rejects_alias_changes_wide_spread_chase_tp_and_excess_risk(self):
        base = self.intent(strategyId="BERTO_DAX_0910_DEMO", brokerSymbol="GER40.cash",
                           entry=6000, stopLoss=5990, riskBudget=50)
        self.assertEqual(self.send({**base, "requestId": "c" * 64, "brokerSymbol": "DAX"})["status"], "REJECTED")
        self.mt5.tick.ask = 6005
        self.assertEqual(self.send({**base, "requestId": "d" * 64})["status"], "REJECTED")
        self.mt5.tick.ask = 6000.5
        self.assertEqual(self.send({**base, "requestId": "e" * 64, "entry": 5990})["status"], "REJECTED")
        self.assertEqual(self.send({**base, "requestId": "f" * 64, "takeProfit": 6010})["status"], "REJECTED")
        self.assertEqual(self.send({**base, "requestId": "1" * 64, "riskBudget": 51})["status"], "REJECTED")
        self.assertEqual(self.mt5.sent, [])

    def test_berto3_session_exit_closes_only_its_own_dax_position(self):
        self.send(self.intent(strategyId="BERTO_DAX_0910_DEMO", brokerSymbol="GER40.cash",
                              entry=6000, stopLoss=5990, riskBudget=50))
        import sqlite3
        with closing(sqlite3.connect(str(self.path))) as journal:
            journal.execute("UPDATE sessions SET exit_at=?",
                            ((datetime.now(timezone.utc) - timedelta(minutes=1)).isoformat(),))
            journal.commit()
        dax_magic, dax_prefix = PROFILES["BERTO_DAX_0910_DEMO"]
        self.mt5.positions = [
            Obj(ticket=33, magic=dax_magic, symbol="GER40.cash", comment=dax_prefix + "a" * 24,
                type=0, sl=5990, tp=0, volume=1),
            Obj(ticket=11, magic=MAGIC, symbol="US500.cash", comment="BERTO_" + "b" * 24,
                type=0, sl=5990, tp=0, volume=1),
        ]
        self.mt5.resultcode = self.mt5.TRADE_RETCODE_DONE
        enforce_session_exit(self.service)
        self.assertEqual(len(self.mt5.sent), 2)
        self.assertEqual(self.mt5.sent[1]["position"], 33)
        self.assertEqual(self.mt5.sent[1]["symbol"], "GER40.cash")
        self.assertEqual(self.mt5.sent[1]["magic"], dax_magic)

    def test_variant2_local_exit_guard_preserves_profile_and_legacy_session_schema(self):
        self.send(self.intent(strategyId="BERTO_VARIANT_2"))
        import sqlite3
        with closing(sqlite3.connect(str(self.path))) as journal:
            journal.execute("UPDATE sessions SET exit_at=?", ((datetime.now(timezone.utc)-timedelta(minutes=1)).isoformat(),))
            journal.commit()
        self.mt5.positions = [Obj(ticket=900, magic=PROFILES["BERTO_VARIANT_2"][0], symbol="US500.cash",
                                 comment="BERTOV2_" + "a" * 24, type=1, sl=6020, tp=0, volume=1)]
        self.mt5.resultcode = self.mt5.TRADE_RETCODE_DONE
        enforce_session_exit(self.service)
        self.assertEqual(len(self.mt5.sent), 2)
        self.assertEqual(self.mt5.sent[1]["magic"], PROFILES["BERTO_VARIANT_2"][0])
        self.assertEqual(self.mt5.sent[1]["position"], 900)

    def test_legacy_session_migration_keeps_principal_identity_and_exits_both_profiles(self):
        import sqlite3
        past = (datetime.now(timezone.utc)-timedelta(minutes=1)).isoformat()
        with closing(sqlite3.connect(str(self.path))) as journal:
            journal.execute("CREATE TABLE sessions (id TEXT PRIMARY KEY, account TEXT, symbol TEXT, settings TEXT, exit_at TEXT)")
            journal.execute("INSERT INTO sessions VALUES (?,?,?,?,?)",
                            ("e" * 64, "12345", "US500.cash", "b" * 64, past))
            journal.commit()
        self.send(self.intent(strategyId="BERTO_VARIANT_2"))
        with closing(sqlite3.connect(str(self.path))) as journal:
            identities = dict(journal.execute("SELECT id,strategy FROM sessions"))
            self.assertEqual(identities["e" * 64], MAIN_ID)
            self.assertEqual(identities["a" * 64], "BERTO_VARIANT_2")
            journal.execute("UPDATE sessions SET exit_at=?", (past,))
            journal.commit()
        self.mt5.positions = [
            Obj(ticket=900, magic=MAGIC, symbol="US500.cash", comment="BERTO_" + "e" * 24,
                type=1, sl=6020, tp=0, volume=1),
            Obj(ticket=901, magic=PROFILES["BERTO_VARIANT_2"][0], symbol="US500.cash",
                comment="BERTOV2_" + "a" * 24, type=1, sl=6020, tp=0, volume=1),
        ]
        self.mt5.resultcode = self.mt5.TRADE_RETCODE_DONE
        enforce_session_exit(self.service)
        self.assertEqual([r.get("position") for r in self.mt5.sent[1:]], [900, 901])
        self.assertEqual([r["magic"] for r in self.mt5.sent[1:]], [MAGIC, PROFILES["BERTO_VARIANT_2"][0]])

    def intent(self, **changes):
        value = dict(action="place", requestId="a" * 64, settingsHash="b" * 64,
                     accountId="12345", brokerSymbol="US500.cash", expiresAt=(datetime.now(timezone.utc)+timedelta(seconds=15)).isoformat(),
                     sessionExitAt=(datetime.now(timezone.utc)+timedelta(minutes=20)).isoformat(),
                     side="buy", volume=1.0, entry=6001, stopLoss=5988, takeProfit=None, riskBudget=13)
        value.update(changes)
        return value

    def send(self, value):
        return execute(self.service, base64.urlsafe_b64encode(json.dumps(value).encode()).decode().rstrip("="), self.path)

    def test_protected_pending_and_idempotent_delivery(self):
        intent = self.intent()
        first = self.send(intent)
        second = self.send(intent)
        self.assertEqual(first, second)
        self.assertEqual(first["status"], "CONFIRMED")
        self.assertEqual(len(self.mt5.sent), 1)
        request = self.mt5.sent[0]
        self.assertEqual(request["sl"], 5988)
        self.assertEqual(request["type"], self.mt5.ORDER_TYPE_BUY_STOP)
        exit_at = datetime.fromisoformat(intent["sessionExitAt"])
        self.assertEqual(request["expiration"], int((exit_at + axi_offset(exit_at)).timestamp()))

    def test_live_and_wrong_symbol_never_send(self):
        self.account.trade_mode = 2
        self.assertEqual(self.send(self.intent())["status"], "REJECTED")
        self.account.trade_mode = 0
        self.assertEqual(self.send(self.intent(brokerSymbol="EURUSD"))["status"], "REJECTED")
        self.assertEqual(self.mt5.sent, [])

    def test_no_opt_in_no_order(self):
        self.service.berto_demo_enabled = False
        with self.assertRaises(BridgeError): self.send(self.intent())
        self.assertEqual(self.mt5.sent, [])

    def test_occupancy_read_failure_is_not_an_empty_account(self):
        self.mt5.positions = None
        self.assertEqual(self.send(self.intent())["status"], "REJECTED")
        self.assertEqual(self.mt5.sent, [])

    def test_no_expiration_support_refuses_pending(self):
        self.mt5.info.expiration_mode = 0
        self.assertEqual(self.send(self.intent())["status"], "REJECTED")
        self.assertEqual(self.mt5.sent, [])

    def test_stale_quote_spread_and_risk_refused(self):
        self.mt5.tick.time -= 60
        self.assertEqual(self.send(self.intent())["status"], "REJECTED")
        self.mt5.tick.time += 60
        self.mt5.tick.ask = 6003
        self.assertEqual(self.send(self.intent())["status"], "REJECTED")
        self.mt5.tick.ask = 6000.5
        self.assertEqual(self.send(self.intent(riskBudget=12))["status"], "REJECTED")
        self.assertEqual(self.mt5.sent, [])

    def test_uncertain_submission_cannot_be_replayed(self):
        intent = self.intent()
        self.mt5.empty_result = True
        with self.assertRaises(BridgeError): self.send(intent)
        with self.assertRaises(BridgeError): self.send(intent)
        self.assertEqual(len(self.mt5.sent), 1)

    def test_crash_after_broker_effect_before_result_commit_never_resubmits_on_restart(self):
        intent = self.intent()
        original = self.mt5.order_send

        def crash_after_effect(request):
            original(request)
            raise SystemExit("simulated process crash")

        with patch.object(self.mt5, "order_send", side_effect=crash_after_effect):
            with self.assertRaises(SystemExit):
                self.send(intent)
        self.assertEqual(len(self.mt5.sent), 1)
        # A new invocation opens the same durable journal, as after a restart.
        with self.assertRaisesRegex(BridgeError, "uncertain.*reconcile"):
            self.send(intent)
        self.assertEqual(len(self.mt5.sent), 1)

    def test_completed_journal_result_survives_restart_without_another_order(self):
        intent = self.intent()
        first = self.send(intent)
        self.assertEqual(first["status"], "CONFIRMED")
        self.assertEqual(self.send(intent), first)
        self.assertEqual(len(self.mt5.sent), 1)

    def test_broker_refusal_is_also_persisted_when_its_ack_may_be_lost(self):
        intent = self.intent()
        self.mt5.resultcode = 10006
        rejected = self.send(intent)
        self.assertEqual(rejected["status"], "REJECTED")
        self.mt5.resultcode = self.mt5.TRADE_RETCODE_PLACED
        self.assertEqual(self.send(intent), rejected)
        self.assertEqual(len(self.mt5.sent), 1)

    def test_two_concurrent_clients_with_same_intent_cannot_duplicate_the_native_effect(self):
        import threading
        from concurrent.futures import ThreadPoolExecutor
        entered, release = threading.Event(), threading.Event()
        original = self.mt5.order_send

        def hold_effect(request):
            result = original(request)
            entered.set()
            if not release.wait(5):
                raise RuntimeError("test release timeout")
            return result

        intent = self.intent()
        with patch.object(self.mt5, "order_send", side_effect=hold_effect):
            with ThreadPoolExecutor(max_workers=2) as pool:
                first = pool.submit(self.send, intent)
                try:
                    self.assertTrue(entered.wait(5))
                    with self.assertRaisesRegex(BridgeError, "uncertain.*reconcile"):
                        self.send(intent)
                finally:
                    release.set()
                self.assertEqual(first.result()["status"], "CONFIRMED")
        self.assertEqual(len(self.mt5.sent), 1)

    def test_transport_validity_expiring_during_preflight_blocks_order_send(self):
        value = self.intent()
        encoded = base64.urlsafe_b64encode(json.dumps(value).encode()).decode().rstrip("=")
        with patch("berto_demo.time.monotonic", side_effect=[0.0, 2.0]):
            result = execute(self.service, encoded, self.path, operation_deadline_monotonic=1.0)
        self.assertEqual(result["status"], "REJECTED")
        self.assertEqual(self.mt5.sent, [])

    def test_timeout_and_partial_are_uncertain_not_rejected(self):
        for code in (10012, 10010):
            with self.subTest(code=code):
                value = self.intent(requestId=f"{code:064x}")
                self.mt5.resultcode = code
                self.assertEqual(self.send(value)["status"], "UNCERTAIN")
                count = len(self.mt5.sent)
                self.assertEqual(self.send(value)["status"], "UNCERTAIN")
                self.assertEqual(len(self.mt5.sent), count)

    def test_preflight_refusal_can_retry_exit_without_duplicate_order(self):
        self.mt5.positions = [Obj(ticket=99, magic=MAGIC, symbol="US500.cash", type=0, volume=1,
                                  sl=5988, tp=0, comment="BERTO_" + "a"*24)]
        intent = self.intent(action="close", ticket="99")
        self.mt5.checkcode = 1
        self.assertEqual(self.send(intent)["status"], "REJECTED")
        self.assertEqual(len(self.mt5.sent), 0)
        self.mt5.checkcode = 0
        self.mt5.resultcode = self.mt5.TRADE_RETCODE_DONE
        self.assertEqual(self.send(intent)["status"], "CONFIRMED")
        self.send(intent)
        self.assertEqual(len(self.mt5.sent), 1)

    def test_preflight_refusal_records_native_code_comment_and_request_without_sending(self):
        self.mt5.order_check = lambda request: Obj(retcode=10019, comment="No money", secret="not exported")
        result = self.send(self.intent())
        self.assertEqual(result["status"], "REJECTED")
        self.assertEqual(result["retcode"], 10019)
        evidence = result["preflight"]
        self.assertEqual(evidence["stage"], "MT5_ORDER_CHECK")
        self.assertEqual(evidence["comment"], "No money")
        self.assertEqual(evidence["request"]["symbol"], "US500.cash")
        self.assertEqual(evidence["request"]["type_filling"], self.mt5.ORDER_FILLING_RETURN)
        self.assertEqual(evidence["request"]["sl"], self.intent()["stopLoss"])
        self.assertIsNotNone(datetime.fromisoformat(evidence["observedAt"]).tzinfo)
        self.assertIn("No money", result["reason"])
        self.assertNotIn("secret", json.dumps(evidence))
        self.assertNotIn("account", evidence["request"])
        self.assertEqual(self.mt5.sent, [])

    def test_empty_preflight_records_terminal_last_error_not_an_invented_broker_code(self):
        self.mt5.order_check = lambda request: None
        self.mt5.last_error = lambda: (-10004, "No IPC connection")
        result = self.send(self.intent())
        self.assertEqual(result["status"], "REJECTED")
        self.assertNotIn("retcode", result)
        self.assertEqual(result["preflight"]["lastError"], {"code": -10004, "message": "No IPC connection"})
        self.assertIn("MT5 order_check failed without a result", result["reason"])
        self.assertIn("No IPC connection", result["reason"])
        self.assertEqual(self.mt5.sent, [])

    def test_diagnostic_collection_failure_never_sends_an_order(self):
        self.mt5.order_check = lambda request: None
        def unavailable():
            raise RuntimeError("terminal disconnected")
        self.mt5.last_error = unavailable
        result = self.send(self.intent())
        self.assertEqual(result["status"], "REJECTED")
        self.assertIsNone(result["preflight"]["lastError"])
        self.assertEqual(self.mt5.sent, [])

    def test_stop_cannot_loosen_or_act_on_unowned_position(self):
        position = Obj(ticket=99, magic=MAGIC, symbol="US500.cash", type=0, volume=1, sl=5988, tp=0)
        self.mt5.positions = [position]
        self.assertEqual(self.send(self.intent(action="protect", ticket="99", stopLoss=5987))["status"], "REJECTED")
        position.magic = 42
        self.assertEqual(self.send(self.intent(action="close", ticket="99"))["status"], "REJECTED")
        self.assertEqual(self.mt5.sent, [])

    def test_state_includes_cancellation_history_and_costs(self):
        self.mt5.history_orders = [Obj(ticket=1234, state=2, position_id=0, time_done=123,
                                      magic=MAGIC, symbol="US500.cash", comment="BERTO_" + "a"*24)]
        state = native_state(self.service)
        self.assertEqual(state["historyOrders"][0]["state"], 2)
        self.assertTrue(state["executionAvailable"])

    def test_local_session_guard_closes_only_expired_owned_operations(self):
        value = self.intent()
        self.send(value)
        import sqlite3
        with closing(sqlite3.connect(self.path)) as journal:
            journal.execute("UPDATE sessions SET exit_at=?", ((datetime.now(timezone.utc)-timedelta(minutes=1)).isoformat(),))
            journal.commit()
        self.mt5.orders = [Obj(ticket=1234, magic=MAGIC, symbol="US500.cash", comment="BERTO_"+"a"*24),
                           Obj(ticket=9999, magic=42, symbol="US500.cash", comment="MANUAL")]
        enforce_session_exit(self.service)
        self.assertEqual(self.mt5.sent[-1]["action"], self.mt5.TRADE_ACTION_REMOVE)
        self.assertEqual(self.mt5.sent[-1]["order"], 1234)
        count = len(self.mt5.sent)
        enforce_session_exit(self.service)
        self.assertEqual(len(self.mt5.sent), count)

    def test_clock_follows_us_not_rome_dst(self):
        for iso, hours in (("2026-01-15T12:00:00+00:00", 2), ("2026-03-20T12:00:00+00:00", 3),
                           ("2026-10-28T12:00:00+00:00", 3), ("2026-11-15T12:00:00+00:00", 2)):
            moment = datetime.fromisoformat(iso)
            self.assertEqual(axi_offset(moment), timedelta(hours=hours))
            self.assertEqual(native_utc((moment+axi_offset(moment)).timestamp()), moment)


if __name__ == "__main__":
    unittest.main()
