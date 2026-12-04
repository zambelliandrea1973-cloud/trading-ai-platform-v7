import datetime as dt
import io
import json
import re
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from axi_server_time import AmbiguousServerTime, server_epoch_to_utc, utc_to_server_epoch
from mt4_file_bridge import FileExchange, Mt4ReadService, ReadError, quote_timestamp_ms
from mt4_outbound_client import OutboundClient, resolve_broker_symbols, safe_command_path

HERE = Path(__file__).resolve().parent
UTC = dt.timezone.utc


def server_epoch(year, month, day, hour, minute=0):
    return int(dt.datetime(year, month, day, hour, minute, tzinfo=UTC).timestamp())


class AxiServerTimeTest(unittest.TestCase):
    def test_winter_is_gmt_plus_two(self):
        self.assertEqual(server_epoch_to_utc(server_epoch(2026, 1, 15, 12)),
                         dt.datetime(2026, 1, 15, 10, tzinfo=UTC))

    def test_summer_is_gmt_plus_three(self):
        self.assertEqual(server_epoch_to_utc(server_epoch(2026, 7, 15, 12)),
                         dt.datetime(2026, 7, 15, 9, tzinfo=UTC))

    def test_follows_us_not_european_dst(self):
        # 2026-03-10: US already on DST (since 8 March), Europe not yet.
        self.assertEqual(server_epoch_to_utc(server_epoch(2026, 3, 10, 12)),
                         dt.datetime(2026, 3, 10, 9, tzinfo=UTC))

    def test_round_trip(self):
        for instant in (dt.datetime(2026, 12, 3, 14, 31, tzinfo=UTC), dt.datetime(2026, 6, 1, 0, 0, tzinfo=UTC)):
            self.assertEqual(server_epoch_to_utc(utc_to_server_epoch(instant)), instant)

    def test_fall_back_hour_is_refused(self):
        # 2026-11-01 01:30 New York happens twice -> server 08:30.
        with self.assertRaises(AmbiguousServerTime):
            server_epoch_to_utc(server_epoch(2026, 11, 1, 8, 30))

    def test_spring_forward_gap_is_refused(self):
        # 2026-03-08 02:30 New York does not exist -> server 09:30.
        with self.assertRaises(AmbiguousServerTime):
            server_epoch_to_utc(server_epoch(2026, 3, 8, 9, 30))


class ReadOnlyContractTest(unittest.TestCase):
    def test_ea_has_no_trading_functions(self):
        source = (HERE / "VectorAI_MT4_Bridge.mq4").read_text(encoding="utf-8")
        for name in ("OrderSend", "OrderClose", "OrderModify", "OrderDelete", "OrderCloseBy"):
            self.assertIsNone(re.search(rf"\b{name}\s*\(", source), name)

    def test_python_has_no_order_commands(self):
        for name in ("mt4_outbound_client.py", "mt4_file_bridge.py"):
            source = (HERE / name).read_text(encoding="utf-8")
            self.assertNotIn("op=order", source)
            self.assertNotIn("berto/execute", source)
        ea = (HERE / "VectorAI_MT4_Bridge.mq4").read_text(encoding="utf-8")
        self.assertIn('\\"complete\\":', ea)
        self.assertIn('\\"total\\":', ea)

    def test_command_paths_are_read_only(self):
        self.assertEqual(safe_command_path("health"), ("health", {}))
        self.assertEqual(safe_command_path("demo/order-context?accountId=1&normalizedSymbol=US500")[0],
                         "demo/order-context")
        for path in ("demo/orders", "berto/execute?intent=abc", "andrea10/execute?intent=abc",
                     "/health", "health?x=1", "rates?accountId=1&accountId=2", "../health",
                     "quote?accountId=1%2f"):
            self.assertIsNone(safe_command_path(path), path)

    def test_update_installer_verifies_backup_before_replacement(self):
        installer = (HERE / "01_AGGIORNA_MT4.cmd").read_text(encoding="utf-8")
        self.assertIn(r"\backups\MT4-EA-", installer)
        self.assertIn("fc /b", installer)
        self.assertLess(installer.index("fc /b"), installer.index('move /y "!TEMP_TARGET!"'))
        self.assertIn('if exist "%%~fT\\MQL4\\Experts"', installer)
        self.assertIn("Prima installazione del bridge MT4", installer)
        self.assertNotIn("AutoTrading", installer)


