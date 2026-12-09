import { useState } from 'react';
import { queryOptions, skipToken, useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, Check, ChevronDown, FileArchive, FileText, Loader2, UploadCloud } from 'lucide-react';
import { Link } from 'react-router';
import type { ItrDocumentDto } from '@finobix/contracts';
import { Dropzone, Pill, errorText, type Tone } from '../../components/itr/ItrUi';
import { ErrorBanner, FINOBIX_SECONDARY_BTN_CLASS, Skeleton } from '../../components/ui';
import { formatRelativeTime } from '../../lib/date';
import { itrApi, itrKeys, type Paged } from '../../lib/itr';

type DocumentKind = NonNullable<ItrDocumentDto['kind']>;
type UploadBatch = { name: string; hasZip: boolean; documents: ItrDocumentDto[] };

const PROCESSING: Partial<Record<ItrDocumentDto['status'], string>> = {
  uploaded: 'Queued for processing',
  classifying: 'Identifying the document type',
  extracting: 'Extracting details',
  check1: 'Checking statement totals',
  check2: 'Reading the statement a second time',
  crosscheck: 'Cross-checking transactions',
  matching: 'Looking for payment matches',
};
const POLL_MS = 3000;

function fileSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function UploadSteps({ current, hasZip }: { current: number; hasZip: boolean }) {
  return (
    <ol className="grid grid-cols-1 gap-2 text-xs sm:grid-cols-3">
      {['Upload files', hasZip ? 'Unpack and save' : 'Save files', 'Process documents'].map((label, index) => (
        <li
          key={label}
          aria-current={index === current ? 'step' : undefined}
          className={`flex items-center gap-2 rounded-lg border px-3 py-2 font-medium ${
            index === current
              ? 'border-[var(--color-border-focus)] bg-[var(--color-surface)] text-[var(--color-ink-primary)]'
              : 'border-[var(--color-border-faded)] text-[var(--color-ink-secondary)]'
          }`}
        >
          {index < current ? (
            <Check className="size-4 shrink-0 text-[var(--color-positive-text)]" aria-hidden="true" />
          ) : index === current ? (
            <Loader2 className="size-4 shrink-0 motion-safe:animate-spin" aria-hidden="true" />
          ) : (
            <span className="size-4 shrink-0 text-center" aria-hidden="true">·</span>
          )}
          {index < current ? <span className="sr-only">Completed</span> : index > current ? <span className="sr-only">Waiting</span> : null}
          {label}
        </li>
      ))}
    </ol>
  );
}

function UploadProgress({ label, percent, detail }: { label: string; percent: number | null; detail?: string }) {
  return (
    <div>
      <div className="mb-2 flex flex-wrap justify-between gap-2 text-xs">
        <span role="status" className="font-semibold text-[var(--color-ink-primary)]">{label}</span>
        {detail ? <span className="font-num text-[var(--color-ink-secondary)]">{detail}</span> : null}
      </div>
      <progress
        aria-label={label}
        value={percent ?? undefined}
        max={100}
        className="block h-1.5 w-full overflow-hidden rounded-full bg-[var(--color-surface-muted)] accent-[var(--color-accent-navy)] [&::-moz-progress-bar]:bg-[var(--color-accent-navy)] [&::-webkit-progress-bar]:bg-[var(--color-surface-muted)] [&::-webkit-progress-value]:bg-[var(--color-accent-navy)]"
      />
    </div>
  );
}

