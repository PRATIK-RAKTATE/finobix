import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Eye, History, Lock, Plus, RotateCcw, Save, Trash2 } from 'lucide-react';
import { api, ApiClientError, type AiCategorySetting, type AiPrompts, type AiSettingsView } from '../lib/api';
import { refreshCategories } from '../lib/categories';
import { formatIstDateTime } from '../lib/date';
import { useToast } from './Toast';
import {
  ErrorBanner,
  FINOBIX_INPUT_CLASS,
  FINOBIX_PRIMARY_BTN_CLASS,
  FINOBIX_SECONDARY_BTN_CLASS,
  FINOBIX_TEXTAREA_CLASS,
  Skeleton,
  ConfirmDialog,
} from './ui';

type DraftCategory = Omit<AiCategorySetting, 'builtIn'> & { builtIn: boolean; isNew?: boolean };

const PROMPT_INFO: Record<keyof AiPrompts, { title: string; help: string }> = {
  extraction: {
    title: 'Reading transactions',
    help: 'System prompt for SMS / emails the rules can’t read, pasted text and receipt images. The answer’s JSON format is fixed in code, so it can’t be broken from here.',
  },
  categorize: {
    title: 'Choosing a category',
    help: 'System prompt used when a rule-parsed spend is “uncategorized” and the AI picks a category.',
  },
};

function toDraft(view: AiSettingsView) {
  return {
    prompts: { ...view.current.prompts },
    categories: view.current.categories.map((c) => ({ ...c })) as DraftCategory[],
  };
}

function slug(label: string): string {
  const s = label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 31);
  return /^[a-z]/.test(s) ? s : `c_${s}`.slice(0, 31);
}

