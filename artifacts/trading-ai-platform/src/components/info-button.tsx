import { useId, useState, type ReactNode } from 'react';
import { Info } from 'lucide-react';
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { useI18n } from '@/lib/i18n';

type InfoButtonProps = { title: string; children: ReactNode; testId?: string; className?: string; label?: string };

export function InfoButton({ title, children, testId, className = '', label }: InfoButtonProps) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const bodyId = useId();
  return <Dialog open={open} onOpenChange={setOpen}>
    <DialogTrigger asChild>
    <button type="button" aria-expanded={open} aria-haspopup="dialog" title={`${t('info.label')}: ${title}`}
      aria-label={`${t('info.label')}: ${title}`} data-testid={testId ?? 'button-info'}
      className={`inline-flex min-h-8 shrink-0 items-center gap-1 rounded-full border border-border px-2.5 py-1 text-[11px] font-semibold text-muted-foreground transition hover:border-primary/50 hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary ${className}`}>
      {label !== "?" && <Info size={13} aria-hidden="true" />}<span>{label ?? t('info.label')}</span>
    </button>
    </DialogTrigger>
      <DialogContent className="max-h-[85dvh] w-[calc(100vw-2rem)] max-w-md overflow-y-auto" aria-describedby={bodyId}>
        <DialogTitle className="display text-base">{title}</DialogTitle>
        <DialogDescription asChild><div id={bodyId} className="space-y-2 text-sm leading-relaxed text-muted-foreground">{children}</div></DialogDescription>
        <button type="button" onClick={() => setOpen(false)} data-testid="button-info-close"
          className="mt-2 min-h-11 rounded-md border border-border px-4 text-xs font-semibold text-foreground">{t('info.close')}</button>
      </DialogContent>
  </Dialog>;
}
