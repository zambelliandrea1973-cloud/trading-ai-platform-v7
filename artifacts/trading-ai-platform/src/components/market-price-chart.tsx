import { ResponsiveContainer, LineChart, Line, XAxis, YAxis, Tooltip } from "recharts";
import type { MarketCandle } from "@workspace/api-client-react";
import { useI18n } from "@/lib/i18n";

export function MarketPriceChart({ candles }: { candles: MarketCandle[] }) {
  const { locale, t } = useI18n();
  const language = locale === "it" ? "it-IT" : "en-GB";
  const clock = (value: number) => new Date(value).toLocaleTimeString(language,
    { timeZone: "Europe/Rome", hour: "2-digit", minute: "2-digit" });
  if (candles.length < 2) return <p className="text-xs text-muted-foreground">{t("markets.noHistory")}</p>;
  const rows = candles.flatMap((bar, index) => {
    const time = Date.parse(bar.timestamp), previous = candles[index - 1];
    const point = { time, close: bar.close };
    return previous && time - Date.parse(previous.timestamp) > 60_000
      ? [{ time: Date.parse(previous.timestamp) + 60_000, close: null }, point] : [point];
  });
  return <div className="h-56 w-full" role="img" aria-label={t("markets.historyLabel")}>
    <ResponsiveContainer width="100%" height="100%">
      <LineChart data={rows}>
        <XAxis dataKey="time" type="number" domain={["dataMin", "dataMax"]} tickFormatter={clock} minTickGap={30} />
        <YAxis domain={["auto", "auto"]} width={80}
          tickFormatter={value => Number(value).toLocaleString(language, { maximumFractionDigits: 5 })} />
        <Tooltip labelFormatter={value => new Date(Number(value)).toLocaleString(language, { timeZone: "Europe/Rome" })}
          formatter={value => [Number(value).toLocaleString(language, { maximumFractionDigits: 5 }), t("markets.close")]}
          contentStyle={{ backgroundColor: "var(--card)", borderColor: "var(--border)" }} />
        <Line type="linear" dataKey="close" stroke="var(--primary)" strokeWidth={2} dot={false} isAnimationActive={false} connectNulls={false} />
      </LineChart>
    </ResponsiveContainer>
  </div>;
}
