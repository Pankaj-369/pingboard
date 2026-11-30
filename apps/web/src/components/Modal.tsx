import {
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type SyntheticEvent,
} from 'react';

interface ModalProps {
  title: string;
  /** Called on Escape. The parent closes the modal by not rendering it any more. */
  onClose: () => void;
  children: ReactNode;
}

const FOCUSABLE = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

/**
 * A modal dialog that is open while it is rendered, on the native <dialog> element
 * (showModal() gives the backdrop and makes the rest of the page inert).
 *
 * Keyboard behaviour is handled here as well, because the modal closes by unmounting
 * rather than by dialog.close(), so the browser's own focus return never runs:
 * - focus moves into the dialog when it opens
 * - Tab and Shift+Tab cycle inside it
 * - Escape closes it
 * - focus goes back to whatever opened it (usually the button)
 */
export function Modal({ title, onClose, children }: ModalProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  // Read during the first render, before an autoFocus child inside takes the focus.
  const [trigger] = useState(() =>
    document.activeElement instanceof HTMLElement ? document.activeElement : null,
  );

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    // StrictMode runs this twice in development; showModal() on an open dialog would throw.
    if (!dialog.open) dialog.showModal();
    if (!dialog.contains(document.activeElement)) {
      dialog.querySelector<HTMLElement>(FOCUSABLE)?.focus();
    }
    return () => {
      // The trigger may be gone, e.g. the row of a monitor that was just deleted.
      if (trigger?.isConnected) trigger.focus();
    };
  }, [trigger]);

  const onKeyDown = (event: KeyboardEvent<HTMLDialogElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      onClose();
      return;
    }
    if (event.key !== 'Tab') return;

    const focusable = [...event.currentTarget.querySelectorAll<HTMLElement>(FOCUSABLE)];
    const first = focusable[0];
    const last = focusable.at(-1);
    if (!first || !last) return;
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  };

  // The browser's own "cancel" (e.g. a back gesture) closes through React state too.
  const onCancel = (event: SyntheticEvent) => {
    event.preventDefault();
    onClose();
  };

  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      onKeyDown={onKeyDown}
      onCancel={onCancel}
      className="m-auto w-full max-w-lg rounded-lg bg-white p-6 shadow-xl backdrop:bg-zinc-900/40"
    >
      <h2 id={titleId} className="text-lg font-semibold text-zinc-900">
        {title}
      </h2>
      <div className="mt-4">{children}</div>
    </dialog>
  );
}
