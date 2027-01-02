import { useEffect, useState } from 'react';
import { useIsFetching } from '@tanstack/react-query';
import { usePageFileLoading } from '../lib/pages';

/** Short loads never show the bar. */
const SHOW_AFTER_MS = 120;
const FADE_MS = 260;

/** Thin bar at the top while a page file or a page's first data loads. Background refreshes do not count. */
export function PageProgress() {
  const fileLoading = usePageFileLoading();
  const firstLoads = useIsFetching({ predicate: (q) => q.state.status === 'pending' });
  const busy = fileLoading || firstLoads > 0;
  const [phase, setPhase] = useState<'off' | 'on' | 'ending'>('off');

  useEffect(() => {
    if (busy) {
      const t = window.setTimeout(() => setPhase('on'), SHOW_AFTER_MS);
      return () => window.clearTimeout(t);
    }
    setPhase((p) => (p === 'on' ? 'ending' : p));
    const t = window.setTimeout(() => setPhase('off'), FADE_MS);
    return () => window.clearTimeout(t);
  }, [busy]);

  if (phase === 'off') return null;
  return (
    <div role="progressbar" aria-label="Loading page" className="page-progress" data-phase={phase}>
      <div />
    </div>
  );
}
