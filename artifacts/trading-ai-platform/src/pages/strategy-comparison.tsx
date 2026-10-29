import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  ArrowRightLeft,
  Bot,
  CheckCircle2,
  Clock3,
  FlaskConical,
  RefreshCw,
  ShieldCheck,
  Target,
  TrendingDown,
  TrendingUp,
  WalletCards,
} from "lucide-react";
import { Link } from "wouter";
import { BertoOperationalPanel } from "@/components/berto-operational-panel";
import { BertoSimulationsPanel } from "@/components/berto-simulations-panel";
import { InfoButton } from "@/components/info-button";
import { useI18n } from "@/lib/i18n";
import { Badge, Notice, PageHeader, SectionLabel } from "@/components/common";

type Metrics = {
  initialCapital: number;
  finalCapital: number;
  netPnl: number;
  netReturnPct: number;
  closedTrades: number;
  wins: number;
  losses: number;
  winRatePct: number | null;
  profitFactor: number | null;
  expectancyR: number | null;
  maxDrawdownPct: number;
  totalCosts: number;
  spreadCosts: number;
};

type BertoExcludedMeasurementRow = {
  strategyId: "BERTO_GOLDEN_SETUP";
  externalTradeId: string;
  source: "comparison" | "demo";
  reason: string;
};
type BertoMeasurementAudit = {
  strategyId: "BERTO_GOLDEN_SETUP";
  includedVerifiedBertoRows: number;
  excludedBertoRows: BertoExcludedMeasurementRow[];
};

type BertoRules = {
  version: string;
  signalSymbol: string;
  executionSymbol: string;
  timezone: string;
  sessionOpen: string;
  regularForcedExit: string;
  halfDayForcedExit: string;
  breakoutPoints: number;
  initialStopPoints: number;
  trailingDistancePoints: number;
  trailingActivationFromLevelPoints: number;
  maximumDistanceFromOpenPoints: number;
  maximumPreviousRangePct: number;
  maximumChasePoints: number;
  maximumSpreadPoints: number;
  suffixClusterDistance: number;
  riskPerTradePct: number;
  prudentStartingRiskPct: number;
  executionEnabled: false;
  mode: "SHADOW";
};

type Snapshot = {
  mode: "SHADOW";
  executionEnabled: false;
  sharedMarketData: true;
  isolatedPortfolios: true;
  decisionCrossInfluence: false;
  initialCapital: number;
  strategies: Partial<Record<StrategyId, Metrics>>;
  bertoRules?: BertoRules;
  measurementAudit?: BertoMeasurementAudit;
  access: Record<StrategyId, boolean>;
  verdict: "INSUFFICIENT_DATA";
  minimumClosedTradesForReview: number;
  persistence?: { status: "healthy" | "degraded"; message?: string };
};

const strategyIds = ["FIVE_BRAINS_STRATEGY", "BERTO_GOLDEN_SETUP"] as const;
type StrategyId = (typeof strategyIds)[number];
type DemoStrategyStatus = {
  strategyId: string;
  demoEnabled: boolean;
  state: "WAIT" | "READY" | "DISABLED";
  reason: string;
};
type DemoStatus = {
  mode: "DEMO";
  liveEnabled: false;
  broker: { connected: boolean };
  strategies: DemoStrategyStatus[];
  cycle?: unknown;
  sourceReadiness?: unknown;
};
type Entitlement = { strategyId: string; demoEnabled: boolean; liveEnabled: false };
type AdminEntitlement = { strategyId: string; demoEnabled: boolean; liveEnabled: false };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const readableValue = (value: unknown) => {
  if (typeof value === "string") return value.replace(/_/g, " ");
  if (typeof value === "boolean") return value ? "Sì" : "No";
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (isRecord(value)) {
    const detail = value.state ?? value.status ?? value.reason;
    if (typeof detail === "string") {
      const reason = typeof value.reason === "string" && detail !== value.reason ? `: ${value.reason}` : "";
      return `${detail.replace(/_/g, " ")}${reason}`;
    }
    return "Dettaglio disponibile";
  }
  return "Non disponibile";
};

const formatTimestamp = (value: unknown) => {
  if (typeof value !== "string" || !value) return "Non disponibile";
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? value
    : new Intl.DateTimeFormat("it-IT", { dateStyle: "medium", timeStyle: "medium" }).format(date);
};

const formatMoneyValue = (value: unknown) => {
  const amount = typeof value === "number"
    ? value
    : typeof value === "string" && value.trim()
      ? Number(value)
      : Number.NaN;
  return Number.isFinite(amount) ? money(amount) : "—";
};

const sourceLabels: Record<string, string> = {
  accountSnapshot: "Snapshot conto",
  nativeM1: "Candele native M1",
  qqqPreviousDaily: "QQQ giornaliero precedente",
  macroNews: "Macro e notizie",
  fundamentals: "Fondamentali",
  statistical: "Dati statistici",
  executableHistoricalCosts: "Costi storici eseguibili",
};
const sourceUpdateNames: Record<string, string> = {
  accountSnapshot: "MT5_ACCOUNT_SNAPSHOT",
  nativeM1: "MT5_NATIVE_M1",
  previousSessionM1: "MT5_NATIVE_M1",
  qqqPreviousDaily: "INVESTING_COM",
};
const measurementAuditReasons: Record<string, string> = {
  DUPLICATE_DEMO_SIGNAL: "Segnale DEMO duplicato; è stata mantenuta una sola chiusura.",
  DUPLICATE_OF_VERIFIED_DEMO_LEDGER_ROW: "Importazione duplicata della chiusura verificata nel registro DEMO.",
  EXECUTION_SYMBOL_MISMATCH: "Il simbolo di esecuzione non corrisponde a US500.",
  EXPERIMENT_SCOPE_MISMATCH: "La chiusura appartiene a un esperimento diverso.",
  FILL_PRICE_DOES_NOT_MATCH_EXECUTION_EVIDENCE: "I prezzi di esecuzione non coincidono con le prove dei quote.",
  INITIAL_CAPITAL_MISMATCH: "Il capitale iniziale non coincide con la base del confronto.",
  INVALID_CLOSE_EXECUTION_EVIDENCE: "Le prove del quote di chiusura non sono valide o verificate.",
  INVALID_OPEN_EXECUTION_EVIDENCE: "Le prove del quote di apertura non sono valide o verificate.",
  INVALID_OR_OPEN_DEMO_TRADE: "La riga DEMO è aperta o contiene valori di trade non validi.",
  INVALID_INITIAL_STOP_DIRECTION: "Lo stop iniziale non è dalla parte corretta del fill.",
  INVALID_INITIAL_STOP_PRICE: "Manca uno stop iniziale positivo e finito.",
  INVALID_POINT_VALUE: "Manca un point value verificato e positivo.",
  INVALID_RISK_AMOUNT: "Manca un rischio iniziale USD verificato e positivo.",
  INITIAL_RISK_DOES_NOT_MATCH_STOP: "Il rischio dichiarato non coincide con distanza stop, quantità e point value.",
  INITIAL_RISK_EXCEEDS_CAP: "Il rischio ricostruito supera il limite del 2% del capitale iniziale.",
  INITIAL_STOP_DOES_NOT_MATCH_BERTO_RULE: "Stop iniziale o inseguimento d'ingresso non rispettano la regola Berto.",
  LEGACY_BERTO_ROW_MISSING_VERIFIED_CLOSE_MEASUREMENT: "Riga storica senza prove monetarie verificate di chiusura.",
  MISSING_CLOSE_MEASUREMENT: "Manca la misura verificata di chiusura richiesta.",
  MISSING_CLOSURE_EVIDENCE: "Manca il riferimento alle prove della chiusura.",
  MISSING_OPEN_OR_CLOSE_EVIDENCE: "Mancano le prove di apertura o chiusura.",
  NON_FINITE_DERIVED_MEASUREMENT: "La misura monetaria calcolata non è finita.",
  PERSISTED_COSTS_DO_NOT_MATCH_EXECUTION_EVIDENCE: "Commissioni, spread o slippage non coincidono con i quote.",
  PNL_DOES_NOT_MATCH_VERIFIED_FILLS_AND_COSTS: "Il P&L non coincide con fill e costi verificati.",
  QUANTITY_EXCEEDS_LIMIT: "La quantità supera il limite misurabile di 50 unità.",
  QUOTE_TIMESTAMP_OUTSIDE_FILL_WINDOW: "Il timestamp del quote è fuori dalla finestra del fill.",
  STRATEGY_SCOPE_MISMATCH: "La riga non appartiene alla strategia Berto.",
  UNSUPPORTED_EXIT_REASON: "La causa di chiusura non è tra quelle misurabili.",
  UNSUPPORTED_PNL_CURRENCY: "La valuta della misura non è USD.",
  USER_SCOPE_MISMATCH: "La riga non appartiene all'utente corrente.",
  CLOSE_OR_CLOSURE_NOT_VERIFIED: "Chiusura o liquidazione non verificata.",
  INVALID_COMPARISON_BASELINE: "La base capitale del confronto non è valida.",
};

