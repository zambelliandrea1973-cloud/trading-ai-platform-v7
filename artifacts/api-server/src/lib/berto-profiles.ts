import { DEFAULT_BERTO_SETTINGS, resolveBertoSettings, type BertoSettings } from "./bertoGoldenSetup";

export const BERTO_MAIN_ID = "BERTO_GOLDEN_SETUP";
export const BERTO_MAIN_PAPER_ID = "BERTO_GOLDEN_SETUP_PAPER";
export const BERTO_VARIANT_2_ID = "BERTO_VARIANT_2";
export const BERTO_DAX_DEMO_ID = "BERTO_DAX_0910_DEMO";
export type BertoProfileId = keyof typeof BERTO_PROFILES;

/** New variants require a reviewed profile AND bridge ownership support. */
export const BERTO_PROFILES = {
  [BERTO_MAIN_ID]: { label: "BERTO principale", commentPrefix: "BERTO_", guideStandard: false, symbol: "US500" },
  [BERTO_VARIANT_2_ID]: { label: "Variante 2", commentPrefix: "BERTOV2_", guideStandard: true, symbol: "US500" },
  [BERTO_DAX_DEMO_ID]: { label: "BERTO 3 · DAX", commentPrefix: "BERTO3_", guideStandard: true, symbol: "DAX" },
} as const;

export const GUIDE_METHODS = {
  BERTO_DAX_0910: { number: 3, symbol: "DAX", risk: 0.5, version: "1.10", stop: "0.2 ATR20 D1", trailing: "0.3 ATR20 D1 da +1.5R", exit: "21:55 Europe/Rome", rules: ["Range 09:00–09:59; ampiezza < 1.2 × mediana dei precedenti 20 (minimo 10).", "Prima rottura 10:00–15:00; apertura 10:00 dentro il range; un trade al giorno.", "Nessun TP; spread massimo 4 punti; inseguimento massimo 0.5R."] },
  BERTO_FADE_QQQ: { number: 4, symbol: "US500", risk: 3, version: "4.00", stop: "17.5 punti oltre il livello", trailing: "Nessuno; TP di gruppo", exit: "15:30 / 22:00 Europe/Rome", rules: ["Livelli QQQ; primo tocco per sessione; impulso M1 di 15 minuti ≥10 punti e ≥0.35%, ritracciamento ≤50%.", "Tre ingressi a distanza 0/5/10 punti; LONG Europa a livello−10/−15/−20.", "TP primo ingresso 6 punti (LONG Europa 4); con aggiunte TP comune al livello (Europa livello−10).", "Rischio 3% per gruppo, non per posizione; stop giornaliero equity −4.5%; cintura saldo −10% dimezza il rischio."] },
  BERTO_GBPUSD_ASIA: { number: 5, symbol: "GBPUSD", risk: 0.5, version: "1.02", stop: "Metà range, poi prezzo d’ingresso dopo profitto", trailing: "Break-even dopo escursione favorevole", exit: "21:55 Europe/Rome", rules: ["Range 00:00–07:59; apertura 08:00 interna.", "LONG solo D1 verde sopra SMA20; SHORT solo D1 rossa sotto SMA20.", "Prima rottura 08:00–13:00, buffer 3 pip; prima rottura opposta annulla il giorno.", "Stop iniziale a metà range. Solo sui nuovi trade, dopo una prima escursione favorevole, lo stop passa al prezzo d’ingresso e chiude al suo ritorno.", "Nessun TP fisso; uscita programmata 21:55 Europe/Rome se il break-even non scatta; spread massimo 3 pip."] },
  BERTO_NASDAQ_ASIA: { number: 6, symbol: "NASDAQ", risk: 0.04, version: "1.00", stop: "Metà range, minimo 4.5 punti", trailing: "2R", exit: "21:55 (18:45 mezze giornate USA)", rules: ["Range 00:00–08:59 con almeno 324 M1; apertura 09:00 interna.", "Prima rottura 09:00–15:29 nel verso della SMA20 D1; lato opposto annulla il giorno.", "Un trade al giorno; nessun TP; spread massimo 5 punti."] },
  BERTO_STRADDLE_QQQ: { number: 7, symbol: "US500", risk: 0.21, version: "1.20", stop: "8 punti dall’ingresso", trailing: "8 × ATR14 M5", exit: "15:55 America/New_York", rules: ["Primo tocco dei livelli QQQ; primo minuto escluso; ordini a livello ±4 punti.", "Filtro SMA50 ±3% e lato del premarket 04:00–09:29 New York (minimo 200 M1).", "Lato escluso raggiunto per primo: livello annullato; filtri opposti: nessun trade.", "Nessun nuovo ordine dopo 15:00 New York; nessun TP.", "Apertura esattamente a metà premarket: ingresso sospeso, guida contraddittoria."] },
  BERTO_USDJPY_ASIA: { number: 8, symbol: "USDJPY", risk: 0.15, version: "1.20", stop: "Metà range, minimo 2.4 pip", trailing: "3R, passo minimo 0.5 pip", exit: "21:55 del secondo giorno lavorativo successivo", rules: ["Range 00:00–08:59 con almeno 324 M1; apertura 09:00 interna.", "Prima rottura 09:00–21:00, senza buffer e senza filtro trend; un ingresso al giorno.", "Una sola posizione alla volta; nessun TP; overnight e weekend consentiti.", "Spread massimo 2 pip; inseguimento massimo 0.5R."] },
} as const;
export type GuideMethodId = keyof typeof GUIDE_METHODS;
export const isGuideMethod = (id: string): id is GuideMethodId => Object.hasOwn(GUIDE_METHODS, id);
export const allVariantIds = Object.keys(BERTO_PROFILES).filter(id => id !== BERTO_MAIN_ID) as BertoProfileId[];

