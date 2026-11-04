import assert from "node:assert/strict";
import test from "node:test";
import { selectedBrokerContact } from "./broker-device-contact.ts";

test("selected PC contact is separate from health and cannot be borrowed from another device", () => {
  const now = Date.parse("2026-11-04T09:40:00Z");
  const fresh = { deviceId: "online", status: "paired", lastSeenAt: new Date(now - 2000).toISOString() };
  const stale = { deviceId: "selected", status: "paired", lastSeenAt: new Date(now - 31000).toISOString() };
  assert.equal(selectedBrokerContact({ selectedDeviceId: "selected", devices: [fresh, stale] }, now).fresh, false);
  assert.equal(selectedBrokerContact({ selectedDeviceId: "online", devices: [fresh, stale] }, now).fresh, true);
  assert.equal(selectedBrokerContact({ devices: [fresh, stale] }, now).device, undefined);
  assert.equal(selectedBrokerContact({ devices: [fresh] }, now).fresh, true);
  for (const lastSeenAt of [null, "bad-date", new Date(now + 1000).toISOString()]) {
    assert.equal(selectedBrokerContact({ devices: [{ ...fresh, lastSeenAt }] }, now).fresh, false);
  }
});
