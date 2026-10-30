import type { BertoSimulationPnlPoint } from "@workspace/api-client-react";
import type { Fmt, Tx } from "@/components/berto-simulation-detail";

export function BertoPnlTimeline({
  history, active, f, tx, title, currency, gapThresholdMs = 90_000,
}: {
  history?: BertoSimulationPnlPoint[];
  active: boolean;
  f: Fmt;
  tx: Tx;
  title?: string;
  currency?: string | null;
  gapThresholdMs?: number;
}) {
  const chartTitle = title ?? tx("bsp.pnlChart");
  const points = (history ?? []).filter(p => Number.isFinite(p.netProfit) && Number.isFinite(Date.parse(p.at)));
  const last = points.at(-1);
  const range = Math.max(1, ...points.map(p => Math.abs(p.netProfit))) * 1.15;
  const firstTime = points[0] ? Date.parse(points[0].at) : 0;
  const timeSpan = Math.max(60000, (last ? Date.parse(last.at) : firstTime) - firstTime);
  const y = (value: number) => 51 - (value / range) * 39;
  const x = (at: string) => points.length <= 1 ? 320 : 30 + (Date.parse(at) - firstTime) * 580 / timeSpan;
  const segments: BertoSimulationPnlPoint[][] = [];
  for (const point of points) {
    const current = segments.at(-1);
    const previous = current?.at(-1);
    if (!previous || Date.parse(point.at) - Date.parse(previous.at) > gapThresholdMs) segments.push([point]);
    else if (current) current.push(point);
  }
  const positivePaths: string[] = [], negativePaths: string[] = [];
  const flushPath = (path: string, positive: boolean) => {
    if (path) (positive ? positivePaths : negativePaths).push(path);
  };
  for (const segment of segments) {
    if (segment.length < 2) continue;
    let previous = segment[0]!;
    let isPositive = previous.netProfit >= 0;
    let path = `M${x(previous.at)},${y(previous.netProfit)}`;
    for (const point of segment.slice(1)) {
      const nextPositive = point.netProfit >= 0;
      if (isPositive === nextPositive) path += ` L${x(point.at)},${y(point.netProfit)}`;
      else {
        const fraction = Math.abs(previous.netProfit) /
          (Math.abs(previous.netProfit) + Math.abs(point.netProfit));
        const crossingX = x(previous.at) + (x(point.at) - x(previous.at)) * fraction;
        path += ` L${crossingX},51`;
        flushPath(path, isPositive);
        path = `M${crossingX},51 L${x(point.at)},${y(point.netProfit)}`;
        isPositive = nextPositive;
      }
      previous = point;
    }
    flushPath(path, isPositive);
  }
  return (
    <section className="mt-2 rounded border border-border/70 bg-background/35 p-2" aria-label={chartTitle}>
      <div className="mb-1 flex items-center justify-between gap-2">
        <span className="text-[10px] font-semibold text-foreground">{chartTitle}</span>
        <span className={`mono text-[10px] font-semibold ${last?.netProfit === undefined || last.netProfit >= 0 ? "text-positive" : "text-destructive"}`}>
          {last ? f.money(last.netProfit, currency) : "—"}
        </span>
      </div>
      {points.length > 0 ? (
        <>
          <svg className="h-20 w-full overflow-visible" viewBox="0 0 640 66" role="img"
            aria-label={`${chartTitle} · ${last ? f.money(last.netProfit, currency) : "—"}`}
            data-testid="chart-berto-position-pnl">
            <line x1="28" x2="620" y1="51" y2="51" stroke="currentColor" strokeOpacity=".4" strokeDasharray="3 4" />
            <text x="1" y="54" fill="currentColor" opacity=".6" fontSize="9">0</text>
            {positivePaths.map((path, index) => <path key={`positive-${index}`} d={path} fill="none" stroke="var(--color-positive, #33c78a)" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />)}
            {negativePaths.map((path, index) => <path key={`negative-${index}`} d={path} fill="none" stroke="var(--color-destructive, #f06d73)" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />)}
            {points.length > 0 && <circle cx={x(last!.at)} cy={y(last!.netProfit)} r="3.5"
              fill={last!.netProfit >= 0 ? "var(--color-positive, #33c78a)" : "var(--color-destructive, #f06d73)"}>
              <title>{`${f.date(last!.at)} · ${f.money(last!.netProfit, currency)}`}</title>
            </circle>}
          </svg>
          <div className="flex justify-between text-[9px] text-muted-foreground">
            <span>{f.date(points[0]!.at)}</span><span>{last && f.date(last.at)}</span>
          </div>
        </>
      ) : <p className="py-2 text-[10px] text-muted-foreground">{tx(active ? "bsp.pnlWaiting" : "bsp.pnlUnavailable")}</p>}
    </section>
  );
}