export function bertoProfile(id: string = BERTO_MAIN_ID) {
  if (!Object.hasOwn(BERTO_PROFILES, id)) throw new Error("Variante BERTO non supportata.");
  return { id: id as BertoProfileId, ...BERTO_PROFILES[id as BertoProfileId] };
}

export function bertoDemoProfilesMayShareAccount(
  first: { strategyId: BertoProfileId; deviceId: string; accountId: string; brokerSymbol: string },
  second: { strategyId: BertoProfileId; deviceId: string; accountId: string; brokerSymbol: string },
): boolean {
  const pair = new Set([first.strategyId, second.strategyId]);
  return pair.size === 2 && pair.has(BERTO_MAIN_ID) && pair.has(BERTO_DAX_DEMO_ID) &&
    first.deviceId === second.deviceId && first.accountId === second.accountId &&
    !!first.brokerSymbol && !!second.brokerSymbol && first.brokerSymbol !== second.brokerSymbol;
}

export const BERTO_VARIANT_2_SETTINGS: Readonly<BertoSettings> = Object.freeze({
  ...DEFAULT_BERTO_SETTINGS, riskPercent: 2, stopPoints: 13, trailingDistancePoints: 25,
  maximumPreviousRangePct: 1.3, maximumDistanceFromOpenPoints: 50, maximumLots: 50,
  dataSource: "YAHOO",
});

export function bertoProfileSettings(id: BertoProfileId, mainSettings?: Partial<BertoSettings>): BertoSettings {
  if (id === BERTO_MAIN_ID) return resolveBertoSettings(mainSettings);
  if (id === BERTO_DAX_DEMO_ID) {
    return resolveBertoSettings({ ...DEFAULT_BERTO_SETTINGS, riskPercent: GUIDE_METHODS.BERTO_DAX_0910.risk });
  }
  return resolveBertoSettings(BERTO_VARIANT_2_SETTINGS);
}

export function bertoStatePath(id: BertoProfileId): string {
  return id === BERTO_MAIN_ID ? "berto/state" : `berto/state?strategyId=${id}`;
}
