/**
 * Axi's published server clock is New York time + seven hours, not Rome + one.
 * https://help.axi.com/en-US/axiv2--axicorp-prod/article/4kneZoa_-what-are-the-trading-hours-for-forex-pairs-and-cfds
 * IANA rules are evaluated at each event, including the US/Europe DST gaps.
 */
const HOUR = 3_600_000;
const formatters = new Map<string, Intl.DateTimeFormat>();

function zoneOffset(time: number, zone: string): number {
  let formatter = formatters.get(zone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone: zone, timeZoneName: "longOffset",
    });
    formatters.set(zone, formatter);
  }
  const name = formatter.formatToParts(new Date(time)).find(p => p.type === "timeZoneName")?.value;
  if (name === "GMT") return 0;
  const match = /^GMT([+-])(\d{2}):(\d{2})$/.exec(name ?? "");
  if (!match) throw new Error("Timezone offset unavailable.");
  return (match[1] === "-" ? -1 : 1) * (Number(match[2]) * 60 + Number(match[3])) * 60_000;
}

export function axiOffsetMs(time: number): number {
  return zoneOffset(time, "America/New_York") + 7 * HOUR;
}

/** The legacy Windows bridge labels broker wall time as Z. Never infer from price or today's offset. */
export function axiServerTimestampToUtc(value: string): string {
  const wall = Date.parse(value);
  if (!Number.isFinite(wall)) throw new Error("Invalid Axi server timestamp.");
  const candidates = [2 * HOUR, 3 * HOUR]
    .map(offset => wall - offset)
    .filter(time => axiOffsetMs(time) === wall - time);
  if (candidates.length !== 1) {
    throw new Error("Axi server timestamp is ambiguous or nonexistent at the DST transition.");
  }
  return new Date(candidates[0]!).toISOString();
}

function offsetTimestamp(value: string, offset: number): string {
  const sign = offset < 0 ? "-" : "+";
  const minutes = Math.abs(offset) / 60_000;
  return new Date(Date.parse(value) + offset).toISOString().slice(0, -1)
    + sign + String(Math.floor(minutes / 60)).padStart(2, "0")
    + ":" + String(minutes % 60).padStart(2, "0");
}

export function axiTimestamp(value: string): string {
  return offsetTimestamp(value, axiOffsetMs(Date.parse(value)));
}

/** Encode a UTC request boundary as the legacy bridge's Axi wall clock labelled with Z. */
export function axiServerWallTimestamp(value: string): string {
  const utc = Date.parse(value);
  if (!Number.isFinite(utc)) throw new Error("Invalid UTC timestamp for Axi history range.");
  const encoded = new Date(utc + axiOffsetMs(utc)).toISOString();
  if (Date.parse(axiServerTimestampToUtc(encoded)) !== utc) {
    throw new Error("Axi history boundary is ambiguous or nonexistent at the DST transition.");
  }
  return encoded;
}

export function romeTimestamp(value: string): string {
  return offsetTimestamp(value, zoneOffset(Date.parse(value), "Europe/Rome"));
}
