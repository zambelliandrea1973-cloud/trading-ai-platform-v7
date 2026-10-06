import expected from "./bridge-release.json";

export type BridgeInstallation = {
  status: "CURRENT" | "COMPATIBLE" | "UPDATE_REQUIRED" | "UNKNOWN";
  expectedRelease: string;
  expectedBuildId: string;
  installedRelease?: string;
  installedBuildId?: string;
  protocol?: number;
  capabilities: string[];
  missingCapabilities: string[];
  checkedAt?: string;
};

/** Deliberately project safe public fields, never return the raw health body. */
export function assessBridgeInstallation(value: unknown, now = Date.now()): BridgeInstallation {
  const body = value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown> : {};
  const release = body.bridgeRelease ?? body.bridgeVersion ?? body.version;
  const installedRelease = typeof release === "string" && /^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(release)
    ? release : undefined;
  const installedBuildId = typeof body.bridgeBuildId === "string" && /^sha256:[a-f0-9]{64}$/.test(body.bridgeBuildId)
    ? body.bridgeBuildId : undefined;
  const protocol = typeof body.bridgeProtocol === "number" && Number.isSafeInteger(body.bridgeProtocol)
    && body.bridgeProtocol > 0 && body.bridgeProtocol < 1000 ? body.bridgeProtocol : undefined;
  const declared = Array.isArray(body.bridgeCapabilities) && body.bridgeCapabilities.length <= 32
    && body.bridgeCapabilities.every(item => typeof item === "string" && /^[a-z0-9-]{1,64}$/.test(item));
  const capabilities = declared
    ? expected.capabilities.filter(item => (body.bridgeCapabilities as string[]).includes(item)) : [];
  const identifiable = !!installedRelease && !!installedBuildId && protocol !== undefined && declared;
  const missingCapabilities = identifiable ? expected.capabilities.filter(item => !capabilities.includes(item)) : [];
  const checkedAt = typeof body.heartbeatAt === "string" && body.heartbeatAt.length <= 40
    && /^\d{4}-\d\d-\d\dT/.test(body.heartbeatAt) && Number.isFinite(Date.parse(body.heartbeatAt))
    ? new Date(body.heartbeatAt).toISOString() : undefined;
  return {
    status: !identifiable || !checkedAt || Date.parse(checkedAt) > now + 60_000
      || now - Date.parse(checkedAt) > 90_000 ? "UNKNOWN"
      : protocol !== expected.protocol || missingCapabilities.length ? "UPDATE_REQUIRED"
      : installedBuildId === expected.buildId && installedRelease === expected.release ? "CURRENT" : "COMPATIBLE",
    expectedRelease: expected.release, expectedBuildId: expected.buildId,
    ...(installedRelease ? { installedRelease } : {}),
    ...(installedBuildId ? { installedBuildId } : {}),
    ...(protocol !== undefined ? { protocol } : {}),
    ...(checkedAt ? { checkedAt } : {}),
    capabilities, missingCapabilities,
  };
}
