export async function startPaperMethods<T extends string>(
  methods: readonly T[],
  start: (method: T) => Promise<void>,
) {
  const failures: { method: T; reason: string }[] = [];
  let started = 0;
  for (const method of methods) {
    try {
      await start(method);
      started++;
    } catch (error) {
      failures.push({
        method,
        reason: error instanceof Error ? error.message : "avvio non riuscito",
      });
    }
  }
  return { attempted: methods.length, started, failures };
}
