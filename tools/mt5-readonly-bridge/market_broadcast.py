"""Continuous, read-only Axi publication, independent of the command queue."""
import hashlib
import json
import re
import threading
import time
from urllib.parse import parse_qs

MAX_BATCH_BYTES = 1_500_000
ALLOWED_ENDPOINTS = {"simulation/inventory", "simulation/market-data", "simulation/statistical-data"}


class MarketBroadcaster:
    def __init__(self, service, transport, app_url, device_id, device_token, clock=time.monotonic):
        self.service, self.transport = service, transport
        self.url = app_url + "/api/broker/mt5/outbound/market-feed"
        self.device_id, self.device_token = device_id, device_token
        self.clock, self.streams, self.next_inventory = clock, [], {}
        self.stopped = threading.Event()
        self.thread = None

    def _exchange(self, samples):
        status, body = self.transport.request(
            "POST", self.url, {"deviceId": self.device_id, "samples": samples},
            {"x-mt5-device-token": self.device_token})
        if status == 401:
            self.stopped.set()
            raise RuntimeError("Market publication authentication rejected.")
        if status != 200:
            raise RuntimeError("Market publication temporarily unavailable.")
        response = json.loads(body.decode("utf-8"))
        streams = response.get("streams")
        if not isinstance(streams, list) or len(streams) > 16:
            raise RuntimeError("Invalid market publication response.")
        checked = []
        for stream in streams:
            if (not isinstance(stream, dict) or
                    not isinstance(stream.get("streamId"), str) or
                    not re.fullmatch(r"[a-f0-9]{64}", stream["streamId"]) or
                    not isinstance(stream.get("path"), str) or len(stream["path"]) > 1536):
                raise RuntimeError("Invalid market channel.")
            endpoint = stream["path"].split("?", 1)[0]
            if endpoint not in ALLOWED_ENDPOINTS:
                raise RuntimeError("Non-market command refused by publisher.")
            checked.append(stream)
        self.streams = checked

    def step(self):
        if not self.streams:
            self._exchange([])
        pending, size, inventory_reads = [], 128, set()
        # Each native operation releases the terminal before network publication;
        # the command worker has priority between these read-only operations.
        for stream in list(self.streams):
            endpoint, _, query = stream["path"].partition("?")
            if endpoint == "simulation/inventory" and self.next_inventory.get(stream["streamId"], 0) > self.clock():
                continue
            try:
                payload = self.service.handle(endpoint, parse_qs(query))
                item = {"streamId": stream["streamId"], "payload": dict(payload)}
                if endpoint != "simulation/inventory":
                    history = json.dumps(payload["bars"], sort_keys=True, separators=(",", ":"))
                    version = hashlib.sha256(history.encode("utf-8")).hexdigest()
                    if stream.get("historyVersion") == version:
                        item["baseHistoryVersion"] = version
                        item["payload"].pop("bars")
                    else:
                        item["historyVersion"] = version
            except Exception:
                # One symbol cannot block the other channels; never invent data.
                item = {"streamId": stream["streamId"], "error": "Native Axi market read unavailable."}
            item_size = len(json.dumps(item, separators=(",", ":")).encode("utf-8"))
            if item_size > MAX_BATCH_BYTES:
                item = {"streamId": stream["streamId"], "error": "Native Axi history exceeds safe publication size."}
                item_size = 256
            if pending and size + item_size > MAX_BATCH_BYTES:
                self._exchange(pending)
                pending, size = [], 128
            pending.append(item)
            size += item_size + 1
            if endpoint == "simulation/inventory" and "error" not in item:
                inventory_reads.add(stream["streamId"])
        self._exchange(pending)
        for stream_id in inventory_reads:
            self.next_inventory[stream_id] = self.clock() + 30

    def _run(self):
        delay = 1
        failed = False
        while not self.stopped.is_set():
            try:
                self.step()
                if failed:
                    print("AXI: pubblicazione dati comuni ripristinata.", flush=True)
                delay, failed = 1, False
            except Exception:
                if not failed:
                    print("AXI: pubblicazione dati comuni in attesa; nessun prezzo sostitutivo.", flush=True)
                # Retry only by obtaining a fresh native sample, never by replaying
                # an old quote or any execution command.
                self.streams = []
                failed = True
                delay = min(5, delay + 1)
            self.stopped.wait(delay)

    def start(self):
        self.thread = threading.Thread(target=self._run, name="axi-market-broadcast", daemon=True)
        self.thread.start()

    def stop(self):
        self.stopped.set()
        if self.thread:
            self.thread.join(timeout=2)
