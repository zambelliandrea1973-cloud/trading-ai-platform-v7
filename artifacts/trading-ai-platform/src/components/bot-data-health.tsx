import { useRef } from "react";
import type { BertoCardStatusInput } from "./berto-card-status";
import { bertoDataStatus } from "./berto-card-status";
import type { Fmt, Tx } from "./berto-simulation-detail";
import { InfoButton } from "./info-button";
import { applyDisplayFreshness, type DisplayFreshnessState } from "@/lib/display-freshness";
import { useObservationClock } from "@/hooks/use-observation-clock";

/** Presentation-only: never pass this result to trading, risk or authorization. */
export function botHealthDisplay(previous: DisplayFreshnessState | null | undefined,
  input: BertoCardStatusInput, scope: string | null, receivedAt?: number) {
  const raw = bertoDataStatus(input);
  if (!scope) return { state: null, health: raw };
  const at = input.dataHealth?.lastVerifiedAt;
  const display = applyDisplayFreshness(previous, scope, {
    proof: at && Number.isFinite(Date.parse(at))
      ? { value: 1, at, stale: raw.blocked || raw.key !== "botHealth.verified" } : undefined,
  }, input.now ?? Date.now(), {}, receivedAt);
  const held = raw.blocked && !input.error && display.view.proof?.stale === false;
  const health = held || raw.key === "botHealth.verified"
    ? { ...raw, key: "botHealth.displayVerified", blocked: false } : raw;
  return { state: display.state, health };
}

export function botHealthFields(input: BertoCardStatusInput, tx: Tx, f: Fmt,
  health = bertoDataStatus(input)) {
  const since = input.dataHealth?.issueSince;
  const elapsed = since ? (input.now ?? Date.now()) - Date.parse(since) : NaN;
  return [
    { label: tx("botHealth.title"), value: tx(health.key), tone: health.blocked ? "warning" : "neutral" },
    { label: tx("botHealth.cause"), value: input.dataHealth?.cause ?? tx("botDetail.notRecorded") },
    { label: tx("botHealth.lastVerified"), value: input.dataHealth?.lastVerifiedAt
      ? f.date(input.dataHealth.lastVerifiedAt) : tx("botDetail.notRecorded") },
    { label: tx("botHealth.since"), value: since ? f.date(since) : tx("botDetail.notRecorded") },
    { label: tx("botHealth.duration"), value: Number.isFinite(elapsed) && elapsed >= 0
      ? `${Math.floor(elapsed / 1000)} s` : tx("botDetail.notRecorded") },
  ];
}

export function BotDataHealth({ input, tx, f, scope, receivedAt }: {
  input: BertoCardStatusInput; tx: Tx; f: Fmt; scope?: string | null; receivedAt?: number;
}) {
  const now = useObservationClock();
  const clock = useRef<DisplayFreshnessState | null>(null);
  const timedInput = { ...input, now: Math.max(now, Date.now()) };
  const display = botHealthDisplay(clock.current, timedInput, scope ?? null, receivedAt);
  clock.current = display.state;
  const health = display.health;
  const raw = bertoDataStatus(timedInput);
  return <div className={`bot-data-health flex min-h-[44px] items-start justify-between gap-1 text-[10px] ${health.blocked ? "text-orange-300" : "text-muted-foreground"}`}>
    <span title={`${tx("botHealth.title")}: ${tx(health.key)}`}>{tx("botHealth.title")}: {tx(health.key)}</span>
    <InfoButton title={tx("botHealth.title")}>
      <dl className="space-y-1">{botHealthFields(timedInput, tx, f, health).map(field =>
        <div key={field.label}><dt className="font-semibold">{field.label}</dt><dd className="break-words">{field.value}</dd></div>)}</dl>
      <p className="mt-2">{tx("botHealth.operationalStatus")}: {tx(raw.key)}</p>
      <p className="mt-2">{tx("botHealth.displayInfo")}</p>
      <p className="mt-2">{tx("botHealth.clockInfo")}</p>
    </InfoButton>
  </div>;
}
