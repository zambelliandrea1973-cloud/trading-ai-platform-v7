import datetime as dt
import http.server
import json
import tempfile
import threading
import unittest
from pathlib import Path
from types import SimpleNamespace as Obj
from unittest import mock

import outbound_client as client
from bridge import BridgeService


class FakeTransport:
    def __init__(self, replies=None):
        self.replies = list(replies or [])
        self.requests = []

    def request(self, method, url, payload, headers=None):
        self.requests.append((method, url, payload, headers or {}))
        if not self.replies:
            if url.endswith("/result"):
                return 200, b'{"accepted":true,"duplicate":true,"late":false}'
            return 200, b'{"commands":[]}'
        reply = self.replies.pop(0)
        if isinstance(reply, Exception):
            raise reply
        return reply


class RecordingService:
    def __init__(self, result=None):
        self.calls = []
        self.result = result or {"status": "healthy"}

    def handle(self, endpoint, query, operation_deadline_monotonic=None):
        self.calls.append((endpoint, query))
        return self.result


def valid_command(command_id, path="/api/health", expiry=None):
    if expiry is None:
        expiry = (dt.datetime.now(dt.timezone.utc) + dt.timedelta(minutes=2)).isoformat()
    remaining = int(max(0, (dt.datetime.fromisoformat(expiry.replace("Z", "+00:00")) -
                           dt.datetime.now(dt.timezone.utc)).total_seconds() * 1000))
    return {
        "id": command_id, "path": path, "expiresAt": expiry,
        "claimToken": "c" * 43, "executionRemainingMs": remaining,
        "resultCollectionUntil": (dt.datetime.now(dt.timezone.utc) +
                                  dt.timedelta(seconds=60)).isoformat(),
        "resultCollectionRemainingMs": 60000, "queueMs": 0, "claimDatabaseMs": 0,
    }


