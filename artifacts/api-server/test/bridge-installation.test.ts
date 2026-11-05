import assert from "node:assert/strict";
import test from "node:test";
import expected from "../src/lib/broker/bridge-release.json";
import { assessBridgeInstallation } from "../src/lib/broker/bridge-installation";
import { GetMt5OutboundDeviceStatusResponse } from "@workspace/api-zod";

const at = Date.now();
const body = () => ({ bridgeRelease: expected.release, bridgeBuildId: expected.buildId,
  bridgeProtocol: expected.protocol, bridgeCapabilities: expected.capabilities, heartbeatAt: new Date(at).toISOString() });

test("identity distinguishes exact code, compatible custom copy and missing required capabilities", () => {
  assert.equal(assessBridgeInstallation(body(), at).status, "CURRENT");
  assert.equal(assessBridgeInstallation({ ...body(), bridgeBuildId: `sha256:${"f".repeat(64)}` }, at).status, "COMPATIBLE");
  const missing = assessBridgeInstallation({ ...body(), bridgeCapabilities: ["readonly-v1"] }, at);
  assert.equal(missing.status, "UPDATE_REQUIRED");
  assert.ok(missing.missingCapabilities.includes("axi-server-epoch-v1"));
  assert.equal(assessBridgeInstallation({ ...body(), bridgeProtocol: expected.protocol + 1 }, at).status, "UPDATE_REQUIRED");
});
test("legacy, stale, future and malformed health do not mandate an update", () => {
  for (const value of [
    undefined, { bridgeVersion: "1.0.0" }, { ...body(), bridgeBuildId: "secret" },
    { ...body(), heartbeatAt: new Date(at - 90_001).toISOString() },
    { ...body(), heartbeatAt: new Date(at + 60_001).toISOString() },
  ]) assert.equal(assessBridgeInstallation(value, at).status, "UNKNOWN");
});
test("owner response retains installation proof but strips unknown credential fields", () => {
  const installation = assessBridgeInstallation({ ...body(), token: "never-return", config: "never-return" }, at);
  const response = GetMt5OutboundDeviceStatusResponse.parse({ devices: [{
    deviceId: "device", status: "paired", pairedAt: new Date(at).toISOString(),
    lastSeenAt: null, lastAccountId: null, installation, token: "never-return",
  }] });
  assert.equal(response.devices[0]?.installation?.status, "CURRENT");
  assert.ok(!JSON.stringify(response).includes("never-return"));
});