function DocumentResult({
  doc, updating, locked, onKind,
}: {
  doc: ItrDocumentDto;
  updating: boolean;
  locked: boolean;
  onKind: (id: string, kind: DocumentKind) => void;
}) {
  const stage = PROCESSING[doc.status];
  const isStatement = doc.kind === 'statement';
  const wrongType = doc.kind === 'bill' && doc.status === 'needs_review'
    && /^(?:Statement document|Spreadsheet statement)\./.test(doc.error ?? '');
  const label = wrongType ? 'Statement detected'
    : stage ?? (doc.status === 'ready' ? 'Ready' : doc.status === 'error' ? 'Failed' : 'Needs review');
  const tone: Tone = stage ? 'info' : doc.status === 'ready' ? 'positive' : doc.status === 'error' ? 'danger' : 'warning';
  const details = wrongType ? 'Process this file as a statement to extract its transactions.'
    : doc.error ?? (isStatement && doc.status === 'needs_review' ? 'Open the statement to see what needs attention.' : null);
  const actionClass = `${FINOBIX_SECONDARY_BTN_CLASS} normal-case tracking-normal`;

  return (
    <li className="grid gap-3 px-4 py-3.5 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center">
      <div className="flex min-w-0 items-start gap-3">
        <span className="grid size-9 shrink-0 place-items-center rounded-lg border border-[var(--color-border-faded)] bg-[var(--color-surface-subtle)] text-[var(--color-ink-secondary)]">
          {stage || updating ? <Loader2 className="size-4 motion-safe:animate-spin" aria-hidden="true" /> : <FileText className="size-4" aria-hidden="true" />}
        </span>
        <div className="min-w-0">
          <p className="text-sm font-medium break-words text-[var(--color-ink-primary)]">{doc.filename}</p>
          <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[var(--color-ink-secondary)]">
            <Pill tone={updating ? 'info' : tone}>{updating ? 'Updating type' : label}</Pill>
            <span>{[doc.kind === 'bill' ? 'Bill' : isStatement ? 'Statement' : null, fileSize(doc.size), formatRelativeTime(doc.createdAt),
              doc.origin === 'capture' ? 'Receipt capture' : null].filter(Boolean).join(' · ')}</span>
          </div>
          {details ? (
            <p className={`mt-1.5 text-xs break-words ${doc.status === 'error' ? 'text-[var(--color-danger-text)]' : 'text-[var(--color-ink-secondary)]'}`}>
              {details}
            </p>
          ) : null}
        </div>
      </div>
      {!stage ? (
        <div className="flex flex-wrap items-center gap-2 sm:max-w-[20rem] sm:justify-end">
          {wrongType ? (
            <button type="button" className={actionClass} disabled={locked} onClick={() => onKind(doc.id, 'statement')}>
              Process as statement <ArrowRight className="size-3.5" aria-hidden="true" />
            </button>
          ) : (
            <>
              <select
                aria-label={`Document type for ${doc.filename}`}
                value={doc.kind ?? ''}
                disabled={locked}
                onChange={(event) => onKind(doc.id, event.target.value as DocumentKind)}
                className="h-[38px] rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-2.5 text-xs font-medium text-[var(--color-ink-primary)] disabled:opacity-60"
              >
                <option value="" disabled>Choose type</option>
                <option value="bill">Bill</option>
                <option value="statement">Statement</option>
              </select>
              {doc.status === 'error' ? (
                <button type="button" className={actionClass} disabled={locked || !doc.kind} onClick={() => doc.kind && onKind(doc.id, doc.kind)}>
                  Retry processing
                </button>
              ) : null}
              {doc.statementId ? (
                <Link to={`/itr/statements/${doc.statementId}?fy=${doc.fy}`} className={actionClass}>
                  {doc.status === 'needs_review' ? 'Review statement' : 'Open statement'} <ArrowRight className="size-3.5" aria-hidden="true" />
                </Link>
              ) : null}
              {doc.billIds.map((id, index) => (
                <Link key={id} to={`/itr?tab=bills&fy=${doc.fy}&bill=${encodeURIComponent(id)}`} className={actionClass}>
                  {doc.billIds.length > 1 ? `Open bill ${index + 1}` : doc.status === 'needs_review' ? 'Review bill' : 'Open bill'}
                  <ArrowRight className="size-3.5" aria-hidden="true" />
                </Link>
              ))}
            </>
          )}
        </div>
      ) : null}
    </li>
  );
}

