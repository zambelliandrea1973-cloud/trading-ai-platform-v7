import { useId, type ReactNode } from "react";
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { useI18n } from "@/lib/i18n";

export function ComparisonExtraDialog({ title, children, testId }: {
  title: string;
  children: ReactNode;
  testId: string;
}) {
  const { t } = useI18n();
  const contentId = useId();
  return (
    <Dialog>
      <DialogTrigger asChild>
        <button type="button" data-testid={testId} title={`${t("cmp.extraData")}: ${title}`}
          aria-label={`${t("cmp.extraData")}: ${title}`}
          className="inline-flex min-h-8 shrink-0 items-center justify-center rounded-md border border-border bg-secondary/30 px-2 text-[10px] font-semibold text-muted-foreground transition hover:border-primary/50 hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary">
          {t("cmp.extraDataShort")}
        </button>
      </DialogTrigger>
      <DialogContent aria-describedby={contentId} className="max-h-[85dvh] w-[calc(100vw-2rem)] max-w-2xl overflow-y-auto">
        <DialogTitle className="display pr-8 text-base">{t("cmp.extraData")}: {title}</DialogTitle>
        <DialogDescription asChild>
          <div id={contentId} className="space-y-4 text-sm leading-relaxed text-muted-foreground">{children}</div>
        </DialogDescription>
      </DialogContent>
    </Dialog>
  );
}
