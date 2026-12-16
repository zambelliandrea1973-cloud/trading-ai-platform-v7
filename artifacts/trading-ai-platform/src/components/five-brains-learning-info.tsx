import { InfoButton } from "./info-button";
import type { ReactNode } from "react";
import { useI18n } from "@/lib/i18n";
import { marketDisplayName } from "./open-position-market";

const record = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : {};
const number = (v: unknown) => typeof v === "number" && Number.isFinite(v) ? v.toFixed(2) : "—";

export function FiveBrainsLearningInfo({ runtime, children, buttonLabel }: {
  runtime?: Record<string, unknown>;
  children?: ReactNode;
  buttonLabel?: string;
}) {
  const { t, locale } = useI18n();
  const learning = record(runtime?.adaptiveLearning), readiness = record(runtime?.brainReadiness);
  const proposal = record(runtime?.entryProposal ?? runtime?.proposal);
  const scores = record(proposal.brainScores), weights = record(proposal.weightsUsed);
  const excludedBrains = Array.isArray(runtime?.excludedBrains)
    ? runtime.excludedBrains.filter((brain): brain is string => typeof brain === "string") : [];
  const rows = Array.isArray(learning.scores) ? learning.scores.map(record) : [];
  const rules = Array.isArray(learning.bertoReport) ? learning.bertoReport.map(record) : [];
  const time = typeof runtime?.evaluatedAt === "string" ? new Date(runtime.evaluatedAt) : null;
  return <InfoButton title={t("fb.learning.title")} label={buttonLabel ?? t("fb.learning.title")} testId="button-info-five-brains-learning">
    <div className="space-y-3" data-testid="five-brains-learning-report">
      <p>{t("fb.learning.explanation")}</p>
      {typeof runtime?.symbol === "string" && <p>{t("cmp.market")}: {marketDisplayName(runtime.symbol)}</p>}
      {runtime?.paperOptionalFeedsActive === true && <section>
        <p className="font-semibold text-teal"><span>{t("fb.learning.authorized")}</span></p>
        <p className={excludedBrains.length ? "text-amber" : "text-muted-foreground"}>
          <span>{t(excludedBrains.length ? "fb.learning.optionalPending" : "fb.learning.optionalRestored")}</span>
        </p>
        {excludedBrains.length > 0 && <p>{excludedBrains.map(brain =>
          t(`fb.learning.brain.${brain}` as Parameters<typeof t>[0])).join(", ")}</p>}
      </section>}
      <p className="text-amber"><span>{t(learning.phase === "VALIDATED" ? "a9.learning.validated" :
        learning.phase === "EXPLORING" ? "a9.learning.exploring" : "fb.learning.pending")}</span></p>
      <p><span>{t("a9.learning.profile")}</span>: <span>{typeof learning.profile === "string"
        ? t(`a9.learning.profile.${learning.profile}` as Parameters<typeof t>[0]) : "—"}</span>
        {" · "}<span>{t("a9.learning.risk")}</span> <span>×{number(learning.riskMultiplier)}</span></p>
      {learning.entryBlocked === true && <p className="text-amber">{t("a9.learning.lossExplanation")}</p>}
      <p><span>{t("fb.learning.observations")}</span>: <span>{number(learning.sourceObservations)}</span>
        {" · "}<span>{t("fb.learning.real")}</span>: <span>{number(learning.recorded)}</span>
        {" · "}<span>{t("fb.learning.hypothetical")}</span>: <span>{number(learning.counterfactual)}</span></p>
      {typeof learning.minimumSample === "number" && <p>
        <span>{t("fb.learning.minimum")}</span>: <span>{number(learning.minimumSample)}</span>
        {" · "}<span>{t("fb.learning.validationSplit")}</span> <span>{number(learning.minimumTraining)}</span>
        / <span>{number(learning.minimumTest)}</span>
        {" · "}<span>{number(learning.minimumDays)}</span> {t("a9.learning.days")}
      </p>}
      {typeof learning.lastBatchReviewAt === "string" && <p>
        <span>{t("fb.learning.lastReview")}</span>: <span>{new Date(learning.lastBatchReviewAt)
          .toLocaleString(locale === "it" ? "it-IT" : "en-GB", { timeZone: "Europe/Rome" })}</span>
        {" · "}<span>{t("fb.learning.batchProgress")}</span>: <span>{number(learning.reviewBatchCount)}</span>
        / <span>{number(learning.reviewBatchSize)}</span>
      </p>}
      <p><span>{t("fb.learning.movement")}</span>: <span>{number(learning.sourceMovementObservations)}</span>
        {" · "}<span>{t("fb.learning.mfe")}</span>: <span>{number(learning.sourceMeanMfeR)}R</span>
        {" · "}<span>{t("fb.learning.mae")}</span>: <span>{number(learning.sourceMeanMaeR)}R</span>
        {" · "}<span>{t("fb.learning.giveback")}</span>: <span>{number(learning.sourceMeanGivebackR)}R</span></p>
      {rows.map(row => <p key={String(row.profile)}>
        <span>{t(`a9.learning.profile.${row.profile}` as Parameters<typeof t>[0])}</span>
        {" · "}<span>{number(row.observations)}</span>{" · R: "}<span>{number(row.meanR)}</span>
      </p>)}
      <section className="space-y-2">
        <p className="font-semibold">{t("fb.learning.brains")}</p>
        <p><span>{t("a9.learning.checked")}</span>: <span>{time && Number.isFinite(time.getTime())
          ? time.toLocaleString(locale === "it" ? "it-IT" : "en-GB", { timeZone: "Europe/Rome" }) : "—"}</span></p>
        {["technical", "macroNews", "fundamental", "statistical", "safety"].map(brain => {
          const status = record(readiness[brain]);
          return <div className="rounded border border-border p-2" key={brain}>
            <p><strong>{t(`fb.learning.brain.${brain}` as Parameters<typeof t>[0])}</strong>
              {" · "}<span>{t(status.excluded === true ? "fb.learning.excluded"
                : status.ready === true ? "fb.learning.available" : "fb.learning.waiting")}</span></p>
            {brain !== "safety" && <p><span>{t("fb.learning.score")}</span>: <span>{number(scores[brain])}</span>
              {" · "}<span>{t("fb.learning.weight")}</span>: <span>{number(weights[brain])}</span></p>}
            {brain === "safety" && <p>{t("fb.learning.safety")}</p>}
            {Array.isArray(status.inputs) && status.inputs.map(record).map(input => <p key={String(input.name)}
              className={input.health === "OK" ? "text-muted-foreground" : "text-amber"}>
              <span>{String(input.name)}</span>{": "}<span>{String(input.health)}</span>
              {typeof input.detail === "string" && <span> · {input.detail}</span>}
            </p>)}
          </div>;
        })}
      </section>
      {rules.length > 0 && <section><p className="font-semibold">{t("a9.learning.sources")}</p>
        {rules.map(rule => <p key={String(rule.rule)}><span>{String(rule.rule)}</span>
          {" · "}<span>{number(rule.train)}</span>{" / "}<span>{number(rule.test)}</span>
          {" · R: "}<span>{number(rule.testMeanR)}</span></p>)}</section>}
      {typeof runtime?.learningIssue === "string" && <p className="text-amber">{runtime.learningIssue}</p>}
      <p>{t("fb.learning.permissions")}</p>
      {runtime?.newsPolicy === "PAPER_LATEST_AVAILABLE" && <p className="text-amber">{t("botData.paperLatestNews")}</p>}
      <p>{t("fb.learning.limits")}</p>
      {children}
    </div>
  </InfoButton>;
}