class OutboundClientTest(unittest.TestCase):
    class Transport:
        def __init__(self, command):
            self.command = command
            self.calls = []

        def request(self, url, payload, headers=None):
            self.calls.append((url, payload, headers))
            if url.endswith("/poll"):
                return 200, json.dumps({"commands": [self.command]}).encode()
            return 200, b'{"accepted":true}'

    @staticmethod
    def command(path):
        return {"id": "command-1", "claimToken": "A" * 43, "path": path,
                "executionRemainingMs": 5000, "resultCollectionRemainingMs": 5000}

    def test_poll_executes_only_read_path_and_authenticates_result(self):
        transport = self.Transport(self.command("health"))
        client = OutboundClient("device-1", "private-token", service({}), transport)

        self.assertEqual(client.poll_once(), 1)
        self.assertEqual(transport.calls[0][2], {"x-mt4-device-token": "private-token"})
        result = transport.calls[1]
        self.assertTrue(result[0].endswith("/result"))
        self.assertEqual(result[2], {"x-mt4-device-token": "private-token"})
        self.assertEqual(result[1]["statusCode"], 200)
        self.assertEqual(result[1]["body"]["status"], "healthy")

    def test_unsafe_command_returns_403_without_calling_reader(self):
        class Reader:
            def __init__(self):
                self.calls = 0

            def handle(self, *_args, **_kwargs):
                self.calls += 1
                raise AssertionError("Unsafe endpoint must not reach the MT4 reader.")

        reader = Reader()
        transport = self.Transport(self.command("demo/orders"))
        client = OutboundClient("device-1", "private-token", reader, transport)

        self.assertEqual(client.poll_once(), 1)
        self.assertEqual(reader.calls, 0)
        self.assertEqual(transport.calls[1][1]["statusCode"], 403)

    def test_broker_symbol_resolution_requires_an_exact_inventory_match(self):
        class Inventory:
            def request(self, _operation, _params, _deadline):
                return {"symbols": ["US500", "US2000.fs"]}

        with patch("builtins.input", return_value="US2000.fs"):
            self.assertEqual(resolve_broker_symbols(Inventory()), {
                "US500": "US500", "US2000": "US2000.fs"})


class FakeExchange:
    def __init__(self, replies, status=None):
        self.replies = replies
        self.calls = []
        self._status = status

    def status(self):
        return self._status

    def request(self, operation, params, deadline):
        self.calls.append((operation, params))
        reply = self.replies[operation]
        return reply(params) if callable(reply) else dict(reply)


NOW_MS = int(dt.datetime(2026, 12, 3, 14, 0, 30, tzinfo=UTC).timestamp() * 1000)
TICK_SERVER = server_epoch(2026, 12, 3, 16, 0) + 30  # 14:00:30 UTC in winter


def service(replies, status=None):
    base = {"symbols": {"ok": True, "symbols": ["US500", "US2000", "EURUSD"]}}
    if status is None:
        status = {"gmtMs": NOW_MS - 500, "connected": True, "demo": True, "login": "12345",
                  "server": "Axi-US50-Demo", "company": "Axi"}
    return Mt4ReadService(FakeExchange({**base, **replies}, status), "12345", {"US500": "US500"},
                          wall_ms=lambda: NOW_MS, monotonic=lambda: 0.0)


