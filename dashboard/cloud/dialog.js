import { useState } from 'react';
import { Dialog } from 'radix-ui';

export const buttonClass =
  'inline-flex min-h-10 items-center justify-center self-start rounded-lg border border-border px-3.5 font-medium text-[#ededed] hover:bg-[#1c1c1c] disabled:opacity-50';
export const primaryClass =
  'inline-flex min-h-10 items-center justify-center rounded-lg bg-[#ededed] px-3.5 font-medium text-[#111111] hover:bg-white disabled:opacity-40';
export const dangerClass =
  'inline-flex min-h-10 items-center justify-center self-start rounded-lg border border-[#5a2626] px-3.5 font-medium text-[#f08484] hover:bg-[#2a1414] disabled:opacity-50';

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
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/60" />
        <Dialog.Content className="cloud-app fixed top-1/2 left-1/2 z-50 flex max-h-[85vh] w-[calc(100%-2rem)] max-w-md -translate-x-1/2 -translate-y-1/2 flex-col gap-4 overflow-auto rounded-xl border border-border bg-[#111111] p-5 text-[13px] text-[#ededed] outline-none">
          <Dialog.Title className="m-0 text-[17px] font-semibold">{title}</Dialog.Title>
          <Dialog.Description className="m-0 leading-relaxed text-[#bcbcbc]">
            {description}
          </Dialog.Description>
          {children}
          {error && (
            <p role="alert" className="m-0 text-[#f08484]">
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