/** Admin editor for the system prompts and categories used by every AI call. */
export function AiSettingsPanel() {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const q = useQuery({ queryKey: ['ai-settings'], queryFn: () => api.getAiSettings() });
  const history = useQuery({ queryKey: ['ai-settings-history'], queryFn: () => api.getAiSettingsHistory() });
  const [draft, setDraft] = useState<ReturnType<typeof toDraft> | null>(null);
  const [showRendered, setShowRendered] = useState<keyof AiPrompts | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (q.data && !draft) setDraft(toDraft(q.data));
  }, [q.data, draft]);

  const dirty = useMemo(() => {
    if (!q.data || !draft) return false;
    return JSON.stringify(toDraft(q.data)) !== JSON.stringify(draft);
  }, [q.data, draft]);

  const save = useMutation({
    mutationFn: () =>
      api.saveAiSettings({
        expectedVersion: q.data!.current.version,
        prompts: draft!.prompts,
        categories: draft!.categories.map(({ id, label, description, enabled }) => ({
          id,
          label,
          description: description?.trim() || null,
          enabled,
        })),
      }),
    onSuccess: async (saved) => {
      setError(null);
      await queryClient.invalidateQueries({ queryKey: ['ai-settings'] });
      await queryClient.invalidateQueries({ queryKey: ['ai-settings-history'] });
      const fresh = await queryClient.fetchQuery({
        queryKey: ['ai-settings'],
        queryFn: () => api.getAiSettings(),
      });
      setDraft(toDraft(fresh));
      void refreshCategories();
      toast({
        title: `Saved (version ${saved.version})`,
        description: 'The next AI call uses these settings.',
        variant: 'success',
      });
    },
    onError: (e) => {
      if (e instanceof ApiClientError) {
        const field = e.errors[0];
        setError(field ? `${field.pointer}: ${field.message}` : e.message);
      } else setError(e instanceof Error ? e.message : String(e));
    },
  });

  const [askCost, setAskCost] = useState(false);
  const categorization = useMutation({
    mutationFn: (enabled: boolean) => api.setAiCategorization(enabled),
    onSuccess: async (saved) => {
      setAskCost(false);
      await queryClient.invalidateQueries({ queryKey: ['ai-settings'] });
      await queryClient.invalidateQueries({ queryKey: ['ai-settings-history'] });
      toast({ title: `AI categorization is ${saved.aiCategorization ? 'on' : 'off'}`, variant: 'success' });
    },
    onError: (e) => { setAskCost(false); toast({ title: 'Could not change AI categorization', description: e.message, variant: 'error' }); },
  });

  if (q.isLoading || !draft) {
    return q.isError ? (
      <ErrorBanner
        message={q.error instanceof Error ? q.error.message : 'Could not load AI settings.'}
        onRetry={() => void q.refetch()}
      />
    ) : (
      <div className="space-y-3">
        <Skeleton className="h-40" />
        <Skeleton className="h-64" />
      </div>
    );
  }
  const view = q.data!;
  const setPrompt = (k: keyof AiPrompts, v: string) =>
    setDraft((d) => d && { ...d, prompts: { ...d.prompts, [k]: v } });
  const setCat = (i: number, patch: Partial<DraftCategory>) =>
    setDraft(
      (d) =>
        d && {
          ...d,
          categories: d.categories.map((c, j) => (j === i ? { ...c, ...patch } : c)),
        },
    );

  const addCategory = () =>
    setDraft(
      (d) =>
        d && {
          ...d,
          categories: [
            ...d.categories,
            { id: '', label: '', description: null, enabled: true, builtIn: false, isNew: true },
          ],
        },
    );

  const restoreHistory = (version: number) => {
    const h = history.data?.find((x) => x.version === version);
    if (h) setDraft({ prompts: { ...h.prompts }, categories: h.categories.map((c) => ({ ...c })) });
  };

  return (
    <div className="space-y-6">
      <section className="finobix-card flex flex-wrap items-center justify-between gap-3 p-5">
        <div className="min-w-0 flex-1">
          <h2 className="text-base font-semibold">AI categorization</h2>
          <p className="mt-1 text-xs text-[var(--color-ink-secondary)]">Lets AI choose categories. Off by default; no feature depends on it.</p>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={view.current.aiCategorization}
          aria-label="AI categorization"
          disabled={categorization.isPending}
          className={FINOBIX_SECONDARY_BTN_CLASS}
          onClick={() => (view.current.aiCategorization ? categorization.mutate(false) : setAskCost(true))}
        >
          {view.current.aiCategorization ? 'On' : 'Off'}
        </button>
        <ConfirmDialog open={askCost} title="Turn on AI categorization?" description={view.aiCategorizationWarning} confirmLabel="Turn on" isPending={categorization.isPending} onConfirm={() => categorization.mutate(true)} onCancel={() => setAskCost(false)} />
      </section>
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-[14px] border border-[var(--color-warning-border)] bg-[var(--color-warning-bg)] p-4 text-sm text-[var(--color-warning-text)]">
        <p className="flex items-start gap-2">
          <Lock className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>
            Admin only. These settings apply to <strong>every user’s</strong> AI calls. Version{' '}
            {view.current.version}
            {view.current.updatedBy
              ? ` · last changed by ${view.current.updatedBy} ${
                  view.current.updatedAt ? formatIstDateTime(view.current.updatedAt) : ''
                }`
              : ' · built-in defaults'}
            .
          </span>
        </p>
        <div className="flex gap-2">
          <button
            type="button"
            className={FINOBIX_SECONDARY_BTN_CLASS}
            onClick={() => setDraft(toDraft(view))}
            disabled={!dirty}
            title="Discard unsaved changes"
          >
            Discard
          </button>
          <button
            type="button"
            className={FINOBIX_PRIMARY_BTN_CLASS}
            onClick={() => save.mutate()}
            disabled={!dirty || save.isPending}
          >
            <Save className="h-4 w-4" /> {save.isPending ? 'Saving…' : 'Save'}
          </button>
        </div>
      </div>
      {error ? <ErrorBanner title="Not saved" message={error} /> : null}

      {(Object.keys(PROMPT_INFO) as (keyof AiPrompts)[]).map((k) => (
        <section key={k} className="finobix-card space-y-2.5 p-5">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-[var(--color-ink-primary)]">
                System prompt · {PROMPT_INFO[k].title}
              </h3>
              <p className="mt-0.5 max-w-2xl text-xs text-[var(--color-ink-secondary)]">
                {PROMPT_INFO[k].help} Use{' '}
                <code className="rounded bg-[var(--color-surface-subtle)] px-1">{view.placeholder}</code> where
                the category list should go.
              </p>
            </div>
            <div className="flex gap-3">
              <button
                type="button"
                className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--color-ink-primary)] hover:underline"
                onClick={() => setShowRendered((v) => (v === k ? null : k))}
              >
                <Eye className="h-3.5 w-3.5" /> {showRendered === k ? 'Hide' : 'Show'} what the model receives
              </button>
              <button
                type="button"
                className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--color-ink-secondary)] hover:underline"
                onClick={() => setPrompt(k, view.defaults.prompts[k])}
              >
                <RotateCcw className="h-3.5 w-3.5" /> Default
              </button>
            </div>
          </div>
          <textarea
            value={draft.prompts[k]}
            onChange={(e) => setPrompt(k, e.target.value)}
            rows={6}
            className={`${FINOBIX_TEXTAREA_CLASS} font-mono text-[12.5px] leading-relaxed`}
            aria-label={`System prompt: ${PROMPT_INFO[k].title}`}
          />
          <p className="font-num text-right text-[11px] text-[var(--color-ink-secondary)]">
            {draft.prompts[k].length} / 8000
          </p>
          {showRendered === k ? (
            <pre className="max-h-64 overflow-auto whitespace-pre-wrap rounded-[10px] bg-[#20294C] p-3 text-[12px] text-[#F0F1F5]">
              {view.rendered[k]}
              {dirty ? '\n\n(Saved version shown. Save to see your edits here.)' : ''}
            </pre>
          ) : null}
        </section>
      ))}

      <section className="finobix-card space-y-3 p-5">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-[var(--color-ink-primary)]">Categories</h3>
            <p className="mt-0.5 max-w-2xl text-xs text-[var(--color-ink-secondary)]">
              The AI chooses only from enabled categories. A description helps it decide (e.g. “Swiggy, Zomato,
              restaurants”). Built-in categories are used by the SMS rules, so they can be renamed or disabled
              but not removed. Disabling hides a category from pickers; old transactions keep it.
            </p>
          </div>
          <button type="button" className={FINOBIX_SECONDARY_BTN_CLASS} onClick={addCategory}>
            <Plus className="h-4 w-4" /> Add category
          </button>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-[var(--color-border-faded)] text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--color-ink-secondary)]">
              <tr>
                <th className="px-2 py-2">On</th>
                <th className="px-2 py-2">Name</th>
                <th className="px-2 py-2">Id</th>
                <th className="px-2 py-2">Description for the AI</th>
                <th className="px-2 py-2" />
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--color-border-faded)]">
              {draft.categories.map((c, i) => (
                <tr key={c.isNew ? `new-${i}` : c.id} className={c.enabled ? '' : 'opacity-60'}>
                  <td className="px-2 py-2">
                    <input
                      type="checkbox"
                      checked={c.enabled}
                      disabled={c.id === 'uncategorized'}
                      onChange={(e) => setCat(i, { enabled: e.target.checked })}
                      aria-label={`Enable ${c.label || 'category'}`}
                      className="h-4 w-4 accent-[#20294C]"
                    />
                  </td>
                  <td className="px-2 py-2">
                    <input
                      value={c.label}
                      onChange={(e) =>
                        setCat(i, {
                          label: e.target.value,
                          ...(c.isNew ? { id: slug(e.target.value) } : {}),
                        })
                      }
                      className={`${FINOBIX_INPUT_CLASS} h-[36px]`}
                      placeholder="Name"
                      maxLength={40}
                    />
                  </td>
                  <td className="px-2 py-2">
                    {c.isNew ? (
                      <input
                        value={c.id}
                        onChange={(e) => setCat(i, { id: e.target.value })}
                        className={`${FINOBIX_INPUT_CLASS} h-[36px] font-mono text-xs`}
                        placeholder="id"
                        maxLength={31}
                      />
                    ) : (
                      <span className="inline-flex items-center gap-1 font-mono text-xs text-[var(--color-ink-secondary)]">
                        {c.id}
                        {c.builtIn ? (
                          <span className="rounded bg-[var(--color-surface-subtle)] px-1 text-[10px]">
                            built-in
                          </span>
                        ) : null}
                      </span>
                    )}
                  </td>
                  <td className="px-2 py-2">
                    <input
                      value={c.description ?? ''}
                      onChange={(e) => setCat(i, { description: e.target.value })}
                      className={`${FINOBIX_INPUT_CLASS} h-[36px]`}
                      placeholder="Optional hint, e.g. merchants that belong here"
                      maxLength={300}
                    />
                  </td>
                  <td className="px-2 py-2 text-right">
                    {!c.builtIn ? (
                      <button
                        type="button"
                        onClick={() =>
                          setDraft((d) => d && { ...d, categories: d.categories.filter((_, j) => j !== i) })
                        }
                        className="rounded-[6px] p-1.5 text-[var(--color-ink-secondary)] hover:bg-[var(--color-danger-bg)] hover:text-[var(--color-danger-text)]"
                        aria-label={`Remove ${c.label || 'category'}`}
                        title="Remove (only before any transaction uses it; otherwise disable it)"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <button
          type="button"
          className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--color-ink-secondary)] hover:underline"
          onClick={() =>
            setDraft((d) => d && { ...d, categories: view.defaults.categories.map((c) => ({ ...c })) })
          }
        >
          <RotateCcw className="h-3.5 w-3.5" /> Reset categories to defaults
        </button>
      </section>

      <section className="finobix-card space-y-2 p-5">
        <h3 className="flex items-center gap-2 text-sm font-semibold text-[var(--color-ink-primary)]">
          <History className="h-4 w-4" /> Version history
        </h3>
        {history.data && history.data.length > 0 ? (
          <ul className="divide-y divide-[var(--color-border-faded)] text-sm">
            {history.data.map((h) => (
              <li key={h.version} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <span className="text-[var(--color-ink-secondary)]">
                  <strong className="text-[var(--color-ink-primary)]">v{h.version}</strong> · {h.updatedBy} ·{' '}
                  {formatIstDateTime(h.updatedAt)} · {h.categories.filter((c) => c.enabled).length} categories
                </span>
                <button
                  type="button"
                  className="text-xs font-semibold text-[var(--color-ink-primary)] hover:underline"
                  onClick={() => restoreHistory(h.version)}
                >
                  Load into editor
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-xs text-[var(--color-ink-secondary)]">
            No changes yet. Finobix is using the built-in defaults.
          </p>
        )}
      </section>
    </div>
  );
}
