export type ReviewWaitKey = "bsr.waitSession" | "bsr.waitFirstCandle";

export function reviewFeedback(phase: string | undefined, error?: string, unavailable = false) {
  const waitKey: ReviewWaitKey | undefined = unavailable ? undefined
    : phase === "WAIT_SESSION" ? "bsr.waitSession"
    : phase === "WAIT_FIRST_CANDLE" ? "bsr.waitFirstCandle" : undefined;
  // Only replace expected, legacy review-precondition errors. Connection,
  // authorization and other genuine errors remain visible, even before opening.
  const expected = !!waitKey && !!error && (
    error.startsWith("Nessun piano di sessione registrato:") ||
    error.startsWith("La prima candela M1 della sessione non è ancora chiusa.")
  );
  return { waitKey, error: expected ? undefined : error };
}

export function BertoReviewFeedback({ waiting, error }: { waiting?: string; error?: string }) {
  return <>
    {waiting && <p role="status" className="mt-3 rounded-md border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-foreground"
      data-testid="status-bsr-waiting"><span>{waiting}</span></p>}
    {error && <p role="alert" className="mt-3 rounded-md border border-destructive/30 bg-destructive/10 p-3 text-xs text-destructive"
      data-testid="text-bsr-error"><span>{error}</span></p>}
  </>;
}