class ServiceTest(unittest.TestCase):
    def test_quote_timestamp_never_exceeds_tick_second(self):
        tick_ms = NOW_MS
        self.assertEqual(quote_timestamp_ms({"tickServerTime": TICK_SERVER, "changedGmtMs": tick_ms + 400}), tick_ms + 400)
        self.assertEqual(quote_timestamp_ms({"tickServerTime": TICK_SERVER, "changedGmtMs": tick_ms + 1400}), tick_ms + 999)
        self.assertEqual(quote_timestamp_ms({"tickServerTime": TICK_SERVER, "changedGmtMs": tick_ms + 9000}), tick_ms)
        self.assertEqual(quote_timestamp_ms({"tickServerTime": TICK_SERVER, "changedGmtMs": 0}), tick_ms)

    def test_health_requires_demo_and_fresh_ea(self):
        good = {"gmtMs": NOW_MS - 500, "connected": True, "demo": True, "login": "12345",
                "server": "Axi-US50-Demo", "company": "Axi"}
        self.assertEqual(service({}, good).handle("health", {})["status"], "healthy")
        with self.assertRaises(ReadError) as caught:
            service({}, {**good, "demo": False}).handle("health", {})
        self.assertEqual((caught.exception.status, caught.exception.terminal_state), (403, "DEMO_UNVERIFIED"))
        with self.assertRaises(ReadError):
            service({}, {**good, "gmtMs": NOW_MS - 10_000}).handle("health", {})
        with self.assertRaises(ReadError):
            service({}, {**good, "login": "999"}).handle("health", {})
        with self.assertRaises(ReadError) as caught:
            service({}, {**good, "server": "OtherBroker-Demo", "company": "Other Broker"}).handle("health", {})
        self.assertEqual((caught.exception.status, caught.exception.terminal_state), (403, "DEMO_UNVERIFIED"))

    def test_account_reports_verified_demo_identity(self):
        body = service({"account": {"ok": True, "login": "12345", "connected": True, "demo": True,
                                    "server": "Axi-US50-Demo", "company": "Axi",
                                    "currency": "EUR", "balance": 1000, "equity": 990, "margin": 10,
                                    "freeMargin": 980, "gmtMs": NOW_MS}}).handle("account", {})["account"]
        self.assertEqual((body["externalAccountId"], body["terminalType"], body["accountEnvironment"]),
                         ("12345", "MT4", "DEMO"))
        self.assertTrue(body["identityVerified"])

    def test_rates_convert_server_time_and_filter_range(self):
        bars = [[server_epoch(2026, 12, 3, 15, 58), 1, 2, 0.5, 1.5, 10],
                [server_epoch(2026, 12, 3, 15, 59), 1.5, 2, 1, 1.8, 12]]
        svc = service({"rates": {"ok": True, "symbol": "US500", "bars": bars}})
        body = svc.handle("rates", {"accountId": ["12345"], "normalizedSymbol": ["US500"], "symbol": ["US500"],
                                    "timeframe": ["M1"], "from": ["2026-12-03T13:59:00.000Z"],
                                    "to": ["2026-12-03T14:00:00.000Z"]})
        self.assertEqual([c["timestamp"] for c in body["candles"]], ["2026-12-03T13:59:00.000Z"])
        self.assertEqual(body["provenance"], {"source": "mt4-terminal", "dataType": "native-rates"})
        operation, params = svc.exchange.calls[-1]
        self.assertEqual((operation, params["period"], params["from"]), ("rates", "1", str(server_epoch(2026, 12, 3, 15, 59))))

    def test_history_exposes_terminal_proof_and_preserves_period_bounds(self):
        order = {
            "ticket": 44, "symbol": "US500", "side": "buy", "volume": 0.1,
            "openPrice": 6000, "closePrice": 6001, "openServerTime": server_epoch(2026, 12, 3, 15),
            "closeServerTime": server_epoch(2026, 12, 3, 16), "profit": 10,
            "swap": -1, "commission": -2, "magic": 260947, "comment": "RS 6000",
        }
        reply = {"ok": True, "login": "12345", "server": "Axi-US50-Demo", "company": "Axi",
                 "currency": "EUR", "connected": True, "demo": True,
                 "orders": [order], "complete": True, "total": 1}
        svc = service({"history": reply})
        body = svc.handle("history", {
            "from": ["2026-12-03T13:00:00.000Z"],
            "to": ["2026-12-03T14:00:00.000Z"],
        })
        self.assertEqual((body["complete"], body["total"], len(body["history"])), (True, 1, 1))
        operation, params = svc.exchange.calls[-1]
        self.assertEqual(operation, "history")
        self.assertEqual(params["from"], str(server_epoch(2026, 12, 3, 15)))
        self.assertEqual(params["to"], str(server_epoch(2026, 12, 3, 16)))

    def test_capped_history_never_claims_complete_coverage(self):
        order = {
            "ticket": 44, "symbol": "US500", "side": "buy", "volume": 0.1,
            "openPrice": 6000, "closePrice": 6001, "openServerTime": server_epoch(2026, 12, 3, 15),
            "closeServerTime": server_epoch(2026, 12, 3, 16), "profit": 10,
            "swap": -1, "commission": -2, "magic": 260947, "comment": "RS 6000",
        }
        reply = {"ok": True, "login": "12345", "server": "Axi-US50-Demo", "company": "Axi",
                 "currency": "EUR", "connected": True, "demo": True,
                 "orders": [order], "complete": False, "total": 6001}
        body = service({"history": reply}).handle("history", {})
        self.assertEqual((body["complete"], body["total"], len(body["history"])), (False, 6001, 1))

    def test_older_terminal_without_coverage_metadata_fails_closed(self):
        order = {
            "ticket": 44, "symbol": "US500", "side": "buy", "volume": 0.1,
            "openPrice": 6000, "closePrice": 6001, "openServerTime": server_epoch(2026, 12, 3, 15),
            "closeServerTime": server_epoch(2026, 12, 3, 16), "profit": 10,
            "swap": -1, "commission": -2, "magic": 260947, "comment": "RS 6000",
        }
        reply = {"ok": True, "login": "12345", "server": "Axi-US50-Demo", "company": "Axi",
                 "currency": "EUR", "connected": True, "demo": True, "orders": [order]}
        body = service({"history": reply}).handle("history", {})
        self.assertEqual((body["complete"], body["total"]), (False, None))

    def test_wrong_account_and_unmapped_symbol_are_refused(self):
        svc = service({})
        with self.assertRaises(ReadError):
            svc.handle("symbols", {"accountId": ["999"]})
        with self.assertRaises(ReadError):
            svc.handle("quote", {"accountId": ["12345"], "normalizedSymbol": ["US2000"], "brokerSymbol": ["US2000"]})

    def test_paper_context_uses_account_currency_tick_value(self):
        reply = {"ok": True, "symbol": "US500", "bid": 6000.0, "ask": 6000.5, "point": 0.1,
                 "tickServerTime": TICK_SERVER, "changedGmtMs": NOW_MS, "gmtMs": NOW_MS,
                 "tickValue": 0.1, "tickSize": 0.1, "marginRequired": 300, "minLot": 0.1,
                 "lotStep": 0.1, "maxLot": 50, "accountCurrency": "EUR", "login": "12345",
                 "demo": True, "connected": True, "server": "Axi-US50-Demo", "company": "Axi"}
        body = service({"contract": reply}).handle(
            "demo/order-context", {"accountId": ["12345"], "normalizedSymbol": ["US500"]})
        self.assertEqual(body["contract"]["pointValuePerUnit"], 1.0)
        self.assertEqual(body["quote"]["provenance"]["source"], "mt4-terminal")
        self.assertEqual(body["quote"]["spreadPoints"], 5)

    def test_unknown_endpoint_is_refused(self):
        with self.assertRaises(ReadError) as caught:
            service({}).handle("demo/orders", {})
        self.assertEqual(caught.exception.status, 403)


