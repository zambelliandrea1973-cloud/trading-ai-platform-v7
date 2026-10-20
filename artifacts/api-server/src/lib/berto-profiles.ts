import { DEFAULT_BERTO_SETTINGS, resolveBertoSettings, type BertoSettings } from "./bertoGoldenSetup";

export const BERTO_MAIN_ID = "BERTO_GOLDEN_SETUP";
export const BERTO_VARIANT_2_ID = "BERTO_VARIANT_2";
export type BertoProfileId = keyof typeof BERTO_PROFILES;

/** New variants require a reviewed profile AND bridge ownership support. */
export const BERTO_PROFILES = {
  [BERTO_MAIN_ID]: { label: "BERTO principale", commentPrefix: "BERTO_", guideStandard: false },
  [BERTO_VARIANT_2_ID]: { label: "Variante 2", commentPrefix: "BERTOV2_", guideStandard: true },
  BERTO_DAX_0910: { label: "3 · DAX Range 09–10", commentPrefix: "BZ3_", guideStandard: true },
  BERTO_FADE_QQQ: { label: "4 · Fade QQQ / S&P 500", commentPrefix: "BZ4_", guideStandard: true },
  BERTO_GBPUSD_ASIA: { label: "5 · GBPUSD Range Asiatico", commentPrefix: "BZ5_", guideStandard: true },
  BERTO_NASDAQ_ASIA: { label: "6 · NASDAQ Range Asiatico", commentPrefix: "BZ6_", guideStandard: true },
  BERTO_STRADDLE_QQQ: { label: "7 · Straddle QQQ / S&P 500", commentPrefix: "BZ7_", guideStandard: true },
  BERTO_USDJPY_ASIA: { label: "8 · USDJPY Range Asiatico", commentPrefix: "BZ8_", guideStandard: true },
} as const;

export const GUIDE_METHODS = {
  BERTO_DAX_0910: { number: 3, symbol: "DAX", risk: 0.5, version: "1.10", stop: "0.2 ATR20 D1", trailing: "0.3 ATR20 D1 da +1.5R", exit: "21:55 Europe/Rome", rules: ["Range 09:00–09:59; ampiezza < 1.2 × mediana dei precedenti 20 (minimo 10).", "Prima rottura 10:00–15:00; apertura 10:00 dentro il range; un trade al giorno.", "Nessun TP; spread massimo 4 punti; inseguimento massimo 0.5R."] },
  BERTO_FADE_QQQ: { number: 4, symbol: "US500", risk: 3, version: "4.00", stop: "17.5 punti oltre il livello", trailing: "Nessuno; TP di gruppo", exit: "15:30 / 22:00 Europe/Rome", rules: ["Livelli QQQ; primo tocco per sessione; impulso M1 di 15 minuti ≥10 punti e ≥0.35%, ritracciamento ≤50%.", "Tre ingressi a distanza 0/5/10 punti; LONG Europa a livello−10/−15/−20.", "TP primo ingresso 6 punti (LONG Europa 4); con aggiunte TP comune al livello (Europa livello−10).", "Rischio 3% per gruppo, non per posizione; stop giornaliero equity −4.5%; cintura saldo −10% dimezza il rischio."] },
  BERTO_GBPUSD_ASIA: { number: 5, symbol: "GBPUSD", risk: 0.5, version: "1.00", stop: "Metà range", trailing: "Nessuno", exit: "21:55 Europe/Rome", rules: ["Range 00:00–08:59; apertura 09:00 interna.", "LONG solo D1 verde sopra SMA20; SHORT solo D1 rossa sotto SMA20.", "Prima rottura 09:00–12:00, buffer 3 pip; prima rottura opposta annulla il giorno.", "Un trade al giorno; nessun TP; spread massimo 3 pip."] },
  BERTO_NASDAQ_ASIA: { number: 6, symbol: "NASDAQ", risk: 0.04, version: "1.00", stop: "Metà range, minimo 4.5 punti", trailing: "2R", exit: "21:55 (18:45 mezze giornate USA)", rules: ["Range 00:00–08:59 con almeno 324 M1; apertura 09:00 interna.", "Prima rottura 09:00–15:29 nel verso della SMA20 D1; lato opposto annulla il giorno.", "Un trade al giorno; nessun TP; spread massimo 5 punti."] },
  BERTO_STRADDLE_QQQ: { number: 7, symbol: "US500", risk: 0.21, version: "1.20", stop: "8 punti dall’ingresso", trailing: "8 × ATR14 M5", exit: "15:55 America/New_York", rules: ["Primo tocco dei livelli QQQ; primo minuto escluso; ordini a livello ±4 punti.", "Filtro SMA50 ±3% e lato del premarket 04:00–09:29 New York (minimo 200 M1).", "Lato escluso raggiunto per primo: livello annullato; filtri opposti: nessun trade.", "Nessun nuovo ordine dopo 15:00 New York; nessun TP.", "Apertura esattamente a metà premarket: ingresso sospeso, guida contraddittoria."] },
  BERTO_USDJPY_ASIA: { number: 8, symbol: "USDJPY", risk: 0.15, version: "1.20", stop: "Metà range, minimo 2.4 pip", trailing: "3R, passo minimo 0.5 pip", exit: "21:55 del secondo giorno lavorativo successivo", rules: ["Range 00:00–08:59 con almeno 324 M1; apertura 09:00 interna.", "Prima rottura 09:00–21:00, senza buffer e senza filtro trend; un ingresso al giorno.", "Una sola posizione alla volta; nessun TP; overnight e weekend consentiti.", "Spread massimo 2 pip; inseguimento massimo 0.5R."] },
} as const;
export type GuideMethodId = keyof typeof GUIDE_METHODS;
// Native execution is not released while the owner evaluates internal
// simulation. Existing BERTO and Variante 2 authorization is unaffected.
export const GUIDE_NATIVE_EXECUTION_RELEASED = false;
export const isGuideMethod = (id: string): id is GuideMethodId => Object.hasOwn(GUIDE_METHODS, id);
export const allVariantIds = Object.keys(BERTO_PROFILES).filter(id => id !== BERTO_MAIN_ID) as BertoProfileId[];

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
  if (isGuideMethod(id)) return { ...DEFAULT_BERTO_SETTINGS, riskPercent: GUIDE_METHODS[id].risk };
  return resolveBertoSettings(id === BERTO_MAIN_ID ? mainSettings : BERTO_VARIANT_2_SETTINGS);
}

export function bertoStatePath(id: BertoProfileId): string {
  return id === BERTO_MAIN_ID ? "berto/state" : `berto/state?strategyId=${id}`;
}
