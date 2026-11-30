import { useEffect, useId, useRef, type ReactNode } from 'react';

interface ModalProps {
  title: string;
  /** Called on Escape. The parent closes the modal by not rendering it any more. */
  onClose: () => void;
  children: ReactNode;
}

/**
 * A modal dialog that is open while it is rendered. Uses the native <dialog> element:
 * showModal() gives us the backdrop, Escape to close, keeping keyboard focus inside the
 * dialog and returning it afterwards, all from the browser.
 */
export function Modal({ title, onClose, children }: ModalProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  useEffect(() => {
    const dialog = ref.current;
    // StrictMode runs this twice in development; showModal() on an open dialog would throw.
    if (dialog && !dialog.open) dialog.showModal();
  }, []);

  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      onClose={onClose}
      className="m-auto w-full max-w-lg rounded-lg bg-white p-6 shadow-xl backdrop:bg-zinc-900/40"
    >
      <h2 id={titleId} className="text-lg font-semibold text-zinc-900">
        {title}
      </h2>
      <div className="mt-4">{children}</div>
    </dialog>
  );
}