function measurementAuditReason(reason: string): string {
  return measurementAuditReasons[reason] ?? reason.replace(/_/g, " ").toLowerCase();
}

function DemoCyclePanel({
  status,
  loading,
}: {
  status?: DemoStatus;
  loading: boolean;
}) {
  const cycle = isRecord(status?.cycle) ? status.cycle : undefined;
  const latestCycle = isRecord(cycle?.latestCycle) ? cycle.latestCycle : undefined;
  const schedule = isRecord(cycle?.schedule) ? cycle.schedule : undefined;
  const quality = isRecord(latestCycle?.inputQuality) ? latestCycle.inputQuality : undefined;
  const readiness = isRecord(status?.sourceReadiness) ? status.sourceReadiness : undefined;
  const updates = isRecord(quality?.latestUpdatesBySource) ? quality.latestUpdatesBySource : undefined;
  const issues = Array.isArray(quality?.issues) ? quality.issues.filter(isRecord) : [];
  const strategyResults = Array.isArray(latestCycle?.strategies)
    ? latestCycle.strategies.filter(isRecord)
    : [];
  const persistedStates = Array.isArray(cycle?.strategyStates)
    ? cycle.strategyStates.filter(isRecord)
    : [];
  const portfolios = Array.isArray(cycle?.virtualPortfolios)
    ? cycle.virtualPortfolios.filter(isRecord)
    : [];
  const cycleState = typeof latestCycle?.state === "string"
    ? latestCycle.state
    : typeof cycle?.state === "string"
      ? cycle.state
      : "Non ancora eseguito";
  const lastCycleAt = latestCycle?.cycleAt;
  const lastAttemptAt = schedule?.last_attempt_at ?? schedule?.lastAttemptAt;
  const qualityState = typeof quality?.state === "string" ? quality.state : undefined;

  return (
    <section className="my-5 panel p-5 md:p-6" aria-labelledby="demo-cycle-title" data-testid="status-demo-cycle">
      <SectionLabel aside={<Badge tone={cycleState === "EVALUATED" ? "positive" : "amber"}>{loading ? "AGGIORNAMENTO" : readableValue(cycleState)}</Badge>}>
        <span id="demo-cycle-title">Salute fonti e ciclo DEMO automatico</span>
      </SectionLabel>
      <div className="mt-4 grid gap-3 md:grid-cols-2">
        <div className="rounded-md border border-border bg-secondary/25 p-3">
          <p className="eyebrow">Ciclo automatico</p>
          <p className="mt-2 text-xs text-foreground">
            Pianificazione: {schedule ? (schedule.enabled === true ? "abilitata" : schedule.enabled === false ? "disabilitata" : "stato non restituito") : "non configurata"}.
          </p>
          <p className="mt-1 text-xs text-muted-foreground">Ultimo stato: {readableValue(schedule?.last_state ?? schedule?.lastState ?? latestCycle?.state ?? cycle?.state)}.</p>
          <p className="mt-1 text-xs text-muted-foreground">Ultimo tentativo: {formatTimestamp(lastAttemptAt)}.</p>
          <p className="mt-1 text-xs text-muted-foreground">Ultimo ciclo registrato: {formatTimestamp(lastCycleAt)}.</p>
          {(typeof schedule?.last_reason === "string" || typeof schedule?.lastReason === "string") && (
            <p className="mt-2 text-xs leading-relaxed text-muted-foreground">Dettaglio: {String(schedule.last_reason ?? schedule.lastReason)}</p>
          )}
        </div>
        <div className="rounded-md border border-border bg-secondary/25 p-3">
          <p className="eyebrow">Prontezza input del ciclo</p>
          <p className="mt-2 text-xs text-foreground" aria-label="Stato qualità degli input">
            {qualityState ? readableValue(qualityState) : latestCycle ? "Qualità input non restituita" : "Nessun ciclo disponibile"}
          </p>
          {issues.length > 0 ? (
            <ul className="mt-2 space-y-1 text-xs text-muted-foreground" aria-label="Problemi che impediscono l'elaborazione">
              {issues.map((issue, index) => (
                <li key={`${String(issue.input ?? "input")}-${String(issue.code ?? index)}-${index}`}>
                  <strong>{readableValue(issue.input ?? issue.source ?? "Input")}:</strong>{" "}
                  {typeof issue.message === "string" && issue.message.trim()
                    ? issue.message
                    : `Dato in attesa (${readableValue(issue.code)}).`}
                </li>
              ))}
            </ul>
          ) : qualityState === "WAIT_DATA" ? (
            <p className="mt-2 text-xs text-muted-foreground">WAIT_DATA: il ciclo attende dati verificati; il dettaglio delle cause non è stato restituito.</p>
          ) : null}
        </div>
      </div>

      <div className="mt-4">
        <h3 className="eyebrow mb-2">Prontezza per fonte</h3>
        {readiness ? (
          <ul className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3" aria-label="Stato di prontezza di ciascuna fonte dati">
            {Object.entries(readiness).map(([source, value]) => {
              const update = updates?.[sourceUpdateNames[source] ?? source];
              const blocked = issues.some((issue) => issue.input === source);
              const previousSession = isRecord(latestCycle?.provenance)
                ? latestCycle.provenance.previousSession
                : undefined;
              const present = source !== "previousSessionM1" || (isRecord(previousSession) && isRecord(previousSession.value));
              const ready = isRecord(update) && update.stale === false && !blocked && present;
              return (
                <li key={source} className="rounded-md border border-border bg-background/35 p-3" data-testid={`status-source-${source}`}>
                  <p className="text-xs font-semibold text-foreground">{sourceLabels[source] ?? readableValue(source)}</p>
                  <p className="mt-1 text-xs text-muted-foreground">{ready ? "READY · verificato nell'ultimo ciclo" : readableValue(value)}</p>
                  {isRecord(update) && (
                    <p className="mt-1 text-[11px] text-muted-foreground">
                      Ultimo aggiornamento: {formatTimestamp(update.latestUpdateAt)}
                      {typeof update.stale === "boolean" ? ` · ${update.stale ? "obsoleto" : "recente"}` : ""}
                    </p>
                  )}
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="rounded-md bg-secondary/25 p-3 text-xs text-muted-foreground">La risposta non include ancora lo stato di prontezza delle fonti.</p>
        )}
        {updates && Object.entries(updates).some(([source]) => !readiness || !(source in readiness)) && (
          <ul className="mt-2 grid gap-2 sm:grid-cols-2 xl:grid-cols-3" aria-label="Ultimi aggiornamenti delle fonti rilevati nel ciclo">
            {Object.entries(updates).filter(([source]) => !readiness || !(source in readiness)).map(([source, update]) => (
              <li key={source} className="rounded-md border border-border bg-background/35 p-3">
                <p className="text-xs font-semibold text-foreground">{sourceLabels[source] ?? readableValue(source)}</p>
                <p className="mt-1 text-[11px] text-muted-foreground">
                  Ultimo aggiornamento: {isRecord(update) ? formatTimestamp(update.latestUpdateAt) : "Non disponibile"}
                  {isRecord(update) && typeof update.stale === "boolean" ? ` · ${update.stale ? "obsoleto" : "recente"}` : ""}
                </p>
              </li>
            ))}
          </ul>
        )}
      </div>

      {(strategyResults.length > 0 || persistedStates.length > 0) && (
        <div className="mt-4">
          <h3 className="eyebrow mb-2">Stato per strategia</h3>
          <div className="grid gap-2 md:grid-cols-2">
            {strategyIds.map((strategyId) => {
              const result = strategyResults.find((item) => item.strategyId === strategyId);
              const persisted = persistedStates.find((item) => item.strategy_id === strategyId || item.strategyId === strategyId);
              const entry = result ?? persisted;
              const resultBody = isRecord(result?.result) ? result.result : undefined;
              const learning = isRecord(resultBody?.bertoLearning) ? resultBody.bertoLearning : undefined;
              const sourceSummary = isRecord(learning?.sourceSummary) ? learning.sourceSummary : undefined;
              const nativeLearning = isRecord(sourceSummary?.BERTO_1_DEMO) ? sourceSummary.BERTO_1_DEMO : undefined;
              const paperLearning = isRecord(sourceSummary?.BERTO_2_8_PAPER) ? sourceSummary.BERTO_2_8_PAPER : undefined;
              const nativeStrategies = Array.isArray(nativeLearning?.strategies) ? nativeLearning.strategies.join(", ") : "—";
              const paperStrategies = Array.isArray(paperLearning?.strategies) ? paperLearning.strategies.join(", ") : "—";
              if (!entry) return null;
              return (
                <div key={strategyId} className="rounded-md border border-border bg-secondary/25 p-3" data-testid={`status-cycle-strategy-${strategyId}`} aria-label={`Stato ciclo ${strategyId}`}>
                  <p className="text-xs font-semibold text-foreground">{strategyId}</p>
                  <p className="mt-1 text-xs text-muted-foreground">Stato: {readableValue(entry.state)}.</p>
                  {typeof entry.reason === "string" && <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{entry.reason}</p>}
                  {strategyId === "FIVE_BRAINS_STRATEGY" && learning && (
                    <div className="mt-2 rounded-md border border-border bg-background/40 p-2" data-testid="status-five-brains-berto-learning">
                      <p className="text-[11px] font-semibold text-foreground">
                        Apprendimento BERTO: {learning.applied === true ? "applicato" : "non applicato"} · {String(learning.symbol ?? "simbolo non disponibile")}
                      </p>
                      <p className="mt-1 text-[11px] text-muted-foreground">
                        Decisione {readableValue(learning.baselineDecision)} → {readableValue(learning.adjustedDecision)} · campione {String(learning.sampleSize ?? 0)}/{String(learning.minimumSampleSize ?? "?")} · win rate {learning.winRatePct == null ? "n/d" : `${String(learning.winRatePct)}%`}
                        {" · "}punteggio {learning.baselineScore == null ? "n/d" : String(learning.baselineScore)} → {learning.adjustedScore == null ? "n/d" : String(learning.adjustedScore)}
                      </p>
                      <p className="mt-1 text-[11px] text-muted-foreground">
                        BERTO 1 DEMO: {String(nativeLearning?.closedTrades ?? 0)} chiusi ({nativeStrategies}) · BERTO 2–8 PAPER: {String(paperLearning?.closedTrades ?? 0)} chiusi ({paperStrategies})
                        {typeof learning.lastClosedAt === "string" ? ` · ultimo ${formatTimestamp(learning.lastClosedAt)}` : ""}
                      </p>
                      {typeof learning.note === "string" && <p className="mt-1 text-[11px] text-muted-foreground">{learning.note}</p>}
                    </div>
                  )}
                  {typeof (persisted?.updated_at ?? persisted?.updatedAt) === "string" && (
                    <p className="mt-1 text-[11px] text-muted-foreground">Aggiornato: {formatTimestamp(persisted?.updated_at ?? persisted?.updatedAt)}.</p>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {portfolios.length > 0 && (
        <div className="mt-4">
          <h3 className="eyebrow mb-2">Portafogli virtuali</h3>
          <div className="overflow-x-auto rounded-md border border-border">
            <table className="w-full min-w-[540px] text-left text-xs" aria-label="Saldi dei portafogli virtuali, non metriche di performance">
              <thead className="bg-secondary/45 text-muted-foreground"><tr><th className="px-3 py-2">Strategia</th><th className="px-3 py-2">Simbolo</th><th className="px-3 py-2">Stato</th><th className="px-3 py-2">Liquidità virtuale</th><th className="px-3 py-2">P&L realizzato</th><th className="px-3 py-2">P&L non realizzato</th></tr></thead>
              <tbody>
                {portfolios.map((portfolio, index) => (
                  <tr key={`${String(portfolio.strategy_id ?? portfolio.strategyId ?? index)}-${String(portfolio.symbol ?? index)}`} className="border-t border-border">
                    <td className="px-3 py-2">{readableValue(portfolio.strategy_id ?? portfolio.strategyId)}</td>
                    <td className="px-3 py-2">{readableValue(portfolio.symbol)}</td>
                    <td className="px-3 py-2">{readableValue(portfolio.state)}</td>
                    <td className="px-3 py-2 mono">{formatMoneyValue(portfolio.cash)}</td>
                    <td className="px-3 py-2 mono">{formatMoneyValue(portfolio.realized_pnl)}</td>
                    <td className="px-3 py-2 mono">{formatMoneyValue(portfolio.unrealized_pnl)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="mt-2 text-[11px] text-muted-foreground">Saldi di simulazione; non sono rendimenti verificati. Le metriche di performance restano nascoste finché non sono restituiti trade reali chiusi.</p>
        </div>
      )}
    </section>
  );
}

const money = (value: number) =>
  new Intl.NumberFormat("it-IT", {
    style: "currency",
    currency: "EUR",
    maximumFractionDigits: 2,
  }).format(value);

const number = (value: number | null, suffix = "") =>
  value === null
    ? "—"
    : `${new Intl.NumberFormat("it-IT", { maximumFractionDigits: 2 }).format(value)}${suffix}`;

function StrategyCard({
  strategyId,
  title,
  subtitle,
  status,
  tone,
  metrics,
  description,
  demoStatus,
  demoStatusLoading,
  demoStatusMissing,
  entitlement,
}: {
  strategyId: StrategyId;
  title: string;
  subtitle: string;
  status: string;
  tone: "positive" | "amber";
  metrics?: Metrics;
  description: ReactNode;
  demoStatus?: DemoStrategyStatus;
  demoStatusLoading: boolean;
  demoStatusMissing: boolean;
  entitlement?: Entitlement;
}) {
  return (
    <section className="rounded-xl border border-border bg-card/70 p-5">
      <div className="mb-4 flex items-start justify-between gap-3">
        <div>
          <p className="eyebrow mb-2">{subtitle}</p>
          <h2 className="display text-2xl font-bold text-foreground">
            {title}
          </h2>
        </div>
        <Badge tone={tone}>{status}</Badge>
      </div>
      <p className="mb-4 text-xs leading-relaxed text-muted-foreground">
        {description}
      </p>
      <div className="mb-4 rounded-md border border-border bg-secondary/25 p-3" aria-live="polite" data-testid={`status-demo-strategy-${strategyId}`}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="eyebrow">Stato simulazione interna</p>
          <Badge tone={demoStatus?.state === "READY" ? "positive" : "amber"}>
            {demoStatusLoading ? "CARICAMENTO" : demoStatus?.state ?? "NON DISPONIBILE"}
          </Badge>
        </div>
        <p className="mt-2 text-xs leading-relaxed text-muted-foreground">
          {demoStatusLoading ? "Verifica in corso…" : demoStatus ? demoStatus.reason || (demoStatus.demoEnabled ? "Permesso DEMO attivo." : "Permesso DEMO disattivato.") : demoStatusMissing ? "Questa strategia non è inclusa nella risposta dello stato DEMO." : "Stato strategia non disponibile."}
        </p>
        <p className="mt-2 text-[11px] text-muted-foreground">
          {entitlement ? `Permesso account: DEMO ${entitlement.demoEnabled ? "abilitato" : "disabilitato"}.` : "Permesso account non disponibile."} LIVE disabilitato.
        </p>
      </div>
      {metrics && metrics.closedTrades > 0 ? <div className="grid grid-cols-2 gap-2">
        <div className="rounded-md bg-secondary/45 p-3">
          <WalletCards size={14} className="mb-2 text-primary" />
          <p className="eyebrow">Capitale virtuale</p>
          <p className="mono mt-1 text-sm text-foreground">
            {money(metrics.finalCapital)}
          </p>
        </div>
        <div className="rounded-md bg-secondary/45 p-3">
          <TrendingUp size={14} className="mb-2 text-accent" />
          <p className="eyebrow">Rendimento netto</p>
          <p className="mono mt-1 text-sm text-foreground">
            {number(metrics.netReturnPct, "%")}
          </p>
        </div>
        <div className="rounded-md bg-secondary/45 p-3">
          <Target size={14} className="mb-2 text-primary" />
          <p className="eyebrow">Trade chiusi</p>
          <p className="mono mt-1 text-sm text-foreground">
            {metrics.closedTrades}
          </p>
        </div>
        <div className="rounded-md bg-secondary/45 p-3">
          <TrendingDown size={14} className="mb-2 text-destructive" />
          <p className="eyebrow">Max drawdown</p>
          <p className="mono mt-1 text-sm text-foreground">
            {number(metrics.maxDrawdownPct, "%")}
          </p>
        </div>
      </div> : <p className="rounded-md bg-secondary/25 p-3 text-xs text-muted-foreground">Evidenza ancora insufficiente: nessun trade chiuso restituito per questa strategia. Le metriche non sono mostrate.</p>}
    </section>
  );
}

export function StrategyComparisonPage() {
  const { t } = useI18n();
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string>();
  const [demoStatus, setDemoStatus] = useState<DemoStatus>();
  const [demoStatusLoading, setDemoStatusLoading] = useState(true);
  const [demoStatusError, setDemoStatusError] = useState<string>();
  const [entitlements, setEntitlements] = useState<Entitlement[]>();
  const [entitlementsError, setEntitlementsError] = useState<string>();
  const [isAdmin, setIsAdmin] = useState(false);
  const [adminUserId, setAdminUserId] = useState("");
  const [adminLoadedUserId, setAdminLoadedUserId] = useState<string>();
  const [adminEntitlements, setAdminEntitlements] = useState<AdminEntitlement[]>();
  const [adminLoading, setAdminLoading] = useState(false);
  const [adminError, setAdminError] = useState<string>();
  const [adminMessage, setAdminMessage] = useState<string>();
  const [savingStrategy, setSavingStrategy] = useState<string>();
  const adminRequestId = useRef(0);
  const comparisonRequestId = useRef(0);
  const [visibleRules, setVisibleRules] = useState<"berto" | "five-brains">(
    "berto",
  );

  const loadDemoStatus = async () => {
    setDemoStatusLoading(true);
    try {
      const response = await fetch("/api/strategy-demo/status", { credentials: "include" });
      if (!response.ok) {
        if (response.status === 401 || response.status === 403) throw new Error("Non autorizzato: accedi per visualizzare lo stato DEMO.");
        throw new Error("Stato DEMO non disponibile.");
      }
      const data = (await response.json()) as DemoStatus;
      if (data.mode !== "DEMO" || data.liveEnabled !== false || typeof data.broker?.connected !== "boolean" || !Array.isArray(data.strategies) || data.strategies.some((item) => !item || typeof item.strategyId !== "string" || typeof item.demoEnabled !== "boolean" || !["WAIT", "READY", "DISABLED"].includes(item.state) || typeof item.reason !== "string")) {
        throw new Error("Risposta dello stato DEMO incompleta o non valida.");
      }
      setDemoStatus(data);
      setDemoStatusError(undefined);
    } catch (value) {
      setDemoStatus(undefined);
      setDemoStatusError(value instanceof Error ? value.message : "Errore caricamento stato DEMO.");
    } finally {
      setDemoStatusLoading(false);
    }
  };

  const loadEntitlements = async () => {
    try {
      const response = await fetch("/api/strategy-entitlements", { credentials: "include" });
      if (!response.ok) {
        if (response.status === 401 || response.status === 403) throw new Error("Non autorizzato: accedi per verificare i permessi strategia.");
        throw new Error("Permessi strategia non disponibili.");
      }
      const data = (await response.json()) as { strategies?: Entitlement[]; isAdmin?: boolean };
      if (!Array.isArray(data.strategies) || typeof data.isAdmin !== "boolean" || data.strategies.some((item) => !item || typeof item.strategyId !== "string" || typeof item.demoEnabled !== "boolean" || item.liveEnabled !== false)) {
        throw new Error("Risposta dei permessi incompleta o non valida.");
      }
      setEntitlements(data.strategies);
      setIsAdmin(data.isAdmin);
      setEntitlementsError(undefined);
    } catch (value) {
      setEntitlements(undefined);
      setIsAdmin(false);
      setEntitlementsError(value instanceof Error ? value.message : "Errore caricamento permessi strategia.");
    }
  };

  const load = async () => {
    const requestId = ++comparisonRequestId.current;
    setLoading(true);
    setSnapshot(undefined);
    try {
      const response = await fetch("/api/strategy-comparison", {
        credentials: "include",
      });
      if (requestId !== comparisonRequestId.current) return;
      if (!response.ok) {
        if (response.status === 401) throw new Error("Accedi per visualizzare il confronto strategie.");
        if (response.status === 403) throw new Error("Accesso non disponibile: è necessario almeno un permesso DEMO per una strategia.");
        throw new Error("Laboratorio strategie non disponibile.");
      }
      const data = (await response.json()) as Snapshot;
      if (requestId !== comparisonRequestId.current) return;
      if (
        !data.strategies ||
        !data.access ||
        typeof data.access.FIVE_BRAINS_STRATEGY !== "boolean" ||
        typeof data.access.BERTO_GOLDEN_SETUP !== "boolean" ||
        (data.measurementAudit !== undefined && (
          data.access.BERTO_GOLDEN_SETUP !== true ||
          data.measurementAudit.strategyId !== "BERTO_GOLDEN_SETUP" ||
          !Number.isSafeInteger(data.measurementAudit.includedVerifiedBertoRows) ||
          data.measurementAudit.includedVerifiedBertoRows < 0 ||
          !Array.isArray(data.measurementAudit.excludedBertoRows) ||
          data.measurementAudit.excludedBertoRows.some((row) =>
            row.strategyId !== "BERTO_GOLDEN_SETUP"
            || typeof row.externalTradeId !== "string"
            || typeof row.reason !== "string"
            || !["comparison", "demo"].includes(row.source),
          )
        )) ||
        !strategyIds.some((strategyId) => data.access[strategyId])
      ) {
        throw new Error("Risposta del confronto incompleta o con audit non autorizzato.");
      }
      setSnapshot(data);
      setError(undefined);
    } catch (value) {
      if (requestId !== comparisonRequestId.current) return;
      setSnapshot(undefined);
      setError(
        value instanceof Error
          ? value.message
          : "Errore caricamento confronto.",
      );
    } finally {
      if (requestId === comparisonRequestId.current) setLoading(false);
    }
  };

  useEffect(() => {
    void load();
    void loadDemoStatus();
    void loadEntitlements();
    const pollTimer = window.setInterval(() => {
      if (document.visibilityState === "visible") void loadDemoStatus();
    }, 30_000);
    return () => window.clearInterval(pollTimer);
  }, []);

  const fetchAdminEntitlements = async (userId = adminUserId): Promise<boolean> => {
    const target = userId.trim();
    if (!target) {
      setAdminError("Inserisci il Clerk user ID da verificare.");
      return false;
    }
    const requestId = ++adminRequestId.current;
    setAdminLoading(true);
    setAdminError(undefined);
    setAdminMessage(undefined);
    try {
      const response = await fetch(`/api/admin/strategy-entitlements?userId=${encodeURIComponent(target)}`, { credentials: "include" });
      if (requestId !== adminRequestId.current) return false;
      if (!response.ok) {
        if (response.status === 401 || response.status === 403) throw new Error("Non autorizzato: solo un amministratore può gestire i permessi.");
        throw new Error("Permessi dell'utente non disponibili.");
      }
      const data = (await response.json()) as { userId?: string; strategies?: AdminEntitlement[] };
      if (requestId !== adminRequestId.current) return false;
      if (data.userId !== target || !Array.isArray(data.strategies) || data.strategies.some((item) => !item || typeof item.strategyId !== "string" || typeof item.demoEnabled !== "boolean")) throw new Error("Risposta permessi incompleta o non valida.");
      setAdminEntitlements(data.strategies);
      setAdminLoadedUserId(target);
      return true;
    } catch (value) {
      if (requestId !== adminRequestId.current) return false;
      setAdminEntitlements(undefined);
      setAdminLoadedUserId(undefined);
      setAdminError(value instanceof Error ? value.message : "Errore caricamento permessi utente.");
      return false;
    } finally {
      if (requestId === adminRequestId.current) setAdminLoading(false);
    }
  };

  const updateAdminEntitlement = async (strategyId: string, enabled: boolean) => {
    const target = adminLoadedUserId;
    if (!target) return;
    const requestId = adminRequestId.current;
    setSavingStrategy(strategyId);
    setAdminError(undefined);
    setAdminMessage(undefined);
    try {
      const response = await fetch(`/api/admin/strategy-entitlements/${encodeURIComponent(strategyId)}`, {
        method: "PUT",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId: target, enabled }),
      });
      if (!response.ok) {
        if (response.status === 401 || response.status === 403) throw new Error("Non autorizzato: la modifica è stata rifiutata.");
        throw new Error("Modifica del permesso non riuscita.");
      }
      if (requestId === adminRequestId.current) {
        const refreshed = await fetchAdminEntitlements(target);
        if (refreshed) setAdminMessage("Permesso aggiornato e verificato con i dati restituiti dal server.");
      }
      await Promise.all([loadEntitlements(), loadDemoStatus(), load()]);
    } catch (value) {
      if (requestId === adminRequestId.current) setAdminError(value instanceof Error ? value.message : "Errore aggiornamento permesso.");
    } finally {
      setSavingStrategy(undefined);
    }
  };

  const access = snapshot?.access;
  const ai = access?.FIVE_BRAINS_STRATEGY ? snapshot?.strategies.FIVE_BRAINS_STRATEGY : undefined;
  const berto = access?.BERTO_GOLDEN_SETUP ? snapshot?.strategies.BERTO_GOLDEN_SETUP : undefined;
  const demoCycle = isRecord(demoStatus?.cycle) ? demoStatus.cycle : undefined;
  const latestDemoCycle = isRecord(demoCycle?.latestCycle) ? demoCycle.latestCycle : undefined;
  const cycleStrategies = Array.isArray(latestDemoCycle?.strategies)
    ? latestDemoCycle.strategies.filter(isRecord)
    : [];
  const fiveBrainsCycleResult = cycleStrategies.find((item) => item.strategyId === "FIVE_BRAINS_STRATEGY");
  const fiveBrainsResult = isRecord(fiveBrainsCycleResult?.result) ? fiveBrainsCycleResult.result : undefined;
  const fiveBrainsProposal = isRecord(fiveBrainsResult?.proposal) ? fiveBrainsResult.proposal : undefined;
  const fiveBrainsLearning = isRecord(fiveBrainsResult?.bertoLearning) ? fiveBrainsResult.bertoLearning : undefined;
  const fiveBrainsPaper = isRecord(fiveBrainsResult?.paper) ? fiveBrainsResult.paper : undefined;
  const fiveBrainsPaperPosition = isRecord(fiveBrainsPaper?.position) ? fiveBrainsPaper.position : undefined;
  const fiveBrainsSources = isRecord(fiveBrainsLearning?.sourceSummary) ? fiveBrainsLearning.sourceSummary : undefined;
  const fiveBrainsNativeSource = isRecord(fiveBrainsSources?.BERTO_1_DEMO) ? fiveBrainsSources.BERTO_1_DEMO : undefined;
  const fiveBrainsPaperSource = isRecord(fiveBrainsSources?.BERTO_2_8_PAPER) ? fiveBrainsSources.BERTO_2_8_PAPER : undefined;
  const fiveBrainsForGrid = {
    state: typeof fiveBrainsCycleResult?.state === "string" ? fiveBrainsCycleResult.state : "WAIT_DATA",
    reason: typeof fiveBrainsCycleResult?.reason === "string" ? fiveBrainsCycleResult.reason : undefined,
    cycleAt: typeof latestDemoCycle?.cycleAt === "string" ? latestDemoCycle.cycleAt : undefined,
    symbol: typeof latestDemoCycle?.symbol === "string" ? latestDemoCycle.symbol : undefined,
    decision: typeof fiveBrainsProposal?.decision === "string" ? fiveBrainsProposal.decision : undefined,
    score: typeof fiveBrainsProposal?.finalScore === "number" ? fiveBrainsProposal.finalScore : null,
    baselineDecision: typeof fiveBrainsLearning?.baselineDecision === "string" ? fiveBrainsLearning.baselineDecision : undefined,
    baselineScore: typeof fiveBrainsLearning?.baselineScore === "number" ? fiveBrainsLearning.baselineScore : null,
    learningApplied: fiveBrainsLearning?.applied === true,
    sampleSize: typeof fiveBrainsLearning?.sampleSize === "number" ? fiveBrainsLearning.sampleSize : null,
    minimumSampleSize: typeof fiveBrainsLearning?.minimumSampleSize === "number" ? fiveBrainsLearning.minimumSampleSize : null,
    winRatePct: typeof fiveBrainsLearning?.winRatePct === "number" ? fiveBrainsLearning.winRatePct : null,
    berto1Closed: typeof fiveBrainsNativeSource?.closedTrades === "number" ? fiveBrainsNativeSource.closedTrades : null,
    berto2to8Closed: typeof fiveBrainsPaperSource?.closedTrades === "number" ? fiveBrainsPaperSource.closedTrades : null,
    paper: fiveBrainsPaper ? {
      phase: typeof fiveBrainsPaper.phase === "string" ? fiveBrainsPaper.phase : "WAIT_DATA",
      reason: typeof fiveBrainsPaper.reason === "string" ? fiveBrainsPaper.reason : undefined,
      initialCapital: typeof fiveBrainsPaper.initialCapital === "number" ? fiveBrainsPaper.initialCapital : null,
      currency: typeof fiveBrainsPaper.currency === "string" ? fiveBrainsPaper.currency : null,
      balance: typeof fiveBrainsPaper.balance === "number" ? fiveBrainsPaper.balance : null,
      equity: typeof fiveBrainsPaper.equity === "number" ? fiveBrainsPaper.equity : null,
      openPnl: typeof fiveBrainsPaper.openPnl === "number" ? fiveBrainsPaper.openPnl : null,
      netProfit: typeof fiveBrainsPaper.netProfit === "number" ? fiveBrainsPaper.netProfit : null,
      netReturnPct: typeof fiveBrainsPaper.netReturnPct === "number" ? fiveBrainsPaper.netReturnPct : null,
      maxDrawdownPct: typeof fiveBrainsPaper.maxDrawdownPct === "number" ? fiveBrainsPaper.maxDrawdownPct : null,
      closedTrades: typeof fiveBrainsPaper.closedTrades === "number" ? fiveBrainsPaper.closedTrades : null,
      winRatePct: typeof fiveBrainsPaper.winRatePct === "number" ? fiveBrainsPaper.winRatePct : null,
      riskAtStop: typeof fiveBrainsPaper.riskAtStop === "number" ? fiveBrainsPaper.riskAtStop : null,
      lastCycleAt: typeof fiveBrainsPaper.lastCycleAt === "string" ? fiveBrainsPaper.lastCycleAt : null,
      position: fiveBrainsPaperPosition ? {
        side: (fiveBrainsPaperPosition.side === "buy" ? fiveBrainsPaperPosition.side
          : fiveBrainsPaperPosition.side === "sell" ? fiveBrainsPaperPosition.side : undefined) as "buy" | "sell" | undefined,
        entry: typeof fiveBrainsPaperPosition.entry === "number" ? fiveBrainsPaperPosition.entry : null,
        stop: typeof fiveBrainsPaperPosition.stop === "number" ? fiveBrainsPaperPosition.stop : null,
        volume: typeof fiveBrainsPaperPosition.volume === "number" ? fiveBrainsPaperPosition.volume : null,
        riskAmount: typeof fiveBrainsPaperPosition.riskAmount === "number" ? fiveBrainsPaperPosition.riskAmount : null,
        openPnl: typeof fiveBrainsPaperPosition.openPnl === "number" ? fiveBrainsPaperPosition.openPnl : null,
      } : null,
    } : undefined,
  };
  const aiHasEvidence = Boolean(ai && ai.closedTrades > 0);
  const bertoHasEvidence = Boolean(berto && berto.closedTrades > 0);
  const rules = access?.BERTO_GOLDEN_SETUP ? snapshot?.bertoRules : undefined;
  const canShowFiveBrainsRules = Boolean(access?.FIVE_BRAINS_STRATEGY);
  const canShowBertoRules = Boolean(access?.BERTO_GOLDEN_SETUP && rules);
  const displayedRules = visibleRules === "berto" && canShowBertoRules
    ? "berto"
    : canShowFiveBrainsRules
      ? "five-brains"
      : "berto";
  const rows: Array<[string, string, string]> = aiHasEvidence && bertoHasEvidence ? [
    [
      "Capitale iniziale",
      money(ai!.initialCapital),
      money(berto!.initialCapital),
    ],
    ["Capitale finale", money(ai!.finalCapital), money(berto!.finalCapital)],
    [
      "Rendimento netto",
      number(ai!.netReturnPct, "%"),
      number(berto!.netReturnPct, "%"),
    ],
    ["Win rate", number(ai!.winRatePct, "%"), number(berto!.winRatePct, "%")],
    ["Profit factor", number(ai!.profitFactor), number(berto!.profitFactor)],
    [
      "Expectancy",
      number(ai!.expectancyR, " R"),
      number(berto!.expectancyR, " R"),
    ],
    [
      "Max drawdown",
      number(ai!.maxDrawdownPct, "%"),
      number(berto!.maxDrawdownPct, "%"),
    ],
    ["Trade chiusi", String(ai!.closedTrades), String(berto!.closedTrades)],
    ["Costi + slippage", money(ai!.totalCosts), money(berto!.totalCosts)],
  ] : [];

  return (
    <div className="content-wrap">
      <PageHeader
        eyebrow={t("lab.eyebrow")}
        title={t("lab.title")}
        subtitle={t("lab.sub")}
        action={
          <button
            onClick={() => { void load(); void loadDemoStatus(); void loadEntitlements(); }}
            disabled={loading}
            data-testid="button-refresh-strategy-comparison"
            className="inline-flex items-center gap-2 rounded-md border border-border px-3 py-2 text-xs font-semibold text-muted-foreground"
          >
            <RefreshCw size={14} className={loading ? "animate-spin" : ""} />
            Aggiorna
          </button>
        }
      />

      {error && (
        <div className="mb-4">
          <Notice tone="negative">
            <span>{error}</span>
          </Notice>
        </div>
      )}
      {snapshot?.persistence?.status === "degraded" && (
        <div className="mb-4">
          <Notice tone="negative">
            <span>
              <strong>Registro confronto non disponibile.</strong>{" "}
              {snapshot.persistence.message}
            </span>
          </Notice>
        </div>
      )}
      {demoStatusError && <div className="my-4"><Notice tone="negative"><span>{demoStatusError}</span></Notice></div>}
      {entitlementsError && <div className="my-4"><Notice tone="negative"><span>{entitlementsError}</span></Notice></div>}
      <BertoSimulationsPanel fiveBrains={fiveBrainsForGrid} />
      <details className="my-5 rounded-lg border border-border bg-card/60 px-4 py-3" data-testid="disclosure-lab-explanations">
        <summary className="cursor-pointer text-sm font-semibold text-foreground">{t("lab.more")}</summary>
        <div className="mt-3">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-primary/30 bg-primary/5 p-3" data-testid="banner-laboratory">
        <span className="flex flex-wrap items-center gap-2 text-xs font-semibold text-foreground"><Badge tone="amber">{t("lab.title")}</Badge>{t("lab.banner")}</span>
        <span className="flex flex-wrap items-center gap-2">
          <InfoButton title={t("lab.infoTitle")} testId="button-info-laboratory"><p>{t("lab.info")}</p></InfoButton>
          <Link href="/axi-demo" className="rounded-md border border-border px-3 py-1.5 text-xs font-semibold text-foreground no-underline hover:border-primary/50" data-testid="link-lab-to-axi">{t("lab.toAxi")}</Link>
        </span>
      </div>
      <div className="mb-4 flex flex-wrap items-center gap-2" data-testid="lab-tools">
        <span className="eyebrow">{t("lab.tools")}</span>
        <InfoButton title={t("lab.tools")} testId="button-info-lab-tools"><p>{t("lab.toolsInfo")}</p></InfoButton>
        <Link href="/simulator" className="rounded-md border border-border px-3 py-1.5 text-xs font-semibold text-muted-foreground no-underline hover:text-foreground" data-testid="link-lab-simulator">{t("lab.toolSim")}</Link>
        <Link href="/backtest" className="rounded-md border border-border px-3 py-1.5 text-xs font-semibold text-muted-foreground no-underline hover:text-foreground" data-testid="link-lab-backtest">{t("lab.toolBacktest")}</Link>
        <Link href="/strategy-control" className="rounded-md border border-border px-3 py-1.5 text-xs font-semibold text-muted-foreground no-underline hover:text-foreground" data-testid="link-lab-control">{t("lab.toolControl")}</Link>
      </div>
      <BertoOperationalPanel mode="laboratory" />
      <DemoCyclePanel status={demoStatus} loading={demoStatusLoading} />
        </div>
      </details>
      {snapshot && access && (!access.FIVE_BRAINS_STRATEGY || !access.BERTO_GOLDEN_SETUP) && <div className="mt-3"><Notice tone="amber"><span>Permessi DEMO parziali: sono mostrate solo le strategie autorizzate. I dettagli delle altre strategie sono omessi.</span></Notice></div>}
      {snapshot?.access.BERTO_GOLDEN_SETUP && snapshot.measurementAudit && (
        <details className="my-4 rounded-md border border-border bg-card/60 px-4 py-3" data-testid="disclosure-berto-measurement-audit">
          <summary className="flex cursor-pointer flex-wrap items-center justify-between gap-2 text-xs font-semibold text-foreground">
            <span>Audit misurazioni Berto</span>
            <span className="text-muted-foreground">
              {snapshot.measurementAudit.includedVerifiedBertoRows} verificate · {snapshot.measurementAudit.excludedBertoRows.length} escluse
            </span>
          </summary>
          <div className="mt-3 border-t border-border pt-3">
            <p className="text-xs text-muted-foreground">
              Sono conteggiate solo le chiusure DEMO con prove monetarie verificate in USD.
              Le righe storiche prive di prove non vengono modificate.
            </p>
            {snapshot.measurementAudit.excludedBertoRows.length > 0 ? (
              <ul className="mt-3 space-y-2" aria-label="Righe Berto escluse dalla misurazione">
                {snapshot.measurementAudit.excludedBertoRows.map((row, index) => (
                  <li
                    key={`${row.externalTradeId}-${index}`}
                    className="rounded-md bg-secondary/35 px-3 py-2 text-xs"
                    data-testid={`audit-excluded-berto-${index}`}
                  >
                    <p className="font-medium text-foreground">
                      {row.strategyId === "BERTO_GOLDEN_SETUP" ? "Berto" : "Strategia non disponibile"}
                      {" · "}
                      {row.source === "demo" ? "registro DEMO" : "importazione confronto"}
                    </p>
                    <p className="mt-1 break-all font-mono text-[11px] text-muted-foreground">{row.externalTradeId}</p>
                    <p className="mt-1 text-muted-foreground">{measurementAuditReason(row.reason)}</p>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-3 text-xs text-muted-foreground">Nessuna riga Berto esclusa.</p>
            )}
          </div>
        </details>
      )}

      {snapshot && <div className="my-5 grid gap-4 lg:grid-cols-2">
        {access?.FIVE_BRAINS_STRATEGY && <StrategyCard
          strategyId={strategyIds[0]}
          title="5 Cervelli"
          subtitle="STRATEGIA A · LOGICA AI"
          status="DEMO"
          tone="positive"
          metrics={ai}
          description="Motore tecnico, macro, fondamentale, statistico e Risk Brain con parametri propri. Non usa livelli o conferme Berto."
          demoStatus={demoStatus?.strategies.find((item) => item.strategyId === strategyIds[0])}
          demoStatusLoading={demoStatusLoading}
          demoStatusMissing={!demoStatusLoading && !demoStatusError && !demoStatus?.strategies.some((item) => item.strategyId === strategyIds[0])}
          entitlement={entitlements?.find((item) => item.strategyId === strategyIds[0])}
        />}
        {access?.BERTO_GOLDEN_SETUP && <StrategyCard
          strategyId={strategyIds[1]}
          title="Berto Breakout QQQ v4.50"
          subtitle="STRATEGIA B · REGOLE FISSE"
          status="DEMO"
          tone="amber"
          metrics={berto}
          description="Segnale QQQ e livelli US500 deterministici. Non riceve punteggi, pesi, conferme o veto dai cinque cervelli."
          demoStatus={demoStatus?.strategies.find((item) => item.strategyId === strategyIds[1])}
          demoStatusLoading={demoStatusLoading}
          demoStatusMissing={!demoStatusLoading && !demoStatusError && !demoStatus?.strategies.some((item) => item.strategyId === strategyIds[1])}
          entitlement={entitlements?.find((item) => item.strategyId === strategyIds[1])}
        />}
      </div>}

      {aiHasEvidence && bertoHasEvidence ? <section className="mb-5 panel p-5 md:p-6">
        <SectionLabel
          aside={
            <Badge tone="neutral">
              <FlaskConical size={11} /> STESSA BASE
            </Badge>
          }
        >
          Confronto affiancato
        </SectionLabel>
        <div className="overflow-x-auto rounded-md border border-border">
          <table className="w-full min-w-[620px] text-left text-xs">
            <thead className="bg-secondary/45 text-muted-foreground">
              <tr>
                <th className="px-4 py-3">Metrica</th>
                <th className="px-4 py-3">5 Cervelli</th>
                <th className="px-4 py-3">Berto</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(([metric, left, right]) => (
                <tr key={metric} className="border-t border-border">
                  <td className="px-4 py-3 font-semibold text-foreground">
                    {metric}
                  </td>
                  <td className="px-4 py-3 mono">{left}</td>
                  <td className="px-4 py-3 mono">{right}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="mt-3 text-xs text-muted-foreground">
          Nessun vincitore viene indicato prima di almeno{" "}
          {snapshot?.minimumClosedTradesForReview} trade chiusi per strategia e
          di una verifica fuori campione.
        </p>
      </section> : snapshot && access && (!access.FIVE_BRAINS_STRATEGY || !access.BERTO_GOLDEN_SETUP) ? <div className="mb-5"><Notice tone="teal"><span>Confronto affiancato non disponibile con permessi parziali; le metriche delle strategie non accessibili non vengono mostrate.</span></Notice></div> : snapshot ? <div className="mb-5"><Notice tone="teal"><span>Confronto non ancora supportato da evidenza sufficiente. Le metriche compaiono solo per strategie autorizzate con almeno un trade chiuso; i dati mancanti non vengono sostituiti con zeri.</span></Notice></div> : <div className="mb-5"><Notice tone={loading ? "teal" : "negative"}><span>{loading ? "Caricamento metriche reali del confronto…" : "Metriche non disponibili: non vengono mostrati valori di esempio o inventati."}</span></Notice></div>}

      {snapshot && (canShowBertoRules || canShowFiveBrainsRules) && <section
        className="mb-5 panel p-5 md:p-6"
      >
        <InfoButton label="?" title={t("bsp.rules")} testId="button-lab-strategy-rules">
        <fieldset className="mb-5">
          <legend className="eyebrow mb-3">Riepilogo delle regole</legend>
          <div
            className="grid grid-cols-1 gap-2 sm:grid-cols-2"
            aria-label="Strategia di cui leggere le regole"
          >
            {([
              ...(canShowBertoRules ? [["berto", "REGOLE BERTO"] as const] : []),
              ...(canShowFiveBrainsRules ? [["five-brains", "REGOLE 5 CERVELLI"] as const] : []),
            ]).map(([value, label]) => (
              <label key={value} className="relative cursor-pointer">
                <input
                  type="radio"
                  name="visible-strategy-rules"
                  value={value}
                  checked={displayedRules === value}
                  onChange={() => setVisibleRules(value)}
                  aria-controls="strategy-rules-summary"
                  className="peer sr-only"
                />
                <span className="flex min-h-11 items-center justify-center rounded-md border border-border bg-background/45 px-4 py-3 text-center text-xs font-bold tracking-wide text-muted-foreground transition hover:border-primary/60 hover:text-foreground peer-checked:border-primary peer-checked:bg-primary/10 peer-checked:text-primary peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-primary">
                  {label}
                </span>
              </label>
            ))}
          </div>
          <p className="mt-2 text-xs text-muted-foreground">
            La scelta cambia solo questo riepilogo; risultati e modalità
            operative restano invariati.
          </p>
        </fieldset>
        <div id="strategy-rules-summary" aria-live="polite">
          {displayedRules === "berto" && rules ? (
            <>
              <div id="rules-summary-title">
                <SectionLabel
                  aside={<Badge tone="amber">V{rules.version} · SHADOW</Badge>}
                >
                  Regole Berto implementate
                </SectionLabel>
              </div>
              <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
                <Rule
                  icon={<TrendingUp size={15} />}
                  title="Direzione QQQ"
                  text="Candela precedente verde: solo LONG. Rossa: solo SHORT. Doji: nessun trade. Suffissi dai centesimi di Low e High."
                />
                <Rule
                  icon={<ArrowRightLeft size={15} />}
                  title="Anti-clustering"
                  text={`Distanza circolare < ${rules.suffixClusterDistance}: suffisso più basso nei LONG, più alto negli SHORT.`}
                />
                <Rule
                  icon={<Target size={15} />}
                  title="Livelli e breakout"
                  text={`Griglia US500 ogni 100 pt, entro ±${rules.maximumDistanceFromOpenPoints} dall'open. Dopo il primo tocco, ingresso a ±${rules.breakoutPoints}.`}
                />
                <Rule
                  icon={<Clock3 size={15} />}
                  title="Sessione New York"
                  text={`Da ${rules.sessionOpen}; primo minuto scartato. Chiusura ${rules.regularForcedExit}, oppure ${rules.halfDayForcedExit} nelle mezze giornate.`}
                />
                <Rule
                  icon={<ShieldCheck size={15} />}
                  title="Filtri ingresso"
                  text={`Range precedente < ${rules.maximumPreviousRangePct}%. Spread ≤ ${rules.maximumSpreadPoints} pt e inseguimento massimo ${rules.maximumChasePoints} pt.`}
                />
                <Rule
                  icon={<TrendingDown size={15} />}
                  title="Stop iniziale"
                  text={`${rules.initialStopPoints} punti dall'ingresso. Un solo trade per livello e nessuna posizione overnight.`}
                />
                <Rule
                  icon={<TrendingUp size={15} />}
                  title="Trailing M1"
                  text={`Nessun TP fisso. Trailing ${rules.trailingDistancePoints} pt sulle candele M1 chiuse, attivo oltre +${rules.trailingActivationFromLevelPoints} pt dal livello.`}
                />
                <Rule
                  icon={<WalletCards size={15} />}
                  title="Rischio autonomo"
                  text={`${rules.riskPerTradePct}% del saldo Berto per trade; partenza prudente indicata ${rules.prudentStartingRiskPct}%. Size indipendente dai 5 Cervelli.`}
                />
              </div>
            </>
          ) : canShowFiveBrainsRules ? (
            <>
              <div id="rules-summary-title">
                <SectionLabel
                  aside={<Badge tone="teal">SOLO INFORMATIVO</Badge>}
                >
                  Regole 5 Cervelli
                </SectionLabel>
              </div>
              <p className="mb-4 text-xs leading-relaxed text-muted-foreground">
                Il motore riceve segnali tecnici e macro/news con punteggio e
                confidenza; valuta separatamente i dati fondamentali e
                statistici quando disponibili. Questo riepilogo non invia
                segnali né cambia le regole.
              </p>
              <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
                <Rule
                  icon={<TrendingUp size={15} />}
                  title="ANALISI TECNICA"
                  text="Considera il segnale tecnico disponibile su struttura del prezzo, trend, momentum e volatilità. Le conferme multi-timeframe dipendono dai dati del segnale; il Master Decision Engine ne riceve punteggio e confidenza, senza ricalcolare gli indicatori."
                />
                <Rule
                  icon={<WalletCards size={15} />}
                  title="ANALISI FONDAMENTALE"
                  text="Valuta prezzo, utili, crescita, margini, redditività e debito quando presenti. Le metriche assenti non vengono inventate: quelle disponibili sono normalizzate e la copertura determina la confidenza."
                />
                <Rule
                  icon={<Clock3 size={15} />}
                  title="MACRO"
                  text="Il motore usa il segnale aggregato macro/news; eventi ad alto impatto imminenti riducono la size. Shock sistemici e condizioni estreme di volatilità possono attivare i guardrail di sicurezza."
                />
                <Rule
                  icon={<CheckCircle2 size={15} />}
                  title="NEWS"
                  text="Il flusso di verifica considera fonti autorizzate, date e corrispondenze dirette tra notizie. Dati mancanti o degradati, duplicati e notizie in conflitto non sono presentati come conferme certe; al motore arriva il segnale macro/news aggregato."
                />
                <Rule
                  icon={<ShieldCheck size={15} />}
                  title="RISCHIO"
                  text="Controlla perdita giornaliera, drawdown, qualità del feed, connessione broker, spread, slippage e volatilità. Correlazione elevata e Risk Brain riducono la size; i limiti condivisi di rischio per trade, esposizione e numero di posizioni sono verificati nel controllo delle modalità."
                />
              </div>
              <div className="mt-4 rounded-lg border border-border bg-secondary/30 p-4">
                <h3 className="display mb-2 text-base font-bold text-foreground">
                  Come nasce la decisione
                </h3>
                <p className="text-xs leading-relaxed text-muted-foreground">
                  Le analisi restano separate: il Master Decision Engine combina
                  i punteggi disponibili di tecnica, macro/news, fondamentale e
                  statistica con pesi diversi per orizzonte. Se un segnale
                  opzionale manca, rinormalizza i pesi degli altri invece di
                  bloccare automaticamente l’operazione. I guardrail di rischio
                  possono ridurre punteggio e size oppure imporre NO_TRADE;
                  senza punteggi disponibili la decisione è WAIT. Il contesto
                  istituzionale resta SHADOW e non influisce sulla decisione.
                  Operatività solo PAPER/SHADOW: LIVE disabilitato.
                </p>
              </div>
            </>
          ) : <p className="text-xs text-muted-foreground">Regole non disponibili per le strategie autorizzate.</p>}
        </div>
        </InfoButton>
      </section>}

      {isAdmin && (
        <section className="my-5 panel p-5 md:p-6" aria-labelledby="admin-entitlements-title">
          <SectionLabel aside={<Badge tone="amber">AMMINISTRAZIONE</Badge>}>
            <span id="admin-entitlements-title">Permessi DEMO per utente</span>
          </SectionLabel>
          <form className="mb-4 flex flex-col gap-3 sm:flex-row" onSubmit={(event) => { event.preventDefault(); void fetchAdminEntitlements(); }}>
            <label className="flex-1 text-xs font-semibold text-muted-foreground" htmlFor="admin-clerk-user-id">
              Clerk user ID
              <input id="admin-clerk-user-id" data-testid="input-admin-clerk-user-id" value={adminUserId} onChange={(event) => { adminRequestId.current += 1; setAdminLoading(false); setAdminUserId(event.target.value); setAdminEntitlements(undefined); setAdminLoadedUserId(undefined); setAdminMessage(undefined); setAdminError(undefined); }} autoComplete="off" className="mt-1 min-h-10 w-full rounded-md border border-border bg-background px-3 text-sm text-foreground" />
            </label>
            <button type="submit" data-testid="button-fetch-user-entitlements" disabled={adminLoading} className="self-end rounded-md border border-border px-4 py-2.5 text-xs font-semibold text-foreground disabled:opacity-50">
              {adminLoading ? "Caricamento…" : "Carica permessi"}
            </button>
          </form>
          {adminError && <div className="mb-3"><Notice tone="negative"><span>{adminError}</span></Notice></div>}
          {adminMessage && <div className="mb-3"><Notice tone="teal"><span>{adminMessage}</span></Notice></div>}
          {adminEntitlements && <div className="space-y-3">
            {strategyIds.map((strategyId) => {
              const current = adminEntitlements.find((item) => item.strategyId === strategyId);
              return <div key={strategyId} className="flex flex-col justify-between gap-3 rounded-md border border-border bg-secondary/25 p-3 sm:flex-row sm:items-center">
                <div><p className="text-xs font-bold text-foreground">{strategyId}</p><p className="mt-1 text-[11px] text-muted-foreground">Permesso DEMO: {current ? current.demoEnabled ? "abilitato" : "disabilitato" : "dato non restituito"}. LIVE sempre disabilitato.</p></div>
                <button type="button" data-testid={`button-toggle-entitlement-${strategyId}`} disabled={!current || savingStrategy === strategyId || adminLoading} aria-pressed={current?.demoEnabled ?? false} onClick={() => current && void updateAdminEntitlement(strategyId, !current.demoEnabled)} className="rounded-md border border-border px-3 py-2 text-xs font-semibold text-foreground disabled:cursor-not-allowed disabled:opacity-50">
                  {savingStrategy === strategyId ? "Salvataggio…" : current?.demoEnabled ? "Disabilita DEMO" : "Abilita DEMO"}
                </button>
              </div>;
            })}
            <button type="button" data-testid="button-refresh-admin-entitlements" onClick={() => void fetchAdminEntitlements()} disabled={adminLoading} className="inline-flex items-center gap-2 rounded-md border border-border px-3 py-2 text-xs font-semibold text-muted-foreground disabled:opacity-50">
              <RefreshCw size={14} className={adminLoading ? "animate-spin" : ""} /> Aggiorna dal server
            </button>
          </div>}
        </section>
      )}

      <section className="grid gap-4 lg:grid-cols-2">
        <div className="rounded-xl border border-border bg-card/60 p-5">
          <div className="mb-4 flex items-center gap-2">
            <Bot size={17} className="text-primary" />
            <h3 className="display text-lg font-bold">
              Isolamento decisionale
            </h3>
          </div>
          <Check text="I cinque cervelli non vedono livelli, trade o risultati Berto." />
          <Check text="Berto non usa punteggi, confidenza, pesi o Risk Brain AI." />
          <Check text="I portafogli virtuali partono dallo stesso capitale." />
          <Check text="Ogni operazione conserva strategyId, costi e slippage propri." />
        </div>
        <div className="rounded-xl border border-border bg-card/60 p-5">
          <div className="mb-4 flex items-center gap-2">
            <ShieldCheck size={17} className="text-accent" />
            <h3 className="display text-lg font-bold">Barriere operative</h3>
          </div>
          <Check text="Modalità SHADOW e executionEnabled=false hardcoded." />
          <Check text="Nessuna posizione overnight: uscita temporale obbligatoria." />
          <Check text="Il confronto osserva i risultati ma non seleziona automaticamente il LIVE." />
          <Check text="Dati insufficienti restano indicati come tali, senza valori inventati." />
        </div>
      </section>
    </div>
  );
}

function Rule({
  icon,
  title,
  text,
}: {
  icon: ReactNode;
  title: string;
  text: string;
}) {
  return (
    <div className="rounded-lg border border-border bg-background/35 p-4">
      <div className="mb-2 flex items-center gap-2 text-primary">
        {icon}
        <strong className="text-xs text-foreground">{title}</strong>
      </div>
      <p className="text-[11px] leading-relaxed text-muted-foreground">
        {text}
      </p>
    </div>
  );
}

function Check({ text }: { text: string }) {
  return (
    <div className="mb-2 flex items-start gap-2 text-xs leading-relaxed text-muted-foreground">
      <CheckCircle2 size={14} className="mt-0.5 shrink-0 text-accent" />
      <span>{text}</span>
    </div>
  );
}
