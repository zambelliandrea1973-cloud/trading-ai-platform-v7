import { useI18n } from "@/lib/i18n";

export const marketDisplayName = (symbol: string) =>
  ["NASDAQ", "NAS100", "US100"].includes(symbol.toUpperCase()) ? "USTECH" : symbol;

/** Exposure identity, not a quote-freshness or profitability claim. */
export function OpenPositionMarket({ positions, testId, lastKnown = false }: {
  positions: { symbol?: string | null; side?: string | null }[] | null;
  testId: string;
  lastKnown?: boolean;
}) {
  const { t } = useI18n();
  return <p className="my-1 text-[11px] font-semibold text-foreground" data-testid={testId}>
    {positions === null ? t("cmp.positionUnknown") : positions.length === 0 ? t("cmp.noOpenPosition")
      : <>{t("cmp.positionMarket")}: {positions.map(position =>
        `${position.symbol ? marketDisplayName(position.symbol) : "—"} · ${position.side?.toUpperCase() ?? "—"}`).join(" / ")}</>}
    {lastKnown && <span className="ml-1 text-amber">· {t("cmp.positionLastKnown")}</span>}
  </p>;
}