class OutboundClientTests(unittest.TestCase):
    def test_poll_identifies_process_before_mt5_initialization_failure(self):
        for initialize in (mock.Mock(return_value=False),
                           mock.Mock(side_effect=RuntimeError("private-terminal-secret"))):
            mt5 = mock.Mock()
            mt5.initialize = initialize
            service = BridgeService({
                "api_key": "private-config-secret", "terminal_path": r"C:\private\terminal64.exe",
                "account_id": "private-account", "symbols": {},
            }, mt5)
            transport = FakeTransport([
                (200, json.dumps({"commands": [valid_command("health", "health")]}).encode()),
                (200, b'{"accepted":true}'),
                (200, b'{"commands":[]}'),
            ])
            worker = self.make_client(transport, service)
            self.assertEqual(worker.poll_once(), 1)
            poll = transport.requests[0][2]
            self.assertEqual(set(poll), {"deviceId", "clientIdentity"})
            identity = poll["clientIdentity"]
            self.assertEqual(set(identity), {
                "bridgeRelease", "bridgeBuildId", "bridgeProtocol", "bridgeCapabilities",
            })
            self.assertEqual(identity["bridgeBuildId"], client.public_identity()["bridgeBuildId"])
            result = transport.requests[1][2]
            self.assertEqual(result["statusCode"], 503)
            self.assertEqual(result["body"]["terminalState"], "UNREACHABLE")
            self.assertNotIn("private-", json.dumps(poll) + json.dumps(result))
            self.assertNotIn("secret-test-token", json.dumps(poll) + json.dumps(result))
            self.assertEqual(worker.poll_once(), 0)
            self.assertEqual(transport.requests[2][2]["clientIdentity"], identity)
            mt5.account_info.assert_not_called()

    def make_client(self, transport, service=None):
        return client.OutboundClient(
            client.APPROVED_APP_URL, "device-test-id", "secret-test-token",
            service or RecordingService(), transport,
        )

    def test_url_requires_exact_approved_https_url(self):
        self.assertEqual(client.validate_app_url(client.APPROVED_APP_URL),
                         client.APPROVED_APP_URL)
        for value in (
            "http://trading-ai-platform-v-7.replit.app",
            "https://user:pass@trading-ai-platform-v-7.replit.app",
            "https://trading-ai-platform-v-7.replit.app/other",
            "https://evil.example",
            "https://trading-ai-platform-v-7.replit.app:443",
        ):
            with self.subTest(value=value), self.assertRaises(client.SafeClientError):
                client.validate_app_url(value)

    def test_enrollment_uses_contract_status_and_token_field(self):
        transport = FakeTransport([(
            201, b'{"deviceId":"device-from-contract","token":"token-from-contract"}',
        )])
        device_id, token = client.enroll(
            client.APPROVED_APP_URL, "one-time-code", transport,
        )
        self.assertEqual(device_id, "device-from-contract")
        self.assertEqual(token, "token-from-contract")
        request = transport.requests[0]
        self.assertEqual(request[0], "POST")
        self.assertTrue(request[1].endswith("/outbound/enroll"))
        self.assertEqual(request[2], {"pairingCode": "one-time-code"})

    def test_packaged_config_path_does_not_assume_repository_depth(self):
        with tempfile.TemporaryDirectory() as directory:
            profile = Path(directory) / "UserProfile"
            packaged_script = profile / "Desktop" / "PortableBridge" / "outbound_client.py"
            local_app_data = profile / "AppData" / "Local"
            expected = local_app_data / client.CONFIG_RELATIVE_PATH
            packaged_script.parent.mkdir(parents=True)
            local_app_data.mkdir(parents=True)
            self.assertIsNone(client.find_repository_root(packaged_script))
            with mock.patch.dict("os.environ", {"LOCALAPPDATA": str(local_app_data)}):
                self.assertEqual(client.config_path(source_file=packaged_script), expected)

    def test_auth_401_requires_explicit_reenrollment_and_never_enrolls(self):
        transport = FakeTransport([(401, b'{"message":"do not print"}')])
        instance = self.make_client(transport)
        with self.assertRaisesRegex(client.SafeClientError, "explicitly re-enroll"):
            instance.poll_once()
        self.assertEqual(len(transport.requests), 1)
        self.assertTrue(transport.requests[0][0] == "POST")
        self.assertTrue(transport.requests[0][1].endswith("/outbound/poll"))
        self.assertNotIn("secret-test-token", repr(transport.requests[0][2]))
        self.assertEqual(transport.requests[0][3]["x-mt5-device-token"], "secret-test-token")

    def test_reconnect_keeps_same_device_identity_and_never_reenrolls(self):
        transport = FakeTransport([
            client.SafeClientError("temporary network failure"),
            (200, b'{"commands":[]}'),
            (401, b""),
        ])
        instance = self.make_client(transport)
        with mock.patch.object(client.time, "sleep") as sleep, \
                mock.patch("market_broadcast.MarketBroadcaster.start"), \
                mock.patch("builtins.print"):
            result = instance.run()
        self.assertEqual(result, 2)
        self.assertEqual(len(transport.requests), 3)
        self.assertTrue(all(item[2]["deviceId"] == "device-test-id"
                            for item in transport.requests))
        self.assertTrue(all(set(item[2]) == {"deviceId", "clientIdentity"}
                            for item in transport.requests))
        self.assertEqual([call.args[0] for call in sleep.call_args_list], [0.75, 0.75])

    def test_config_retains_device_identity_outside_repo(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "config.json"
            document = {
                "app_url": client.APPROVED_APP_URL,
                "device_id": "device-identity-stable",
                "device_token_dpapi": "opaque-ciphertext",
                "terminal_path": r"C:\MT5\terminal64.exe",
                "account_id": "demo-account-local",
                "symbols": {"US500": {"broker_symbol": "US500", "timeframes": ["M1"]}},
            }
            with mock.patch.object(client, "secure_storage_directory"):
                client.save_config(path, document)
            with mock.patch.object(client, "dpapi_unprotect", return_value="token"):
                loaded = client.load_config(path)
            self.assertEqual(loaded["stored"]["device_id"], "device-identity-stable")
            self.assertEqual(loaded["token"], "token")
            self.assertNotIn('"token"', path.read_text(encoding="utf-8"))

    def test_expired_and_disallowed_commands_are_rejected_without_execution(self):
        expired = (dt.datetime.now(dt.timezone.utc) - dt.timedelta(minutes=1)).isoformat()
        transport = FakeTransport([(
            200, json.dumps({"commands": [
                valid_command("expired", expiry=expired),
                valid_command("writer", "/api/orders"),
                valid_command("external", "https://evil.example/api/health"),
            ]}).encode(),
        ), (200, b'{"accepted":true}'), (200, b'{"accepted":true}'), (200, b'{"accepted":true}')])
        service = RecordingService()
        self.assertEqual(self.make_client(transport, service).poll_once(), 3)
        self.assertEqual(service.calls, [])
        results = [request[2] for request in transport.requests[1:]]
        self.assertEqual([result["statusCode"] for result in results], [410, 403, 403])

    def test_contract_bare_paths_and_read_only_aliases(self):
        self.assertEqual(client._safe_command_path("account"), ("account", {}))
        self.assertEqual(client._safe_command_path("quote"), ("quotes", {}))
        self.assertEqual(
            client._safe_command_path("rates/m1?accountId=1&normalizedSymbol=US500&symbol=US500&count=10"),
            ("rates", {"accountId": ["1"], "normalizedSymbol": ["US500"],
                       "symbol": ["US500"], "count": ["10"], "timeframe": ["M1"]}),
        )
        self.assertIsNone(client._safe_command_path("orders"))
        self.assertIsNone(client._safe_command_path("rates/m1?timeframe=H1"))
        self.assertEqual(
            client._safe_command_path("berto/state?strategyId=BERTO_DAX_0910_DEMO"),
            ("berto/state", {"strategyId": ["BERTO_DAX_0910_DEMO"]}),
        )

    def test_verified_dax_setup_preserves_pairing_and_requires_exact_distinct_symbol(self):
        requested_history = []
        stored = {
            "account_id": "12345",
            "device_id": "paired-device",
            "symbols": {"US500": {"broker_symbol": "US500.cash", "timeframes": ["M1"]}},
        }
        mt5 = Obj(
            ACCOUNT_TRADE_MODE_DEMO=0, TIMEFRAME_M1=1, TIMEFRAME_M15=2, TIMEFRAME_D1=3,
            account_info=lambda: Obj(login=12345, trade_mode=0, server="Axi-Demo", company="Axi"),
            terminal_info=lambda: Obj(connected=True),
            symbols_get=lambda: [Obj(name="GER40.cash"), Obj(name="US500.cash")],
            symbol_select=lambda _symbol, enabled: enabled,
            symbol_info=lambda _symbol: Obj(trade_tick_size=0.5, volume_min=0.1, volume_max=10,
                                             volume_step=0.1, digits=1),
            copy_rates_from_pos=lambda _symbol, timeframe, start, count: (
                requested_history.append((timeframe, start, count)) or [object()] * count),
        )
        updated = client.exact_dax_mapping(mt5, stored, "GER40.cash")
        self.assertEqual(requested_history, [(1, 1, 600), (2, 1, 2500), (3, 1, 20)])
        self.assertEqual(updated["symbols"]["US500"], stored["symbols"]["US500"])
        self.assertEqual(updated["symbols"]["DAX"], {
            "broker_symbol": "GER40.cash", "timeframes": ["M1", "M15", "D1"],
        })
        self.assertEqual(stored["symbols"].keys(), {"US500"})
        with self.assertRaises(client.SafeClientError):
            client.exact_dax_mapping(mt5, stored, "GER40")
        with self.assertRaises(client.SafeClientError):
            client.exact_dax_mapping(mt5, stored, "US500.cash")

    def test_verified_dax_setup_fails_without_complete_native_history(self):
        stored = {"account_id": "12345", "symbols": {"US500": {"broker_symbol": "US500.cash"}}}
        mt5 = Obj(
            ACCOUNT_TRADE_MODE_DEMO=0, TIMEFRAME_M1=1, TIMEFRAME_M15=2, TIMEFRAME_D1=3,
            account_info=lambda: Obj(login=12345, trade_mode=0, server="Axi-Demo", company="Axi"),
            terminal_info=lambda: Obj(connected=True),
            symbols_get=lambda: [Obj(name="GER40.cash")],
            symbol_select=lambda _symbol, enabled: enabled,
            symbol_info=lambda _symbol: Obj(trade_tick_size=0.5, volume_min=0.1, volume_max=10,
                                             volume_step=0.1, digits=1),
            copy_rates_from_pos=lambda _symbol, timeframe, _start, count: [object()] * (
                count if timeframe != 3 else count - 2),
        )
        with self.assertRaisesRegex(client.SafeClientError, "D1"):
            client.exact_dax_mapping(mt5, stored, "GER40.cash")

    def test_read_command_calls_bridge_directly_and_returns_native_json(self):
        transport = FakeTransport([
            (200, json.dumps({"commands": [valid_command(
                "native", "/api/rates?accountId=demo&normalizedSymbol=US500&symbol=US500&timeframe=M1&count=2"
            )]}).encode()),
            (200, b'{"accepted":true}'),
        ])
        service = RecordingService({"candles": [{"open": 1.0}]})
        self.make_client(transport, service).poll_once()
        self.assertEqual(len(service.calls), 1)
        self.assertEqual(service.calls[0][0], "rates")
        result = transport.requests[1][2]
        self.assertEqual(result["body"], {"candles": [{"open": 1.0}]})
        self.assertEqual(result["statusCode"], 200)

    def test_bridge_demo_account_rejection_is_delegated(self):
        class FakeMT5:
            ACCOUNT_TRADE_MODE_DEMO = 0

            def initialize(self, path):
                return True

            def terminal_info(self):
                return {"connected": True}

            def account_info(self):
                return {"login": 123, "trade_mode": 1}

            def shutdown(self):
                pass

        service = BridgeService({
            "api_key": "unused", "terminal_path": r"C:\MT5\terminal64.exe",
            "account_id": "123",
            "symbols": {"US500": {"broker_symbol": "US500", "timeframes": ["M1"]}},
        }, FakeMT5())

        transport = FakeTransport([
            (200, json.dumps({"commands": [valid_command("account", "/api/account")]}).encode()),
            (200, b'{"accepted":true}'),
        ])
        self.make_client(transport, service).poll_once()
        result = transport.requests[1][2]
        self.assertEqual(result["statusCode"], 403)
        self.assertIn("DEMO", result["body"]["error"])

    def test_lost_ack_retries_only_the_identical_result_never_the_handler(self):
        transport = FakeTransport([
            (200, json.dumps({"commands": [valid_command("once")]}).encode()),
            client.SafeClientError("network down"),
            (200, b'{"accepted":true,"duplicate":true,"late":false}'),
        ])
        service = RecordingService()
        with mock.patch.object(client.time, "sleep"):
            self.make_client(transport, service).poll_once()
        self.assertEqual(len(transport.requests), 3)
        self.assertEqual(transport.requests[1][2], transport.requests[2][2])
        self.assertEqual(len(service.calls), 1)

    def test_lost_ack_and_reconnect_do_not_reenroll_or_repeat_native_execution(self):
        service = RecordingService({"orderId": "one-native-effect"})
        transport = FakeTransport([
            (200, json.dumps({"commands": [valid_command("once", "berto/state")]}).encode()),
            client.SafeClientError("disconnected"),
            (503, b""),
            (200, b'{"accepted":true,"duplicate":true,"late":true}'),
            (200, b'{"commands":[]}'),
        ])
        worker = self.make_client(transport, service)
        with mock.patch.object(client.time, "sleep"):
            self.assertEqual(worker.poll_once(), 1)
            self.assertEqual(worker.poll_once(), 0)
        results = [entry[2] for entry in transport.requests if entry[1].endswith("/result")]
        self.assertEqual(len(results), 3)
        self.assertTrue(all(item == results[0] for item in results))
        self.assertEqual(len(service.calls), 1)
        self.assertTrue(all(entry[2]["deviceId"] == "device-test-id" for entry in transport.requests))

    def test_server_relative_deadline_does_not_trust_the_pc_wall_clock(self):
        command = valid_command("skewed")
        command["expiresAt"] = "2000-01-01T00:00:00Z"
        command["executionRemainingMs"] = 1000
        service = RecordingService()
        transport = FakeTransport([
            (200, json.dumps({"commands": [command]}).encode()),
            (200, b'{"accepted":true}'),
        ])
        self.make_client(transport, service).poll_once()
        self.assertEqual(len(service.calls), 1)

    def test_no_native_access_after_waiting_for_terminal_past_operation_deadline(self):
        import time
        mt5 = mock.Mock()
        service = BridgeService({
            "api_key": "fixture", "terminal_path": "fixture", "account_id": "fixture", "symbols": {},
        }, mt5)
        service._terminal_busy = True
        from bridge import BridgeError
        with self.assertRaises(BridgeError) as raised:
            service.handle("health", {}, operation_deadline_monotonic=time.monotonic() + 0.01)
        self.assertEqual(raised.exception.status, 410)
        mt5.initialize.assert_not_called()

    def test_result_redirect_is_refused_without_retrying_or_reexecuting(self):
        service = RecordingService()
        transport = FakeTransport([
            (200, json.dumps({"commands": [valid_command("redirect")]}).encode()),
            client.RedirectRefused("redirect refused"),
        ])
        with self.assertRaises(client.RedirectRefused):
            self.make_client(transport, service).poll_once()
        self.assertEqual(len(transport.requests), 2)
        self.assertEqual(len(service.calls), 1)

    def test_result_body_obeys_backend_2mib_contract_cap(self):
        transport = FakeTransport([
            (200, json.dumps({"commands": [valid_command("large")]}).encode()),
            (200, b'{"accepted":true}'),
        ])
        service = RecordingService({"data": "x" * client.MAX_RESULT_BODY_BYTES})
        self.make_client(transport, service).poll_once()
        result = transport.requests[1][2]
        self.assertEqual(result["statusCode"], 413)
        self.assertLessEqual(
            len(json.dumps(result["body"], separators=(",", ":")).encode()),
            client.MAX_RESULT_BODY_BYTES,
        )

    def test_https_transport_refuses_redirect(self):
        class Handler(http.server.BaseHTTPRequestHandler):
            def do_POST(self):
                self.send_response(302)
                self.send_header("Location", "http://127.0.0.1/attacker")
                self.end_headers()

            def log_message(self, fmt, *args):
                return

        server = http.server.HTTPServer(("127.0.0.1", 0), Handler)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            with self.assertRaises(client.RedirectRefused):
                client.HttpsTransport().request(
                    "POST", f"http://127.0.0.1:{server.server_port}/safe", {},
                )
        finally:
            server.shutdown()
            server.server_close()
            thread.join(timeout=2)


if __name__ == "__main__":
    unittest.main()