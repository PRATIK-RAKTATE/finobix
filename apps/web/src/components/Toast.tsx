import { createContext, useCallback, useContext, useState, type ReactNode } from 'react';
import { AlertCircle, CheckCircle2, Info, X } from 'lucide-react';

export type ToastVariant = 'success' | 'error' | 'info';

interface ToastItem {
  id: string;
  title: string;
  description?: string;
  variant: ToastVariant;
}

interface ToastContextValue {
  toast: (input: { title: string; description?: string; variant?: ToastVariant }) => void;
}

const ToastContext = createContext<ToastContextValue | null>(null);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);

  const dismiss = useCallback((id: string) => {
    setItems((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const toast = useCallback(
    (input: { title: string; description?: string; variant?: ToastVariant }) => {
      const id = crypto.randomUUID();
      const variant = input.variant ?? 'info';
      setItems((prev) => [...prev.slice(-3), { id, title: input.title, description: input.description, variant }]);
      window.setTimeout(() => {
        dismiss(id);
      }, 4500);
    },
    [dismiss],
  );

  return (
    <ToastContext.Provider value={{ toast }}>
      {children}
      <div
        aria-live="polite"
        className="pointer-events-none fixed right-4 bottom-4 z-50 flex w-full max-w-sm flex-col gap-2"
      >
        {items.map((item) => {
          const Icon =
            item.variant === 'success' ? CheckCircle2 : item.variant === 'error' ? AlertCircle : Info;
          const borderClass =
            item.variant === 'success'
              ? 'border-[#42C251]/45'
              : item.variant === 'error'
                ? 'border-[var(--color-danger-border)]'
                : 'border-[var(--color-border)]';
          const iconClass =
            item.variant === 'success'
              ? 'text-[#42C251]'
              : item.variant === 'error'
                ? 'text-[var(--color-danger-text)]'
                : 'text-[var(--color-ink-primary)]';

          return (
            <div
              key={item.id}
              className={`pointer-events-auto flex items-start gap-3 rounded-[12px] border bg-[var(--color-surface)] p-3.5 shadow-popover ${borderClass}`}
            >
              <Icon className={`mt-0.5 h-5 w-5 shrink-0 ${iconClass}`} aria-hidden="true" />
              <div className="min-w-0 flex-1">
                <p className="text-sm font-semibold text-[var(--color-ink-primary)]">{item.title}</p>
                {item.description ? (
                  <p className="mt-0.5 text-xs text-[var(--color-ink-secondary)]">{item.description}</p>
                ) : null}
              </div>
              <button
                type="button"
                onClick={() => dismiss(item.id)}
                className="rounded-[6px] p-1 text-[var(--color-ink-soft)] transition hover:bg-[var(--color-surface-subtle)] hover:text-[var(--color-ink-primary)]"
                aria-label="Dismiss notification"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          );
        })}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast(): ToastContextValue {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error('useToast must be used inside ToastProvider');
  return ctx;
}
