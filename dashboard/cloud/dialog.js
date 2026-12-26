import { useState } from 'react';
import { Dialog } from 'radix-ui';

export const buttonClass = 'cl-btn self-start';
export const primaryClass = 'cl-btn-primary';
export const dangerClass = 'cl-btn-danger self-start';

/**
 * A confirmation with optional fields. The action runs only from the confirm button.
 * @param {{title:string,description:string,confirmLabel:string,ready?:boolean,onConfirm:()=>Promise<void>,onClose:()=>void,children?:import('react').ReactNode}} props
 */
export function Confirm({
  title,
  description,
  confirmLabel,
  ready = true,
  onConfirm,
  onClose,
  children,
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  return (
    <Dialog.Root open onOpenChange={(open) => !open && !busy && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-[rgb(20_16_29/0.28)]" />
        <Dialog.Content className="cloud-app fixed top-1/2 left-1/2 z-50 flex max-h-[85vh] w-[calc(100%-2rem)] max-w-md -translate-x-1/2 -translate-y-1/2 flex-col gap-4 overflow-auto rounded-[26px] border border-border bg-card p-6 text-[15px] text-foreground shadow-[0_18px_50px_rgb(20_16_29/0.22)] outline-none">
          <Dialog.Title className="m-0 text-[20px] font-semibold">{title}</Dialog.Title>
          <Dialog.Description className="m-0 leading-relaxed text-secondary-foreground">
            {description}
          </Dialog.Description>
          {children}
          {error && (
            <p role="alert" className="m-0 text-destructive">
              {error}
            </p>
          )}
          <div className="flex flex-wrap justify-end gap-2">
            <Dialog.Close asChild>
              <button type="button" className={buttonClass} disabled={busy}>
                Cancel
              </button>
            </Dialog.Close>
            <button
              type="button"
              className={dangerClass}
              disabled={busy || !ready}
              onClick={() => {
                setBusy(true);
                setError('');
                onConfirm()
                  .then(onClose)
                  .catch((/** @type {unknown} */ reason) => {
                    setBusy(false);
                    setError(
                      reason instanceof Error ? reason.message : 'That did not work. Try again.',
                    );
                  });
              }}
            >
              {busy ? 'Working…' : confirmLabel}
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
