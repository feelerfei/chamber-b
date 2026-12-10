import * as Dialog from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import type { ReactNode } from 'react';

interface ModalDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  size?: 'md' | 'lg';
  children: ReactNode;
}

export function ModalDialog({
  open,
  onOpenChange,
  title,
  description,
  size = 'md',
  children,
}: ModalDialogProps) {
  const maxWidthClass = size === 'lg' ? 'max-w-xl' : 'max-w-md';
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-ink/45 backdrop-blur-[1px]" />
        <Dialog.Content
          {...(description ? {} : { 'aria-describedby': undefined })}
          className={`fixed left-1/2 top-1/2 z-50 w-[calc(100vw-1.5rem)] ${maxWidthClass} max-h-[88vh] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-xl border border-warm-border bg-warm-card p-4 sm:p-5 shadow-xl focus:outline-none`}
        >
          <div className="flex items-start justify-between gap-3 mb-4">
            <div className="min-w-0">
              <Dialog.Title className="text-base font-semibold text-pine">{title}</Dialog.Title>
              {description ? (
                <Dialog.Description className="mt-1 text-xs text-ink-muted leading-relaxed">
                  {description}
                </Dialog.Description>
              ) : null}
            </div>
            <Dialog.Close asChild>
              <button
                type="button"
                aria-label="关闭弹窗"
                className="rounded-md p-1 text-ink-muted hover:bg-warm-paper hover:text-ink transition-colors shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </Dialog.Close>
          </div>
          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
