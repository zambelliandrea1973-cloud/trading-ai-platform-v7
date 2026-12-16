import { InfoButton } from "./info-button";
import { useI18n } from "@/lib/i18n";

type Stats = { rule: string; train: number; test: number; testMeanR: number | null; eligible: boolean };
type SymbolReport = { phase: string; profile: string; riskMultiplier: number; entryBlocked: boolean;
  alternativesClosed: number; alternativesOpen: number;
  lastBatchReviewAt: string | null; reviewBatchCount: number;
  exploration?: { selectedAt: string; sourceObservations: number; sourceMeanR: number | null;
    scores: { profile: string; observations: number; meanR: number | null; score: number }[] } | null;
  rules: Stats[]; profiles: Stats[]; combination: { rule: string; weight: number }[] };
type Report = { lastCheckedAt: string | null; minimumSample: number; minimumTraining: number; minimumTest: number;
  minimumDays: number; batchSize: number;
  excluded: number; truncated: boolean;
  sources: { strategyId: string; symbol: string; observations: number }[];
  symbols: Record<string, SymbolReport>;
  effectiveParams: Record<string, { zThreshold: number; maxH4SlopeAtr: number; maxVolatilityRatio: number; riskPercent: number }>;
  changes: { at: string; symbol: string; from: string; to: string; reason: string }[];
};
const names: Record<string, string> = { BERTO_GOLDEN_SETUP: "BERTO 1", BERTO_VARIANT_2: "BERTO 2",
  BERTO_DAX_0910: "BERTO 3", BERTO_FADE_QQQ: "BERTO 4", BERTO_GBPUSD_ASIA: "BERTO 5",
  BERTO_NASDAQ_ASIA: "BERTO 6", BERTO_STRADDLE_QQQ: "BERTO 7", BERTO_USDJPY_ASIA: "BERTO 8", BERTO_VARIANT_10: "BERTO 10" };
