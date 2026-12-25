import { useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Upload } from 'lucide-react';
import { MAX_STATEMENT_BYTES } from '@finobix/constants';
import type { StatementUpload } from '@finobix/contracts';
import { getToken, request } from '../../lib/api';
import { FINOBIX_PRIMARY_BTN_CLASS } from '../ui';

/** Drop zone for statement PDFs, with the result per file. */
export function StatementUploader() {
  const queryClient = useQueryClient();
  const fileInput = useRef<HTMLInputElement>(null);
  const uploading = useRef(false);
  const [progress, setProgress] = useState<{ completed: number; total: number } | null>(null);
  const [feedback, setFeedback] = useState<{ saved: number; errors: string[] } | null>(null);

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
        if (saved) await queryClient.invalidateQueries({ queryKey: ['statement-uploads'] });
      }
    } finally {
      uploading.current = false;
      setProgress(null);
    }
  }

  return (
    <div className="space-y-6">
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
    </div>
  );
}
