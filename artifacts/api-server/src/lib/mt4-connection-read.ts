import type { BertoMt4Execution } from "@workspace/api-zod";
import type { Mt4BridgeAdapter } from "./broker/mt4-bridge-adapter";
import { readBertoMt4Report, unavailableMt4Report, type Mt4NativeStrategy } from "./berto-mt4-report";
import { verifyMt4ReadSource, type Mt4Mapping } from "./mt4-read-diagnostics";

type Reader = Pick<Mt4BridgeAdapter, "getStatus" | "getAccountSnapshot" | "getPositions" |
  "getHistoryWithCoverage" | "getNativeCandles" | "getVerifiedQuote">;

/**
 * Read the ledger before qualifying the current feed, so history latency cannot
 * consume the quote's ten-second validity before the HTTP response is sent.
 * Mapping, account ownership and transport checks still precede ledger reads.
 */
export async function readMt4Connection(
  loadMappings: () => Promise<Mt4Mapping[]>, reader: Reader, now = Date.now,
  strategy: Mt4NativeStrategy = "BERTO_VARIANT_10_MT4",
): Promise<BertoMt4Execution> {
  let mappings: Mt4Mapping[];
  try {
    mappings = await loadMappings();
  } catch {
    const diagnostics = await verifyMt4ReadSource(async () => {
      throw new Error("Mapping unavailable");
    }, reader, now);
    return { ...unavailableMt4Report("SERVICE_UNAVAILABLE"), diagnostics };
  }
  let report = unavailableMt4Report("BRIDGE_UNAVAILABLE");
  if (mappings.length === 1 && mappings[0].externalAccountId?.trim()) {
    try {
      const status = await reader.getStatus();
      if (status.connected) {
        report = await readBertoMt4Report(mappings[0].externalAccountId.trim(), reader, now, strategy);
      }
    } catch {
      // A later source check can still describe transport health independently.
    }
  }
  // Nothing that talks to the terminal is allowed after this final source check.
  const diagnostics = await verifyMt4ReadSource(async () => mappings, reader, now);
  if (diagnostics.mapping !== "LINKED") {
    return { ...unavailableMt4Report("ACCOUNT_NOT_LINKED"), diagnostics };
  }
  if (diagnostics.bridge !== "CONNECTED") {
    return { ...unavailableMt4Report("BRIDGE_UNAVAILABLE"), diagnostics };
  }
  const reportAge = now() - Date.parse(report.observedAt ?? "");
  if (report.status === "READY" && (diagnostics.account !== "VERIFIED" ||
    !Number.isFinite(reportAge) || reportAge < -1_000 || reportAge > 30_000)) {
    return { ...unavailableMt4Report("IDENTITY_UNVERIFIED"), diagnostics };
  }
  return { ...report, diagnostics };
}
