import copy
import json
import threading
import time
import unittest
from unittest.mock import patch

from bridge import BridgeService
from market_broadcast import MarketBroadcaster


class NativeSource:
    def __init__(self):
        self.time = 1
        self.reads = []
        self.fail = None
        self.history = 1

    def handle(self, endpoint, query):
        self.reads.append((endpoint, query))
        if self.fail is not None and self.fail == query.get("brokerSymbol", [None])[0]:
            raise RuntimeError("unavailable")
        if endpoint == "simulation/inventory":
            return {"accountId": "test", "environment": "DEMO", "symbols": []}
        return {"accountId": "test", "environment": "DEMO", "readOnly": True,
                "observedAt": self.time, "quoteTime": self.time, "bid": 100, "ask": 101,
                "bars": {"m1": [{"time": self.history, "open": 100, "high": 102, "low": 99, "close": 101}]}}


class Receiver:
    def __init__(self, streams):
        self.streams = streams
        self.posts = []
        self.fail = False

    def request(self, method, url, payload, headers):
        self.posts.append(copy.deepcopy((url, payload, headers)))
        if self.fail:
            self.fail = False
            raise OSError("network unavailable")
        for sample in payload["samples"]:
            for stream in self.streams:
                if sample["streamId"] == stream["streamId"] and "historyVersion" in sample:
                    stream["historyVersion"] = sample["historyVersion"]
        return 200, json.dumps({"streams": self.streams}).encode()


def channels():
    symbols = ["US500", "DAX", "GBPUSD", "NASDAQ", "USDJPY", "US500", "NASDAQ"]
    return [{"streamId": f"{index + 1:064x}",
             "path": f"simulation/{'market-data' if index < 5 else 'statistical-data'}?symbol={symbol}&brokerSymbol={symbol}"}
            for index, symbol in enumerate(symbols)]


class MarketPublicationTests(unittest.TestCase):
    def make(self, streams=None):
        source = NativeSource()
        receiver = Receiver(channels() if streams is None else streams)
        publisher = MarketBroadcaster(source, receiver, "https://example.test", "test-device", "test-token")
        return source, receiver, publisher

    def test_all_seven_paths_are_published_together_and_history_is_acknowledged_once(self):
        source, receiver, publisher = self.make()
        publisher.step()
        first = receiver.posts[-1][1]["samples"]
        self.assertEqual(len(first), 7)
        self.assertTrue(all("historyVersion" in item and "bars" in item["payload"] for item in first))
        for tick in range(2, 32):
            source.time = tick
            publisher.step()
            samples = receiver.posts[-1][1]["samples"]
            self.assertEqual(len(samples), 7)
            self.assertTrue(all("baseHistoryVersion" in item and "bars" not in item["payload"] for item in samples))
            self.assertTrue(all(item["payload"]["quoteTime"] == tick and item["payload"]["observedAt"] == tick for item in samples))
        self.assertEqual(len(source.reads), 7 * 31)
        self.assertTrue(all(url.endswith("/market-feed") for url, _, _ in receiver.posts))
        source.history = 2
        publisher.step()
        self.assertTrue(all("historyVersion" in item for item in receiver.posts[-1][1]["samples"]))

    def test_one_unavailable_contract_does_not_stop_the_other_six(self):
        source, receiver, publisher = self.make()
        source.fail = "GBPUSD"
        publisher.step()
        samples = receiver.posts[-1][1]["samples"]
        self.assertEqual(sum("payload" in item for item in samples), 6)
        self.assertEqual(sum("error" in item for item in samples), 1)
        source.fail, source.time = None, 2
        publisher.step()
        self.assertTrue(all("payload" in item for item in receiver.posts[-1][1]["samples"]))

    def test_network_recovery_rereads_native_quotes_instead_of_replaying_a_payload(self):
        source, receiver, publisher = self.make()
        publisher.step()
        receiver.fail, source.time = True, 2
        with self.assertRaises(OSError):
            publisher.step()
        source.time = 20
        publisher.step()
        self.assertTrue(all(item["payload"]["quoteTime"] == 20 for item in receiver.posts[-1][1]["samples"]))
        self.assertTrue(all(payload["deviceId"] == "test-device" for _, payload, _ in receiver.posts))
        self.assertTrue(all("test-token" not in repr(payload) for _, payload, _ in receiver.posts))

    def test_server_history_reset_forces_a_new_full_native_history(self):
        source, receiver, publisher = self.make()
        publisher.step()
        for stream in receiver.streams:
            stream.pop("historyVersion", None)
        publisher._exchange([])
        source.time = 3
        publisher.step()
        self.assertTrue(all("historyVersion" in item for item in receiver.posts[-1][1]["samples"]))

    def test_full_histories_are_split_below_the_request_size_limit(self):
        _, receiver, publisher = self.make()
        with patch("market_broadcast.MAX_BATCH_BYTES", 700):
            publisher.step()
        delivered = [item for _, body, _ in receiver.posts for item in body["samples"]]
        self.assertEqual(len(delivered), 7)
        self.assertTrue(all("payload" in item for item in delivered))
        self.assertTrue(all(len(json.dumps(body, separators=(",", ":")).encode()) < 700 for _, body, _ in receiver.posts))
        self.assertGreater(len(receiver.posts), 2)

    def test_server_cannot_turn_the_publisher_into_an_execution_worker(self):
        source, _, publisher = self.make([{"streamId": "a" * 64, "path": "berto/execute?intent=unsafe"}])
        with self.assertRaises(RuntimeError):
            publisher.step()
        self.assertEqual(source.reads, [])

    def test_inventory_is_read_infrequently_while_fresh_quote_publication_continues(self):
        inventory = {"streamId": "f" * 64, "path": "simulation/inventory"}
        source, receiver, publisher = self.make([inventory, channels()[0]])
        clock = [0]
        publisher.clock = lambda: clock[0]
        publisher.step()
        self.assertEqual(sum(endpoint == "simulation/inventory" for endpoint, _ in source.reads), 1)
        clock[0], source.time = 2, 2
        publisher.step()
        self.assertEqual(sum(endpoint == "simulation/inventory" for endpoint, _ in source.reads), 1)
        self.assertEqual(receiver.posts[-1][1]["samples"][0]["payload"]["quoteTime"], 2)
        clock[0] = 31
        publisher.step()
        self.assertEqual(sum(endpoint == "simulation/inventory" for endpoint, _ in source.reads), 2)

    def test_native_worker_and_broadcast_never_initialize_the_terminal_concurrently(self):
        service = BridgeService({}, None)
        service._with_terminal_checked = lambda operation: operation(None)
        first_entered, release = threading.Event(), threading.Event()
        order = []

        def first(_):
            order.append("first")
            first_entered.set()
            self.assertTrue(release.wait(2))

        background = threading.Thread(target=lambda: service._with_terminal(first), name="axi-market-broadcast")
        native = threading.Thread(target=lambda: service._with_terminal(lambda _: order.append("native")))
        second = threading.Thread(target=lambda: service._with_terminal(lambda _: order.append("background")), name="axi-market-broadcast")
        background.start()
        self.assertTrue(first_entered.wait(2))
        native.start()
        deadline = time.monotonic() + 2
        while service._terminal_native_waiters == 0 and time.monotonic() < deadline:
            time.sleep(0.005)
        self.assertEqual(service._terminal_native_waiters, 1)
        second.start()
        self.assertEqual(order, ["first"])
        release.set()
        for worker in (background, native, second):
            worker.join(timeout=2)
            self.assertFalse(worker.is_alive())
        self.assertEqual(order, ["first", "native", "background"])


if __name__ == "__main__":
    unittest.main()
