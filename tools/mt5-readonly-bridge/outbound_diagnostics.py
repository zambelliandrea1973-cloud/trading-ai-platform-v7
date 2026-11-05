"""Opt-in, bounded local timing logs. Never record payloads or credentials."""
import datetime as dt
import hashlib
import json
import logging
import math
from logging.handlers import RotatingFileHandler
from pathlib import Path
import re
import time
import uuid


class OutboundDiagnostics:
    def __init__(self, sink=None, clock=time.monotonic, build_id=None):
        self.sink, self.clock = sink, clock
        self.session = str(uuid.uuid4())
        self.build_id = build_id if isinstance(build_id, str) and re.fullmatch(
            r"sha256:[a-f0-9]{64}", build_id) else None
        self.cycle = 0
        self.times = {}
        self.handler = None
        self.origin = None
        self.previous_poll = None
        self.previous_finish = None

    @classmethod
    def local_file(cls, directory: Path, build_id=None):
        """Logging failure must never stop a bridge or change an order outcome."""
        result = cls(build_id=build_id)
        try:
            directory.mkdir(parents=True, exist_ok=True)
            handler = RotatingFileHandler(directory / "outbound-timing.jsonl",
                                          maxBytes=2 * 1024 * 1024, backupCount=2,
                                          encoding="utf-8")
            handler.setFormatter(logging.Formatter("%(message)s"))
            logger = logging.Logger("outbound-timing", level=logging.INFO)
            logger.propagate = False
            logger.addHandler(handler)
            result.handler = handler
            result.sink = lambda record: logger.info(json.dumps(record, separators=(",", ":")))
        except Exception:
            print("Diagnostica outbound non disponibile; funzionamento del bridge invariato.", flush=True)
        return result

    def start_poll(self):
        self.cycle += 1
        self.event("poll_started", self.cycle)
        return self.cycle

    @property
    def enabled(self):
        return self.sink is not None

    def event(self, stage, cycle, command_id=None, **fields):
        if self.sink is None:
            return
        try:
            now = self.clock()
            if self.origin is None:
                self.origin = now
            record = {"schema": 1, "session": self.session, "cycle": cycle,
                      "stage": stage, "at_utc": dt.datetime.now(dt.timezone.utc).isoformat(),
                      "elapsed_ms": round((now - self.origin) * 1000, 3)}
            if self.build_id:
                record["bridge_build_id"] = self.build_id
            if command_id is not None:
                # Real command UUIDs correlate with server metadata. Arbitrary
                # malformed IDs must not become a path for leaking input text.
                try:
                    if not re.fullmatch(
                        r"[a-fA-F0-9]{8}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{12}",
                        command_id,
                    ):
                        raise ValueError("not a canonical command UUID")
                    reference = str(uuid.UUID(command_id))
                except (ValueError, AttributeError):
                    reference = "sha256:" + hashlib.sha256(command_id.encode("utf-8")).hexdigest()
                record["command_ref"] = reference
            for key in ("http_status", "result_status"):
                if type(fields.get(key)) is int and 100 <= fields[key] <= 599:
                    record[key] = fields[key]
            for key in (
                "queue_ms", "claim_db_ms", "poll_duration_ms", "execution_remaining_ms",
                "result_collection_remaining_ms",
            ):
                value = fields.get(key)
                if type(value) in (int, float) and math.isfinite(value) and value >= 0:
                    record[key] = round(float(value), 3)
            if type(fields.get("result_attempt")) is int and fields["result_attempt"] > 0:
                record["result_attempt"] = fields["result_attempt"]
            endpoint = fields.get("endpoint")
            if endpoint in {
                "health", "account", "positions", "history", "symbols", "rates", "quotes",
                "berto/state", "berto/account-history", "berto/execute", "simulation/inventory",
                "simulation/market-data", "simulation/statistical-data",
            }:
                record["endpoint"] = endpoint
            if fields.get("outcome") in {
                "accepted", "unconfirmed", "rejected", "transport_failed",
                "expired_before_handle", "path_rejected", "duplicate", "late",
                "claim_contract_invalid",
            }:
                record["outcome"] = fields["outcome"]

            def duration(name, start):
                if start is not None:
                    record[name] = round((now - start) * 1000, 3)

            if stage == "poll_started":
                duration("previous_poll_to_next_poll_ms", self.previous_poll)
                duration("previous_finish_to_next_poll_ms", self.previous_finish)
                self.previous_poll = now
                self.times = {}
            if stage == "command_received":
                self.times = {k: v for k, v in self.times.items() if k.startswith("poll_")}
            duration("since_poll_started_ms", self.times.get("poll_started"))
            if stage == "handle_started":
                duration("poll_received_to_handle_ms", self.times.get("poll_received"))
            if stage == "handle_finished":
                duration("handle_ms", self.times.get("handle_started"))
            if stage == "result_send_started":
                duration("result_preparation_ms", self.times.get("result_prepare_started"))
            if stage in ("result_response_received", "result_transport_failed"):
                duration("result_http_ms", self.times.get("result_send_started"))
                duration("handle_end_to_result_response_ms", self.times.get("handle_finished"))
            if stage == "result_confirmed":
                duration("handle_end_to_confirmation_ms", self.times.get("handle_finished"))
            if stage == "poll_finished":
                duration("poll_cycle_ms", self.times.get("poll_started"))
                self.previous_finish = now
            self.times[stage] = now
            self.sink(record)
        except Exception:
            # No retries, exception text or changes to command execution.
            self.sink = None

    def close(self):
        try:
            if self.handler:
                self.handler.close()
        except Exception:
            pass
