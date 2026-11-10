import type { Dataset } from "./historical-types";
import type { Position } from "./engine";

const ny = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York", hourCycle: "h23", hour: "2-digit", weekday: "short",
});
/** Actual daily events must explicitly cover each weekday NY17 rollover.
 * An event with zero expense is acceptable only with its own evidence.
 * Additional documented events may include dividend adjustments. */
export function historicalFinancing(p: Position, to: number, dataset: Dataset) {
  const from = Date.parse(p.openedAt), f = dataset.financing;
  const required: number[] = [];
  for (let day = Math.floor(from / 86400000) * 86400000; day <= to; day += 86400000) {
    for (const h of [21, 22]) {
      const t = day + h * 3600000;
      if (t <= from || t > to) continue;
      const parts = ny.formatToParts(t);
      if (parts.find(x => x.type === "hour")?.value === "17" &&
        !["Sat", "Sun"].includes(parts.find(x => x.type === "weekday")?.value ?? "")) required.push(t);
    }
  }
  if (required.length && (!f || f.from > from || f.to < to ||
    required.some(t => !f.events.some(e => e.at === t))))
    throw new Error("DOCUMENTED_OVERNIGHT_FINANCING_REQUIRED");
  if (!f) return 0; // no rollover occurred; not an assumption of zero overnight cost.
  if (f.from > from || f.to < to) throw new Error("FINANCING_COVERAGE_INCOMPLETE");
  return f.events.filter(e => e.at > from && e.at <= to)
    .reduce((sum, e) => sum + (p.side === "BUY" ? e.buyPerLot : e.sellPerLot) * p.volume, 0);
}
