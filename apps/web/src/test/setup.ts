// Runs before every web test file.
import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach } from 'vitest';

// jsdom has <dialog> but not showModal(). The Modal handles focus and Escape itself, so
// opening it is all the stand-in has to do.
Object.assign(HTMLDialogElement.prototype, {
  showModal(this: HTMLDialogElement) {
    this.open = true;
  },
});

// Unmount whatever a test rendered, so tests never see each other's DOM.
afterEach(() => {
  cleanup();
});
