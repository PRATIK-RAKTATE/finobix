import { useState } from 'react';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { CheckCircle2, ChevronRight, Download, FileText } from 'lucide-react';
import type { StatementUpload } from '@finobix/contracts';
import { StatementStatus } from '../components/statements/StatementStatus';
import { StatementUploader } from '../components/statements/StatementUploader';
import { useToast } from '../components/Toast';
import {
  EmptyState, ErrorBanner, FINOBIX_PRIMARY_BTN_CLASS, FINOBIX_SECONDARY_BTN_CLASS, PageHeader, SkeletonCard, SkeletonRows,
} from '../components/ui';
import { request, requestBlob } from '../lib/api';
import { useAuth } from '../lib/auth';
import { formatIstDateTime } from '../lib/date';
import { formatBytes } from '../lib/mail';
import { statementsApi } from '../lib/statements';

export function StatementsPage() {
  const { user } = useAuth();
  const { toast } = useToast();
  const queryKey = ['statement-uploads', user?.id] as const;
  const [downloading, setDownloading] = useState<string | null>(null);

  const list = useInfiniteQuery({
    queryKey,
    initialPageParam: '',
    queryFn: ({ pageParam, signal }) => request<StatementUpload[]>(
      `/v1/statements${pageParam ? `?cursor=${encodeURIComponent(pageParam)}` : ''}`, { signal },
    ),
    getNextPageParam: (last) => last.meta?.pagination?.nextCursor || undefined,
  });
  const statements = list.data?.pages.flatMap((page) => page.data) ?? [];
  const report = useQuery({ queryKey: ['statement-report', user?.id], queryFn: () => statementsApi.report() });
  const [downloadingAll, setDownloadingAll] = useState(false);

  async function downloadAll() {
    setDownloadingAll(true);
    try {
      const { blob } = await requestBlob('/v1/statements/report/file');
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = report.data?.filename ?? 'statements.zip';
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) {
      toast({ title: 'Download failed', description: error instanceof Error ? error.message : undefined, variant: 'error' });
    } finally {
      setDownloadingAll(false);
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
    <div className="finobix-page-in space-y-6">
      <PageHeader
        eyebrow="Bank and card PDFs"
        title="Upload statements"
        subtitle="Upload all your statements here. Each statement is read row by row, and every charge is matched to its bill in your mail."
      />

      <StatementUploader />

      {report.data ? (
        <section aria-labelledby="report-title" className="finobix-card flex flex-wrap items-center gap-4 p-5">
          <CheckCircle2 aria-hidden="true" className="h-6 w-6 shrink-0 text-[var(--color-positive-text)]" />
          <div className="min-w-0 flex-1 basis-[220px]">
            <h2 id="report-title" className="text-base font-semibold">Your statements are processed</h2>
            <p className="mt-1 text-sm text-[var(--color-ink-secondary)]">
              One folder per statement with its transactions, the bills found in your mail and a CSV of every match · {formatBytes(report.data.sizeBytes)}
            </p>
          </div>
          <button type="button" className={FINOBIX_PRIMARY_BTN_CLASS} disabled={downloadingAll} onClick={() => void downloadAll()}>
            <Download className="h-4 w-4" aria-hidden="true" /> {downloadingAll ? 'Downloading…' : 'Download all'}
          </button>
        </section>
      ) : report.isLoading ? (
        <SkeletonCard lines={2} />
      ) : null}

      <section aria-labelledby="saved-statements-title" className="space-y-3">
        <h2 id="saved-statements-title" className="text-lg font-semibold">Saved statements</h2>
        {list.isPending ? (
          <SkeletonRows rows={4} />
        ) : list.isError && !statements.length ? (
          <ErrorBanner title="Could not load statements" message={list.error.message} onRetry={() => void list.refetch()} />
        ) : statements.length ? (
          <ul className="finobix-card divide-y divide-[var(--color-border-faded)]">
            {statements.map((statement) => (
              <li key={statement.id} className="flex items-center gap-2 p-4 sm:gap-3">
                <FileText aria-hidden="true" className="h-5 w-5 shrink-0 text-[var(--color-ink-secondary)]" />
                <Link to={`/statements/${statement.id}`} className="group min-w-0 flex-1">
                  <p className="break-words text-sm font-semibold group-hover:underline">{statement.filename}</p>
                  <p className="mt-1.5"><StatementStatus extraction={statement.extraction} /></p>
                  <p className="mt-1.5 text-xs text-[var(--color-ink-secondary)]">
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
          <ErrorBanner title="Could not load more statements" message={list.error.message} onRetry={() => void list.fetchNextPage()} />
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
