import type { BertoCardStatusInput } from "./berto-card-status";
import { bertoDataStatus } from "./berto-card-status";
import type { Fmt, Tx } from "./berto-simulation-detail";
import { InfoButton } from "./info-button";

export function botHealthFields(input: BertoCardStatusInput, tx: Tx, f: Fmt) {
  const health = bertoDataStatus(input);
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

export function BotDataHealth({ input, tx, f }: { input: BertoCardStatusInput; tx: Tx; f: Fmt }) {
  const health = bertoDataStatus(input);
  return <div className={`bot-data-health flex min-h-[44px] items-start justify-between gap-1 text-[10px] ${health.blocked ? "text-orange-300" : "text-muted-foreground"}`}>
    <span title={`${tx("botHealth.title")}: ${tx(health.key)}`}>{tx("botHealth.title")}: {tx(health.key)}</span>
    <InfoButton title={tx("botHealth.title")}>
      <dl className="space-y-1">{botHealthFields(input, tx, f).map(field =>
        <div key={field.label}><dt className="font-semibold">{field.label}</dt><dd className="break-words">{field.value}</dd></div>)}</dl>
      <p className="mt-2">{tx("botHealth.clockInfo")}</p>
    </InfoButton>
  </div>;
}
