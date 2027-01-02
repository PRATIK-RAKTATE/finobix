/** Controls the start screen written in index.html. It is the same element from first paint to first page. */
interface BootFailure {
  title: string;
  detail: string;
  /** Without it, "Try again" reloads the page. */
  onRetry?: () => void;
  otherLabel?: string;
  onOther?: () => void;
}

interface Boot {
  /** Move the bar (0–1). */
  step(progress: number, label?: string): void;
  fail(failure: BootFailure): void;
  /** The first page is on screen: fade out. */
  done(): void;
}

declare global {
  interface Window {
    __finobixBoot?: Boot;
  }
}

const none: Boot = { step: () => {}, fail: () => {}, done: () => {} };

export const boot: Boot = window.__finobixBoot ?? none;
