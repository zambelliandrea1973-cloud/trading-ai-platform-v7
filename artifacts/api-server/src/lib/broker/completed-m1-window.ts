/** Native bar timestamps are opening times. Never request a forming M1 bar. */
export function completedM1Window(now: number): { from: string; to: string } {
  const currentMinuteOpen = Math.floor(now / 60_000) * 60_000;
  return {
    from: new Date(currentMinuteOpen - 24 * 60 * 60_000).toISOString(),
    to: new Date(currentMinuteOpen - 60_000).toISOString(),
  };
}