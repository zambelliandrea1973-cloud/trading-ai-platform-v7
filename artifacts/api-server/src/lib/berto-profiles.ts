import { DEFAULT_BERTO_SETTINGS, resolveBertoSettings, type BertoSettings } from "./bertoGoldenSetup";

export const BERTO_MAIN_ID = "BERTO_GOLDEN_SETUP";
export const BERTO_VARIANT_2_ID = "BERTO_VARIANT_2";
export type BertoProfileId = typeof BERTO_MAIN_ID | typeof BERTO_VARIANT_2_ID;

/** New variants require a reviewed profile AND bridge ownership support. */
export const BERTO_PROFILES = {
  [BERTO_MAIN_ID]: { label: "BERTO principale", commentPrefix: "BERTO_", guideStandard: false },
  [BERTO_VARIANT_2_ID]: { label: "Variante 2", commentPrefix: "BERTOV2_", guideStandard: true },
} as const;

export function bertoProfile(id: string = BERTO_MAIN_ID) {
  if (!Object.hasOwn(BERTO_PROFILES, id)) throw new Error("Variante BERTO non supportata.");
  return { id: id as BertoProfileId, ...BERTO_PROFILES[id as BertoProfileId] };
}

export const BERTO_VARIANT_2_SETTINGS: Readonly<BertoSettings> = Object.freeze({
  ...DEFAULT_BERTO_SETTINGS, riskPercent: 2, stopPoints: 13, trailingDistancePoints: 25,
  maximumPreviousRangePct: 1.3, maximumDistanceFromOpenPoints: 50, maximumLots: 50,
  dataSource: "YAHOO",
});

export function bertoProfileSettings(id: BertoProfileId, mainSettings?: Partial<BertoSettings>): BertoSettings {
  return resolveBertoSettings(id === BERTO_MAIN_ID ? mainSettings : BERTO_VARIANT_2_SETTINGS);
}

export function bertoStatePath(id: BertoProfileId): string {
  return id === BERTO_MAIN_ID ? "berto/state" : `berto/state?strategyId=${id}`;
}
