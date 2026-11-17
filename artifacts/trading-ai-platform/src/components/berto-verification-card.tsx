import type { ReactNode } from "react";
import { Badge, SectionLabel } from "@/components/common";
import { InfoButton } from "@/components/info-button";
import { useI18n } from "@/lib/i18n";

export type VerificationTone = "positive" | "negative" | "neutral" | "amber";

export function BertoVerificationCard({
  title,
  titleId,
  bot,
  status,
  tone,
  description,
  checkedAt,
  infoTitle,
  infoTestId,
  info,
  action,
  helper,
  testId,
  statusTestId,
  descriptionTestId,
  checkedAtTestId,
  children,
}: {
  title: string;
  titleId: string;
  bot: string;
  status: string;
  tone: VerificationTone;
  description?: string;
  checkedAt: string;
  infoTitle: string;
  infoTestId: string;
  info: ReactNode;
  action?: ReactNode;
  helper?: ReactNode;
  testId: string;
  statusTestId?: string;
  descriptionTestId?: string;
  checkedAtTestId?: string;
  children: ReactNode;
}) {
  const { t } = useI18n();

  return (
    <section className="my-5 panel p-5 md:p-6" aria-labelledby={titleId} data-testid={testId}>
      <SectionLabel aside={<span className="flex flex-wrap items-center justify-end gap-2">
        <Badge tone="teal">{t("cmp.native")}</Badge>
        <Badge tone="neutral">{bot}</Badge>
        <InfoButton title={infoTitle} testId={infoTestId}>{info}</InfoButton>
      </span>}>
        <span id={titleId}>{title}</span>
      </SectionLabel>

      <div className="mt-4 rounded-md border border-border bg-secondary/25 p-3" aria-live="polite" data-testid={statusTestId}>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="eyebrow">{t("bvc.result")}</p>
            <div className="mt-2"><Badge tone={tone}>{status}</Badge></div>
            {description && <p className="mt-2 text-xs text-muted-foreground" data-testid={descriptionTestId}>{description}</p>}
          </div>
          <div className="min-w-36 text-left sm:text-right">
            <p className="eyebrow">{t("bvc.last")}</p>
            <p className="mono mt-2 text-xs text-foreground" data-testid={checkedAtTestId}>{checkedAt}</p>
          </div>
        </div>
      </div>

      <div className="mt-3">{children}</div>

      {action && <div className="mt-4 flex flex-col gap-2 border-t border-border pt-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-wrap items-center gap-2">{action}</div>
        {helper && <div className="text-[11px] leading-relaxed text-muted-foreground">{helper}</div>}
      </div>}
    </section>
  );
}