const ruleLabel = (id: string) => {
  const [strategy, method] = id.split(":");
  return `${names[strategy] ?? strategy}${method ? ` · ${method}` : ""}`;
};
export function Andrea9LearningInfo({ diagnostics }: { diagnostics?: Record<string, unknown> }) {
  const { t, locale } = useI18n();
  const raw = diagnostics?.adaptiveLearning;
  // The server deliberately keeps the large private laboratory out of this polling response.
  const report = raw && typeof raw === "object" && "symbols" in raw && "sources" in raw ? raw as Report : null;
  const date = (s: string | null) => s ? new Date(s).toLocaleString(locale === "it" ? "it-IT" : "en-GB", { timeZone: "Europe/Rome" }) : "—";
  const num = (n: number) => n.toLocaleString(locale === "it" ? "it-IT" : "en-GB", { maximumFractionDigits: 3 });
  return <InfoButton title={t("a9.learning.title")} label={t("info.label")} testId="button-info-andrea9-learning">
    <div className="space-y-3" data-testid="andrea9-learning-report">
      <p>{t("a9.learning.explanation")}</p>
      {!report ? <p className="text-amber">{t("a9.learning.unavailable")}</p> : <>
        <p><strong>{t("a9.learning.checked")}:</strong> <span>{date(report.lastCheckedAt)}</span></p>
        <p>{t("a9.learning.minimum")}: <span>{report.minimumSample}</span> {t("a9.learning.closedPerStrategy")}
          {" · "}{t("a9.learning.validationSplit")} <span>{report.minimumTraining}</span> / <span>{report.minimumTest}</span>
          {" · "}<span>{report.minimumDays}</span> {t("a9.learning.days")}</p>
        {report.truncated && <p className="text-amber">{t("a9.learning.truncated")}</p>}
        <div><strong>{t("a9.learning.sources")}:</strong>
          {report.sources.map(s => <p key={s.strategyId}><span>{ruleLabel(s.strategyId)}</span>
            {" · "}<span>{s.symbol}</span>{" · "}<span>{s.observations}</span> {t("a9.learning.groups")}</p>)}
        </div>
        {Object.entries(report.symbols).map(([symbol, s]) => <section key={symbol} className="space-y-1 rounded border border-border p-2">
          <p className="font-semibold"><span>{symbol === "NASDAQ" ? "US100" : symbol}</span>{" · "}
            <span>{t(s.entryBlocked ? "a9.learning.lossBlocked" : s.phase === "VALIDATED" ? "a9.learning.validated"
              : s.phase === "EXPLORING" ? "a9.learning.exploring" : "a9.learning.collecting")}</span></p>
          {s.entryBlocked && <p className="text-amber">{t("a9.learning.lossExplanation")}</p>}
          {s.phase === "EXPLORING" && <p className="text-amber">{t("a9.learning.exploringInfo")}</p>}
          {s.lastBatchReviewAt && <>
            <p>{t("a9.learning.lastReview")}: <span>{date(s.lastBatchReviewAt)}</span></p>
            <p>{t("a9.learning.batchProgress")}: <span>{s.reviewBatchCount}</span> / <span>{report.batchSize}</span></p>
          </>}
          <p><strong>{t("a9.learning.profile")}:</strong> <span>{t(`a9.learning.profile.${s.profile}` as Parameters<typeof t>[0])}</span>
            {" · "}{t("a9.learning.risk")} <span>×{num(s.riskMultiplier)}</span></p>
          <p><strong>{t("a9.learning.effective")}:</strong>{" Z ≥ "}
            <span>{num(report.effectiveParams[symbol].zThreshold)}</span>{" · H4 ≤ "}
            <span>{num(report.effectiveParams[symbol].maxH4SlopeAtr)}</span>{" · ATR ≤ "}
            <span>{num(report.effectiveParams[symbol].maxVolatilityRatio)}</span>
            {" · "}{t("a9.learning.risk")} <span>{num(report.effectiveParams[symbol].riskPercent)}%</span></p>
          <p><strong>{t("a9.learning.combination")}:</strong> {s.combination.length
            ? s.combination.map(c => `${ruleLabel(c.rule)} ${num(c.weight * 100)}%`).join(" + ")
            : t("a9.learning.noCombination")}</p>
          <p>{t("a9.learning.alternatives")}: <span>{s.alternativesClosed}</span> {t("a9.learning.closed")}
            {" · "}<span>{s.alternativesOpen}</span> {t("a9.learning.open")}</p>
          {s.exploration && <div>
            <p>{t("a9.learning.earlySources")}: <span>{s.exploration.sourceObservations}</span></p>
            {s.exploration.scores.map(row => <p className="text-muted-foreground" key={row.profile}>
              <span>{t(`a9.learning.profile.${row.profile}` as Parameters<typeof t>[0])}</span>
              {": "}<span>{row.observations}</span>{" · "}{t("a9.learning.earlyMean")}{" "}
              <span>{row.meanR == null ? "—" : num(row.meanR)}</span>
            </p>)}
          </div>}
          {[...s.rules, ...s.profiles].map(row => <p className="text-muted-foreground" key={row.rule}>
            <span>{row.rule in names || row.rule.includes(":") ? ruleLabel(row.rule) : t(`a9.learning.profile.${row.rule}` as Parameters<typeof t>[0])}</span>
            {": "}<span>{row.train}</span> / <span>{row.test}</span>
            {" · "}{t("a9.learning.testReturn")} <span>{row.testMeanR == null ? "—" : num(row.testMeanR)}</span>
          </p>)}
        </section>)}
        <p>{t("a9.learning.excluded")}: <span>{report.excluded}</span></p>
        <div><strong>{t("a9.learning.changes")}:</strong>
          {!report.changes.length && <p>{t("a9.learning.noChanges")}</p>}
          {report.changes.map((c, i) => <p key={`${c.at}:${i}`}>
            <span>{date(c.at)}</span>{" · "}<span>{c.symbol}</span>{" · "}<span>{c.from}</span>{" → "}<span>{c.to}</span>
            {" · "}<span>{t(c.reason === "VALIDATED_PROFILE_AND_SOURCE_MIXTURE" ? "a9.learning.changeValidated"
              : c.reason === "EXPLORATORY_PAPER_UPDATE" ? "a9.learning.changeExploratory" : "a9.learning.changeRevoked")}</span>
          </p>)}
        </div>
        <p className="text-muted-foreground">{t("a9.learning.limits")}</p>
      </>}
    </div>
  </InfoButton>;
}
