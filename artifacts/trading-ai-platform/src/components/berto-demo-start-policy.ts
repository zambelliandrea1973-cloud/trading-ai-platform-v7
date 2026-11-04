type StartInput = {
  enabled: boolean;
  phase: string;
  unresolved: boolean;
  queryError: boolean;
  pending: boolean;
};

/** Connection recovery never asks the owner to authorize an enabled DEMO again. */
export function bertoDemoStartPolicy(input?: StartInput) {
  const phase = input?.phase.toUpperCase() ?? "";
  const showStart = !!input && !input.enabled;
  const resume = showStart && phase === "WAIT_DATA" && !input.unresolved;
  return {
    showStart,
    resume,
    recovering: !!input?.enabled && phase === "WAIT_DATA",
    canStart: showStart && !input.queryError && !input.pending && !input.unresolved &&
      (resume || phase === "NOT_STARTED" || phase === "PAUSED"),
  };
}