export function UploadsPanel({ fy }: { fy: string }) {
  const client = useQueryClient();
  const [progress, setProgress] = useState<number | null>(null);
  const batchKey = [...itrKeys.documents(fy), 'latest'] as const;
  const { data: batch } = useQuery<UploadBatch>({ queryKey: batchKey, queryFn: skipToken });
  const recentKey = itrKeys.documents(fy);
  const recent = useQuery({
    queryKey: recentKey,
    queryFn: () => itrApi.documents({ fy, limit: 40 }),
    refetchInterval: (query) => query.state.data?.items.some((doc) => PROCESSING[doc.status]) ? POLL_MS : false,
  });

  const upload = useMutation({
    mutationFn: (files: File[]) => itrApi.uploadDocuments(fy, files, setProgress),
    onSuccess: (documents, files) => {
      client.setQueryData<UploadBatch>(batchKey, {
        name: files.length === 1 && files[0] ? files[0].name : `${files.length} files selected`,
        hasZip: files.some((file) => /\.zip$/i.test(file.name)),
        documents: [...new Map(documents.map((doc) => [doc.id, doc])).values()],
      });
      void client.invalidateQueries({ queryKey: itrKeys.all });
    },
    onError: () => { void client.invalidateQueries({ queryKey: recentKey }); },
  });
  const setKind = useMutation({
    mutationFn: ({ id, kind }: { id: string; kind: DocumentKind }) => itrApi.setDocumentKind(id, kind),
    onSuccess: (doc) => {
      client.setQueryData<Paged<ItrDocumentDto>>(recentKey, (prev) => prev && {
        ...prev, items: prev.items.map((item) => item.id === doc.id ? doc : item),
      });
      client.setQueryData(itrKeys.document(doc.id), doc);
      void client.invalidateQueries({ queryKey: itrKeys.all });
    },
  });

  const recentItems = recent.data?.items ?? [];
  const byId = new Map(recentItems.map((doc) => [doc.id, doc]));
  // An already uploaded file can be returned with an older ID outside the recent page.
  const older = useQueries({
    queries: (batch?.documents ?? []).filter((doc) => !byId.has(doc.id)).map((doc) => queryOptions({
      queryKey: itrKeys.document(doc.id),
      queryFn: () => itrApi.document(doc.id),
      initialData: doc,
      enabled: !recent.isFetching || recent.isSuccess,
      refetchInterval: (query) => query.state.data && PROCESSING[query.state.data.status] ? POLL_MS : false,
    })),
  });
  for (const query of older) if (query.data) byId.set(query.data.id, query.data);
  const results = (batch?.documents ?? []).map((doc) => byId.get(doc.id) ?? doc);
  const history = recentItems.filter((doc) => !results.some((result) => result.id === doc.id));
  const processing = results.filter((doc) => PROCESSING[doc.status]).length;
  const ready = results.filter((doc) => doc.status === 'ready').length;
  const review = results.filter((doc) => doc.status === 'needs_review').length;
  const failed = results.filter((doc) => doc.status === 'error').length;
  const uploadZip = upload.variables?.some((file) => /\.zip$/i.test(file.name)) ?? false;
  const uploadName = upload.variables?.length === 1 ? upload.variables[0]?.name : `${upload.variables?.length} files selected`;
  const transferComplete = progress === 100;
  const listError = recent.isError || older.some((item) => item.isError);

  const renderResults = (items: ItrDocumentDto[]) => (
    <ul className="divide-y divide-[var(--color-border-faded)] rounded-xl border border-[var(--color-border-faded)] bg-[var(--color-surface)]">
      {items.map((doc) => (
        <DocumentResult
          key={doc.id}
          doc={doc}
          locked={setKind.isPending}
          updating={setKind.isPending && setKind.variables.id === doc.id}
          onKind={(id, kind) => setKind.mutate({ id, kind })}
        />
      ))}
    </ul>
  );

  return (
    <section aria-labelledby="itr-upload-title" className="finobix-card space-y-4 p-4 sm:p-5">
      <h2 id="itr-upload-title" className="text-base font-semibold text-[var(--color-ink-primary)]">Upload bills and statements</h2>
      {upload.isPending ? (
        <div className="space-y-4 rounded-xl border border-[var(--color-border-faded)] bg-[var(--color-surface-subtle)] p-4">
          <div className="flex items-center gap-2 text-sm font-medium break-words text-[var(--color-ink-primary)]">
            {uploadZip ? <FileArchive className="size-5 shrink-0" aria-hidden="true" /> : <UploadCloud className="size-5 shrink-0" aria-hidden="true" />}
            <span className="min-w-0">{uploadName}</span>
          </div>
          <UploadSteps current={transferComplete ? 1 : 0} hasZip={uploadZip} />
          <UploadProgress
            label={transferComplete ? (uploadZip ? 'Unpacking the ZIP and saving its files' : 'Saving uploaded files') : 'Uploading files'}
            percent={transferComplete ? null : progress}
            detail={!transferComplete && progress !== null ? `${progress}%` : undefined}
          />
        </div>
      ) : (
        <Dropzone
          accept=".pdf,.png,.jpg,.jpeg,.webp,.heic,.heif,.docx,.xls,.xlsx,.csv,.txt,.zip"
          multiple
          onFiles={(files) => {
            setProgress(null);
            upload.mutate(files);
          }}
          title="Choose files or drop them here"
          hint="PDF, images, DOCX, XLS, XLSX, CSV, TXT or ZIP · Up to 40 documents, 25 MB each and 100 MB total."
        />
      )}

      {upload.isError ? <ErrorBanner title="Upload failed" message={errorText(upload.error, 'Could not upload the files. Choose them again to retry.')} /> : null}
      {setKind.isError ? <ErrorBanner title="Could not update this document" message={errorText(setKind.error, 'Try again shortly.')} /> : null}
      {listError ? (
        <ErrorBanner
          title="Could not refresh upload status"
          message="The results below may be out of date."
          onRetry={() => {
            void recent.refetch();
            for (const item of older) if (item.isError) void item.refetch();
          }}
        />
      ) : null}

      {batch && !upload.isPending ? (
        <div className="space-y-4 rounded-xl border border-[var(--color-border-faded)] bg-[var(--color-surface-subtle)] p-3 sm:p-4">
          <div className="flex items-center gap-3">
            <span className="grid size-10 shrink-0 place-items-center rounded-lg border border-[var(--color-border-faded)] bg-[var(--color-surface)] text-[var(--color-ink-secondary)]">
              {batch.hasZip ? <FileArchive className="size-5" aria-hidden="true" /> : <FileText className="size-5" aria-hidden="true" />}
            </span>
            <div className="min-w-0">
              <h3 className="text-sm font-semibold break-words text-[var(--color-ink-primary)]">{batch.name}</h3>
              <p className="text-xs text-[var(--color-ink-secondary)]">
                {results.length} document{results.length === 1 ? '' : 's'} in this upload
              </p>
            </div>
          </div>
          {processing ? <UploadSteps current={2} hasZip={batch.hasZip} /> : null}
          <UploadProgress
            label={processing ? 'Processing documents' : review || failed ? 'Processing finished · Some files need attention' : 'Processing complete'}
            percent={results.length ? (results.length - processing) / results.length * 100 : 0}
            detail={`${results.length - processing} of ${results.length} processed`}
          />
          <div className="flex flex-wrap gap-2" role="status">
            {processing ? <Pill tone="info">{processing} processing</Pill> : null}
            {ready ? <Pill tone="positive">{ready} ready</Pill> : null}
            {review ? <Pill tone="warning">{review} needs review</Pill> : null}
            {failed ? <Pill tone="danger">{failed} failed</Pill> : null}
          </div>
          {renderResults(results)}
        </div>
      ) : null}

      {recent.isLoading && !batch && !upload.isPending ? <Skeleton className="h-16 w-full" /> : null}
      {history.length ? (
        <details open={batch ? undefined : true} className="group">
          <summary className="mb-2 flex cursor-pointer list-none items-center gap-2 text-sm font-semibold text-[var(--color-ink-primary)] [&::-webkit-details-marker]:hidden">
            <ChevronDown className="size-4 -rotate-90 group-open:rotate-0" aria-hidden="true" />
            Recent uploads <span className="text-xs font-normal text-[var(--color-ink-secondary)]">{history.length}</span>
          </summary>
          {renderResults(history)}
        </details>
      ) : null}
    </section>
  );
}
