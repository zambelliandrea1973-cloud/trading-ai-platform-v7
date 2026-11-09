import type { Fmt, Tx } from "./berto-simulation-detail";

/** Public BERTO 10 IDs retain method/session attribution even on older API
 * responses that do not expose the engine's private position metadata. */
export function berto10TradeContext(id: string, tx: Tx, f: Fmt): string {
  const respinta = /^B10:RS:(\d{4}-\d{2}-\d{2}):([12]):(-?\d+(?:\.\d+)?):(\d+)(:REV)?(?::(\d+))?$/.exec(id);
  if (respinta) {
    const [, date, session, level, group, reversal, leg] = respinta;
    return [
      tx(reversal ? "botDetail.methodReversal" : "botDetail.methodRespinta"),
      `${tx("botDetail.session")} ${session} · ${date}`,
      `${tx("botDetail.level")} ${f.num(Number(level))}`,
      `${tx("botDetail.group")} ${group}`,
      ...(!reversal && leg ? [`${tx("botDetail.leg")} ${leg}`] : []),
    ].join(" · ");
  }
  const breakout = /^B10:RR:(\d{4}-\d{2}-\d{2}):(\d{4}-\d{2}-\d{2}T[\d:.]+Z):(-?\d+(?:\.\d+)?):(-?1)(?::\d+)?$/.exec(id);
  if (breakout) {
    return [
      tx("botDetail.methodBreakout15"),
      `${tx("botDetail.session")} ${breakout[1]}`,
      `${tx("botDetail.level")} ${f.num(Number(breakout[3]))}`,
      `${tx("botDetail.signal")} ${f.date(breakout[2])}`,
    ].join(" · ");
  }
  // Never assign a method or session to an unrecognized legacy identifier.
  return `${tx("botDetail.reference")}: ${id}`;
}
