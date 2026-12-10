import { useRef, useState } from 'react';
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { ChevronRight, Download, FileText, Upload } from 'lucide-react';
import { MAX_STATEMENT_BYTES } from '@finobix/constants';
import type { StatementUpload } from '@finobix/contracts';
import { StatementStatus, statementSummary } from '../components/statements/StatementStatus';
import { useToast } from '../components/Toast';
import {
  EmptyState, ErrorBanner, FINOBIX_PRIMARY_BTN_CLASS, FINOBIX_SECONDARY_BTN_CLASS, PageHeader, Skeleton,
} from '../components/ui';
import { getToken, request, requestBlob } from '../lib/api';
import { useAuth } from '../lib/auth';
import { formatIstDateTime } from '../lib/date';
import { formatBytes } from '../lib/mail';
import { isInProgress } from '../lib/statements';

export function StatementsPage() {
  const { user } = useAuth();
  const { toast } = useToast();
  const fileInput = useRef<HTMLInputElement>(null);
  const uploading = useRef(false);
  const queryClient = useQueryClient();
  const queryKey = ['statement-uploads', user?.id] as const;
  const [progress, setProgress] = useState<{ completed: number; total: number } | null>(null);
  const [feedback, setFeedback] = useState<{ saved: number; errors: string[] } | null>(null);
  const [downloading, setDownloading] = useState<string | null>(null);

  const list = useInfiniteQuery({
    queryKey,
    initialPageParam: '',
    queryFn: ({ pageParam, signal }) => request<StatementUpload[]>(
      `/v1/statements${pageParam ? `?cursor=${encodeURIComponent(pageParam)}` : ''}`, { signal },
    ),
    getNextPageParam: (last) => last.meta?.pagination?.nextCursor || undefined,
    // Keep the reading progress live while any statement is still being read.
    refetchInterval: (query) => (query.state.data?.pages.some((page) => page.data.some((s) => isInProgress(s.extraction.status))) ? 5_000 : false),
  });
  const statements = list.data?.pages.flatMap((page) => page.data) ?? [];

  async function uploadFiles(files: File[]) {
    if (!files.length || uploading.current) return;
    uploading.current = true;
    const token = getToken();
    const errors: string[] = [];
    let saved = 0;
    setFeedback(null);
    setProgress({ completed: 0, total: files.length });
    try {
      for (const [index, file] of files.entries()) {
        if (getToken() !== token) break;
        try {
          if (file.size > MAX_STATEMENT_BYTES) throw new Error('The file exceeds 25 MB.');
          const form = new FormData();
          form.append('filename', file.name);
          form.append('file', file);
          await request<StatementUpload>('/v1/statements', { method: 'POST', body: form });
          saved++;
        } catch (error) {
          errors.push(`${file.name} · ${error instanceof Error ? error.message : 'Upload failed.'}`);
        }
        setProgress({ completed: index + 1, total: files.length });
      }
      if (getToken() === token) {
        setFeedback({ saved, errors });
        if (saved) await queryClient.invalidateQueries({ queryKey });
      }
    } finally {
      uploading.current = false;
      setProgress(null);
    }
  }

  async function download(statement: StatementUpload) {
    setDownloading(statement.id);
    try {
      const { blob } = await requestBlob(`/v1/statements/${encodeURIComponent(statement.id)}/file`);
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = statement.filename;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) {
      toast({
        title: 'Download failed', description: error instanceof Error ? error.message : undefined, variant: 'error',
      });
    } finally {
      setDownloading(null);
    }
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="Upload statements"
        subtitle="Upload all your statements here. Once processing is available, our agent will review them overnight using free AI models."
      />

      <section
        aria-label="Upload PDF statements"
        className="finobix-card flex flex-col items-center gap-3 border-dashed px-5 py-8 text-center"
        onDragOver={(event) => event.preventDefault()}
        onDrop={(event) => {
          event.preventDefault();
          void uploadFiles(Array.from(event.dataTransfer.files));
        }}
      >
        <div className="flex h-10 w-10 items-center justify-center rounded-[10px] bg-[var(--color-surface-subtle)] text-[var(--color-ink-secondary)]">
          <Upload className="h-5 w-5" aria-hidden="true" />
        </div>
        <p className="text-sm font-semibold">Choose PDFs or drop them here</p>
        <p className="text-xs text-[var(--color-ink-secondary)]">Up to 25 MB per PDF</p>
        <input
          ref={fileInput}
          type="file"
          accept=".pdf,application/pdf"
          multiple
          hidden
          onChange={(event) => {
            void uploadFiles(Array.from(event.currentTarget.files ?? []));
            event.currentTarget.value = '';
          }}
        />
        <button
          type="button"
          className={FINOBIX_PRIMARY_BTN_CLASS}
          disabled={!!progress}
          onClick={() => fileInput.current?.click()}
        >
          {progress ? 'Uploading…' : 'Choose PDFs'}
        </button>
        {progress ? (
          <p role="status" className="text-xs text-[var(--color-ink-secondary)]">
            Checked {progress.completed} of {progress.total} files
          </p>
        ) : null}
      </section>

      {feedback ? (
        <div aria-live="polite" className="space-y-2 text-sm">
          {feedback.saved ? <p>{feedback.saved} {feedback.saved === 1 ? 'PDF saved' : 'PDFs saved'}.</p> : null}
          {feedback.errors.length > 0 ? (
            <ul className="space-y-1 break-words text-[var(--color-danger-text)]">
              {feedback.errors.map((error, index) => <li key={index}>{error}</li>)}
            </ul>
          ) : null}
        </div>
      ) : null}

      <section aria-labelledby="saved-statements-title" className="space-y-3">
        <h2 id="saved-statements-title" className="text-lg font-semibold">Saved statements</h2>
        {list.isPending ? (
          <Skeleton className="h-24" />
        ) : list.isError && !statements.length ? (
          <ErrorBanner title="Could not load statements" message={list.error.message} onRetry={() => void list.refetch()} />
        ) : statements.length ? (
          <ul className="finobix-card divide-y divide-[var(--color-border-faded)]">
            {statements.map((statement) => (
              <li key={statement.id} className="flex items-center gap-3 p-4">
                <FileText aria-hidden="true" className="h-5 w-5 shrink-0 text-[var(--color-ink-secondary)]" />
                <Link to={`/statements/${statement.id}`} className="group min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="break-words text-sm font-semibold group-hover:underline">{statement.filename}</p>
                    <StatementStatus extraction={statement.extraction} />
                  </div>
                  {statementSummary(statement.extraction) ? (
                    <p className="mt-1 text-xs text-[var(--color-ink-primary)]">{statementSummary(statement.extraction)}</p>
                  ) : null}
                  <p className="mt-1 text-xs text-[var(--color-ink-secondary)]">
                    {formatBytes(statement.sizeBytes)} · uploaded {formatIstDateTime(statement.createdAt)}
                  </p>
                </Link>
                <Link to={`/statements/${statement.id}`} aria-label={`View transactions in ${statement.filename}`} className={FINOBIX_SECONDARY_BTN_CLASS}>
                  <span className="hidden sm:inline">Transactions</span>
                  <ChevronRight className="h-4 w-4" aria-hidden="true" />
                </Link>
                <button
                  type="button"
                  aria-label={`Download ${statement.filename}`}
                  className={FINOBIX_SECONDARY_BTN_CLASS}
                  disabled={downloading !== null}
                  onClick={() => void download(statement)}
                >
                  <Download className="h-4 w-4" aria-hidden="true" />
                  <span className="hidden sm:inline">{downloading === statement.id ? 'Downloading…' : 'Download'}</span>
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <EmptyState
            icon={<FileText className="h-5 w-5" aria-hidden="true" />}
            title="No statements uploaded"
            description="Your PDFs will appear here after you upload them."
          />
        )}
        {list.isFetchNextPageError ? (
          <ErrorBanner title="Could not load more statements" message={list.error.message} />
        ) : null}
        {list.hasNextPage ? (
          <button
            type="button"
            className={FINOBIX_SECONDARY_BTN_CLASS}
            disabled={list.isFetchingNextPage}
            onClick={() => void list.fetchNextPage()}
          >
            {list.isFetchingNextPage ? 'Loading…' : 'Load more'}
          </button>
        ) : null}
      </section>
    </div>
  );
}
