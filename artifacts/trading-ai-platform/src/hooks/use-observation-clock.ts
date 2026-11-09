import { useEffect, useState } from "react";

/** Advance display age even while a request hangs; never advance the evidence clock. */
export function useObservationClock() {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return now;
}
