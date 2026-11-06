import { useId, useState } from "react";

type Props = {
  testId: string;
  pending?: boolean;
  closing?: boolean;
  className?: string;
  actionLabel: string;
  closingLabel: string;
  title: string;
  description: string;
  confirmLabel: string;
  cancelLabel: string;
  onConfirm: () => void;
};

export function ManualCloseButton({
  testId, pending = false, closing = false, className, actionLabel, closingLabel,
  title, description, confirmLabel, cancelLabel, onConfirm,
}: Props) {
  const [confirming, setConfirming] = useState(false);
  const titleId = useId();
  return (
    <div className="min-w-0">
      <button type="button" disabled={pending || closing} onClick={() => setConfirming(true)}
        className={className} data-testid={testId}>
        {closing ? closingLabel : actionLabel}
      </button>
      {confirming && (
        <div role="alertdialog" aria-labelledby={titleId} aria-modal="false"
          className="mt-2 rounded-md border border-destructive/40 bg-background p-2.5 text-left"
          data-testid={`dialog-${testId}`}>
          <p id={titleId} className="text-xs font-bold text-foreground">{title}</p>
          <p className="mt-1 text-[11px] text-muted-foreground">{description}</p>
          <div className="mt-2 flex flex-wrap gap-2">
            <button type="button" disabled={pending} onClick={() => { onConfirm(); setConfirming(false); }}
              className="rounded-md bg-destructive px-3 py-1.5 text-xs font-semibold text-destructive-foreground disabled:opacity-40"
              data-testid={`button-confirm-${testId}`}>{confirmLabel}</button>
            <button type="button" onClick={() => setConfirming(false)}
              className="rounded-md border border-border px-3 py-1.5 text-xs font-semibold text-foreground"
              data-testid={`button-cancel-${testId}`}>{cancelLabel}</button>
          </div>
        </div>
      )}
    </div>
  );
}
