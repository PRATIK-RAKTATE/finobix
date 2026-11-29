import { useCallback, useEffect, useRef, useState } from 'react';

export interface Loadable<T> {
  data: T | null;
  loading: boolean;
  error: string | null;
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Runs `fn` on mount and tracks loading/error. Returns the state and a reload function. */
export function useLoadable<T>(fn: () => Promise<T>): [Loadable<T>, () => Promise<void>] {
  const [state, setState] = useState<Loadable<T>>({ data: null, loading: true, error: null });
  const fnRef = useRef(fn);
  fnRef.current = fn;
  const reload = useCallback(async () => {
    setState((s) => ({ ...s, loading: true, error: null }));
    try {
      const data = await fnRef.current();
      setState({ data, loading: false, error: null });
    } catch (e) {
      setState((s) => ({ ...s, loading: false, error: message(e) }));
    }
  }, []);
  useEffect(() => {
    void reload();
  }, [reload]);
  return [state, reload];
}

/** Calls `effect` when `version` changes, skipping the first render. */
export function useOnChange(version: unknown, effect: () => void) {
  const first = useRef(true);
  const fx = useRef(effect);
  fx.current = effect;
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    fx.current();
  }, [version]);
}
