import contextlib
import base64
import datetime as dt
import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest import mock

import outbound_client as client
from outbound_diagnostics import OutboundDiagnostics
from test_outbound_client import FakeTransport, RecordingService, valid_command


COMMAND_ID = "de4a3475-2a31-44c1-ad65-047042c0f832"


class Clock:
    def __init__(self):
        self.now = 0

    def __call__(self):
        return self.now

    def advance(self, seconds):
        self.now += seconds


def make_worker(replies, service=None, diagnostics=None):
    transport = FakeTransport(replies)
    return client.OutboundClient(client.APPROVED_APP_URL, "private-device", "private-token",
                                 service or RecordingService(), transport, diagnostics), transport


def poll(command=None):
    return 200, json.dumps({"commands": [command or valid_command(COMMAND_ID, "health")]}).encode()


class OutboundTimingTests(unittest.TestCase):
    def test_four_points_http_and_next_poll_are_measured_without_protocol_changes(self):
        clock, records = Clock(), []
        diagnostics = OutboundDiagnostics(records.append, clock)

        class Service(RecordingService):
            def handle(self, endpoint, query, operation_deadline_monotonic=None):
                clock.advance(.2)
                return super().handle(endpoint, query)

        class Transport(FakeTransport):
            def request(self, method, url, payload, headers=None):
                clock.advance(.1 if url.endswith("/poll") else .3)
                return super().request(method, url, payload, headers)

        replies = [poll(), (200, b'{"accepted":true}'), (200, b'{"commands":[]}')]
        service = Service()
        transport = Transport(replies)
        worker = client.OutboundClient(client.APPROVED_APP_URL, "private-device", "private-token",
                                       service, transport, diagnostics)
        self.assertEqual(worker.poll_once(), 1)
        clock.advance(.75)
        self.assertEqual(worker.poll_once(), 0)
        by_stage = {r["stage"]: r for r in records if r["cycle"] == 1}
        self.assertEqual(by_stage["handle_started"]["poll_received_to_handle_ms"], 0)
        self.assertEqual(by_stage["handle_finished"]["handle_ms"], 200)
        self.assertEqual(by_stage["result_response_received"]["result_http_ms"], 300)
        self.assertEqual(by_stage["result_confirmed"]["handle_end_to_confirmation_ms"], 300)
        next_poll = next(r for r in records if r["cycle"] == 2 and r["stage"] == "poll_started")
        self.assertEqual(next_poll["previous_finish_to_next_poll_ms"], 750)
        self.assertEqual(next_poll["previous_poll_to_next_poll_ms"], 1350)
        for record in records:
            self.assertEqual(dt.datetime.fromisoformat(record["at_utc"]).utcoffset(), dt.timedelta(0))
        baseline, baseline_transport = make_worker(replies)
        baseline.poll_once()
        baseline.poll_once()
        self.assertEqual(transport.requests, baseline_transport.requests)
        self.assertEqual(service.calls, [("health", {})])
        self.assertEqual(by_stage["result_confirmed"]["command_ref"], COMMAND_ID)

    def test_only_explicit_acceptance_confirms_delivery_not_a_successful_trade(self):
        for status, body, outcome in [
            (200, b"{}", "unconfirmed"), (200, b"invalid", "unconfirmed"),
            (200, b'{"accepted":1}', "unconfirmed"), (200, b"true", "unconfirmed"),
            (201, b'{"accepted":true}', "unconfirmed"), (500, b"", "unconfirmed"),
            (409, b"", "rejected"), (410, b"", "rejected"),
        ]:
            with self.subTest(status=status, body=body):
                records = []
                retries = 3 if status == 200 or status >= 500 else 1
                worker, transport = make_worker([poll()] + [(status, body)] * retries,
                    diagnostics=OutboundDiagnostics(records.append))
                with contextlib.redirect_stdout(io.StringIO()), mock.patch.object(client.time, "sleep"):
                    self.assertEqual(worker.poll_once(), 1)
                self.assertNotIn("result_confirmed", [r["stage"] for r in records])
                self.assertEqual(next(r for r in records if r["stage"] == "result_unconfirmed")["outcome"], outcome)
                self.assertEqual(len(transport.requests), 1 + retries)
        records = []

        class FailingService:
            def handle(self, endpoint, query, operation_deadline_monotonic=None):
                raise RuntimeError("private exception contents")

        worker, transport = make_worker([poll(), (200, b'{"accepted":true}')],
                                         FailingService(), OutboundDiagnostics(records.append))
        worker.poll_once()
        self.assertEqual(transport.requests[1][2]["statusCode"], 503)
        self.assertIn("result_confirmed", [r["stage"] for r in records])
        self.assertEqual(next(r for r in records if r["stage"] == "handle_finished")["result_status"], 503)
        self.assertNotIn("private exception", json.dumps(records))

    def test_network_failures_retry_only_receipts_and_auth_failure_stops(self):
        for reply, raises, network_failed in [
            (client.SafeClientError("private transport message"), False, True),
            (RuntimeError("private network error"), False, True),
            ((401, b""), True, False),
        ]:
            with self.subTest(reply=type(reply)):
                records = []
                service = RecordingService()
                worker, transport = make_worker([poll(), reply], service, OutboundDiagnostics(records.append))
                with contextlib.redirect_stdout(io.StringIO()), mock.patch.object(client.time, "sleep"):
                    if raises:
                        with self.assertRaises(client.SafeClientError):
                            worker.poll_once()
                    else:
                        self.assertEqual(worker.poll_once(), 1)
                self.assertEqual(len(transport.requests), 3 if network_failed else 2)
                self.assertEqual(len(service.calls), 1)
                self.assertEqual("result_transport_failed" in [r["stage"] for r in records], network_failed)
                self.assertEqual(records[-1]["stage"], "poll_finished")
                self.assertNotIn("private", json.dumps(records))

    def test_order_intent_is_forwarded_once_and_never_retried_on_uncertain_delivery(self):
        records = []
        intent = base64.urlsafe_b64encode(json.dumps({
            "action": "place", "requestId": COMMAND_ID, "accountId": "private-account",
        }).encode()).decode().rstrip("=")
        command = valid_command(COMMAND_ID, "berto/execute?intent=" + intent)
        service = RecordingService({"requestId": COMMAND_ID, "orderId": "private-order"})
        worker, transport = make_worker([poll(command), client.SafeClientError("private-network")],
                                         service, OutboundDiagnostics(records.append))
        with contextlib.redirect_stdout(io.StringIO()), mock.patch.object(client.time, "sleep"):
            worker.poll_once()
        self.assertEqual(service.calls, [("berto/execute", {"intent": [intent]})])
        self.assertEqual(len(transport.requests), 3)
        self.assertEqual(transport.requests[1][2], transport.requests[2][2])
        self.assertEqual(transport.requests[1][2]["body"]["orderId"], "private-order")
        self.assertIn("result_confirmed", [r["stage"] for r in records])
        self.assertNotIn("private", json.dumps(records))
        self.assertNotIn(intent, json.dumps(records))

    def test_expired_and_disallowed_commands_remain_unexecuted_and_have_no_false_handle_times(self):
        expiry = (dt.datetime.now(dt.timezone.utc) - dt.timedelta(seconds=30)).isoformat()
        for command, reason, code in [
            (valid_command(COMMAND_ID, "health", expiry), "expired_before_handle", 410),
            (valid_command("private-command-id", "/api/orders?token=private-secret"), "path_rejected", 403),
        ]:
            records, service = [], RecordingService()
            worker, transport = make_worker([poll(command), (200, b'{"accepted":true}')],
                                             service, OutboundDiagnostics(records.append))
            worker.poll_once()
            self.assertEqual(service.calls, [])
            self.assertEqual(transport.requests[1][2]["statusCode"], code)
            self.assertEqual(next(r for r in records if r["stage"] == "handle_skipped")["outcome"], reason)
            self.assertNotIn("handle_started", [r["stage"] for r in records])
            self.assertNotIn("private", json.dumps(records))

    def test_payloads_queries_tokens_and_exception_text_never_enter_log(self):
        records = []
        command = valid_command(COMMAND_ID, "rates?accountId=private-account&symbol=private-symbol&count=1&timeframe=M1")
        service = RecordingService({"accountId": "private-account", "prices": [12345], "token": "private-token"})
        worker, _ = make_worker([poll(command), (200, b'{"accepted":true,"extra":"private-server"}')],
                                service, OutboundDiagnostics(records.append))
        worker.poll_once()
        document = json.dumps(records)
        for secret in ("private", "12345", "accountId", "prices", "symbol=", "deviceId"):
            self.assertNotIn(secret, document)
        self.assertEqual(next(r for r in records if r["stage"] == "command_received")["endpoint"], "rates")
        non_uuid = "f" * 32
        diagnostics = OutboundDiagnostics(records.append)
        diagnostics.event("command_received", 1, non_uuid)
        self.assertTrue(records[-1]["command_ref"].startswith("sha256:"))
        self.assertNotIn(non_uuid, json.dumps(records[-1]))

    def test_disabled_or_broken_diagnostics_do_not_change_command_calls_or_result(self):
        for diagnostics in (OutboundDiagnostics(), OutboundDiagnostics(lambda _: (_ for _ in ()).throw(OSError("disk")))):
            worker, transport = make_worker([poll(), (200, b'{"accepted":true}')], diagnostics=diagnostics)
            self.assertEqual(worker.poll_once(), 1)
            self.assertEqual(len(transport.requests), 2)
            self.assertFalse(diagnostics.enabled)

    def test_empty_and_failed_polls_are_logged_without_fabricated_commands(self):
        for reply in ((200, b'{"commands":[]}'), (200, b"invalid"), client.SafeClientError("private")):
            records = []
            worker, _ = make_worker([reply], diagnostics=OutboundDiagnostics(records.append))
            if reply == (200, b'{"commands":[]}'):
                self.assertEqual(worker.poll_once(), 0)
            else:
                with self.assertRaises(client.SafeClientError):
                    worker.poll_once()
            self.assertEqual(records[-1]["stage"], "poll_finished")
            self.assertNotIn("command_received", [r["stage"] for r in records])
            self.assertNotIn("private", json.dumps(records))

    def test_rotating_files_are_local_bounded_and_failure_is_nonfatal(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory)
            diagnostics = OutboundDiagnostics.local_file(path)
            self.assertTrue(diagnostics.enabled)
            diagnostics.handler.maxBytes = 1024
            for _ in range(60):
                cycle = diagnostics.start_poll()
                diagnostics.event("poll_finished", cycle)
            diagnostics.close()
            files = list(path.glob("outbound-timing.jsonl*"))
            self.assertGreater(len(files), 1)
            self.assertLessEqual(len(files), 3)
            self.assertTrue(all(p.stat().st_size < 1024 for p in files))
            for file in files:
                for line in file.read_text().splitlines():
                    self.assertEqual(json.loads(line)["schema"], 1)
            blocked = path / "blocked"
            blocked.write_text("not a directory")
            with contextlib.redirect_stdout(io.StringIO()):
                self.assertFalse(OutboundDiagnostics.local_file(blocked).enabled)


if __name__ == "__main__":
    unittest.main()