class FileExchangeTest(unittest.TestCase):
    def test_requests_have_exact_crlf_even_with_windows_text_translation(self):
        # Demonstrate the previous writer's Windows-only wire corruption.
        output = io.BytesIO()
        writer = io.TextIOWrapper(output, encoding="ascii", newline="\r\n")
        writer.write("op=symbols\r\n")
        writer.flush()
        self.assertEqual(output.getvalue(), b"op=symbols\r\r\n")
        with tempfile.TemporaryDirectory() as folder:
            clock = [0.0]
            captured = []

            def sleep(seconds):
                clock[0] += seconds
                for request in (Path(folder) / "VectorAI_MT4" / "req").glob("*.req"):
                    captured.append(request.read_bytes())
                    response = Path(folder) / "VectorAI_MT4" / "res" / (request.stem + ".json")
                    response.write_bytes(b'{"ok":true,"symbols":["US500"]}')
                    request.unlink()

            exchange = FileExchange(Path(folder), clock=lambda: clock[0], sleep=sleep)
            with patch.object(Path, "write_text", side_effect=AssertionError("No text-mode wire writes")):
                self.assertEqual(exchange.request("symbols", {}, 1.0)["symbols"], ["US500"])
            self.assertEqual(captured, [b"op=symbols\r\n"])

    def test_round_trip_and_timeout_cleanup(self):
        with tempfile.TemporaryDirectory() as folder:
            clock = [0.0]

            def sleep(seconds):
                clock[0] += seconds
                requests = list((Path(folder) / "VectorAI_MT4" / "req").glob("*.req"))
                for request in requests:
                    if "op=account" in request.read_text():
                        (Path(folder) / "VectorAI_MT4" / "res" / (request.stem + ".json")).write_text(
                            '{"ok":true,"login":"1"}', encoding="ascii")
                        request.unlink()

            exchange = FileExchange(Path(folder), clock=lambda: clock[0], sleep=sleep)
            self.assertEqual(exchange.request("account", {}, 1.0)["login"], "1")
            with self.assertRaises(ReadError):
                exchange.request("symbols", {}, clock[0] + 0.1)
            self.assertEqual(list((Path(folder) / "VectorAI_MT4" / "req").glob("*.req")), [])
            with self.assertRaises(ReadError):
                exchange.request("order", {}, clock[0] + 1)


if __name__ == "__main__":
    unittest.main()
