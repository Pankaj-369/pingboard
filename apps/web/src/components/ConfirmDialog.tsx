import { useMutation } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { toFormErrors } from '../lib/form-errors';
import { Button } from './Button';
import { ErrorAlert } from './ErrorAlert';
import { Modal } from './Modal';

interface ConfirmDialogProps {
  title: string;
  children: ReactNode;
  confirmLabel: string;
  /** The destructive action. The dialog shows its error, or closes once it succeeds. */
  onConfirm: () => Promise<unknown>;
  onClose: () => void;
}

/** "Are you sure?" before a destructive action, e.g. deleting a monitor or a channel. */
export function ConfirmDialog({
  title,
  children,
  confirmLabel,
  onConfirm,
  onClose,
}: ConfirmDialogProps) {
  const mutation = useMutation({ mutationFn: onConfirm, onSuccess: onClose });

  return (
    <Modal title={title} onClose={onClose}>
      <div className="space-y-4">
        {mutation.isError && <ErrorAlert message={toFormErrors(mutation.error).form ?? ''} />}
        <div className="text-sm text-zinc-600">{children}</div>
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="danger" loading={mutation.isPending} onClick={() => mutation.mutate()}>
            {confirmLabel}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
