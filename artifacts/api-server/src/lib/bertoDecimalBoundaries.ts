/**
 * Compare the decimal values supplied by the feed/settings exactly.
 * Do not round percentages or add an epsilon: a genuinely sub-threshold value
 * must stay below the threshold. BigInt is internal and never enters API data.
 */
function commonDecimalUnits(values: number[]): { units: bigint[]; scale: bigint } {
  const decimals = values.map((value) => {
    if (!Number.isFinite(value))
      throw new Error("BERTO decimal comparisons require finite values.");
    const [mantissa, exponent = "0"] = value.toString().split("e");
    const [whole, fraction = ""] = mantissa!.split(".");
    return {
      coefficient: BigInt(whole! + fraction),
      decimalPlaces: fraction.length - Number(exponent),
    };
  });
  const decimalPlaces = Math.max(0, ...decimals.map((value) => value.decimalPlaces));
  return {
    units: decimals.map((value) =>
      value.coefficient * 10n ** BigInt(decimalPlaces - value.decimalPlaces)),
    scale: 10n ** BigInt(decimalPlaces),
  };
}

export function previousRangeMeetsDecimalThreshold(
  high: number,
  low: number,
  close: number,
  thresholdPct: number,
): boolean {
  const { units, scale } = commonDecimalUnits([high, low, close, thresholdPct]);
  const [highUnits, lowUnits, closeUnits, thresholdUnits] = units;
  // (high - low) / close * 100 >= threshold, without binary subtraction/division.
  return (highUnits! - lowUnits!) * 100n * scale >= thresholdUnits! * closeUnits!;
}

export function trailingMeetsDecimalStep(
  higherPrice: number,
  lowerPrice: number,
  trailingDistance: number,
  minimumStep: number,
): boolean {
  const { units } = commonDecimalUnits([
    higherPrice, lowerPrice, trailingDistance, minimumStep,
  ]);
  const [higher, lower, distance, step] = units;
  return higher! - lower! - distance! >= step!;
}