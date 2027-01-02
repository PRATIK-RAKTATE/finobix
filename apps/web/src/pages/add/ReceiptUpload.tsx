import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Camera, FileImage, ImagePlus, Trash2 } from 'lucide-react';
import { FINOBIX_PRIMARY_BTN_CLASS, FINOBIX_SECONDARY_BTN_CLASS } from '../../components/ui';
import { api, ApiClientError } from '../../lib/api';
import { queryKeys } from '../../lib/queries';
import { CaptureStatus } from './CaptureStatus';
import { Field, FormError, INPUT_CLASS } from './Field';

const ACCEPTED_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif'];
const ACCEPTED_IMAGE_EXTENSIONS = /\.(jpe?g|png|webp|heic|heif)$/i;
const MAX_IMAGE_SIZE = 10 * 1024 * 1024;

function formatSize(bytes: number): string {
  return bytes < 1024 * 1024
    ? `${Math.max(1, Math.round(bytes / 1024))} KB`
    : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export function ReceiptUpload({ active, onEnterManually }: { active: boolean; onEnterManually: () => void }) {
  const queryClient = useQueryClient();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const cameraInputRef = useRef<HTMLInputElement | null>(null);
  const chooseRef = useRef<HTMLButtonElement | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [previewFailed, setPreviewFailed] = useState(false);
  const [note, setNote] = useState('');
  const [idempotencyKey, setIdempotencyKey] = useState(() => crypto.randomUUID());
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [captureId, setCaptureId] = useState<string | null>(null);

  useEffect(() => {
    return () => {
      if (previewUrl) URL.revokeObjectURL(previewUrl);
    };
  }, [previewUrl]);

  const clearFile = () => {
    setFile(null);
    setPreviewUrl(null);
  };

  const mutation = useMutation({
    mutationFn: (image: File) => api.uploadImageCapture(image, note, idempotencyKey, setProgress),
    onSuccess: (capture) => {
      setCaptureId(capture.id);
      setIdempotencyKey(crypto.randomUUID());
      clearFile();
      setNote('');
      void queryClient.invalidateQueries({ queryKey: queryKeys.captures });
    },
    onError: (err) => {
      setError(err instanceof ApiClientError ? err.detail : 'Upload failed. Please try again.');
    },
    onSettled: () => setProgress(null),
  });
  const uploading = mutation.isPending;

  const selectFile = (next: File | null | undefined) => {
    if (!next || uploading) return;
    setError(null);
    if (next.size > MAX_IMAGE_SIZE) {
      setError('This image is too large. Choose one of 10 MB or less.');
      return;
    }
    if (!ACCEPTED_IMAGE_TYPES.includes(next.type) && !ACCEPTED_IMAGE_EXTENSIONS.test(next.name)) {
      setError('This file type does not work. Choose a JPEG, PNG, WebP or HEIC image.');
      return;
    }
    setFile(next);
    setPreviewUrl(URL.createObjectURL(next));
    setPreviewFailed(false);
    setIdempotencyKey(crypto.randomUUID());
    setCaptureId(null);
  };

  // A copied image can be pasted anywhere on this tab; pasted text still goes to the focused field.
  useEffect(() => {
    if (!active) return;
    const onPaste = (e: ClipboardEvent) => {
      const pasted = e.clipboardData?.files[0];
      if (!pasted) return;
      e.preventDefault();
      selectFile(pasted);
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  });

  const removeFile = () => {
    clearFile();
    setError(null);
    // The button that was pressed goes away with the image.
    window.setTimeout(() => chooseRef.current?.focus());
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (uploading) return;
    setError(null);
    if (!file) {
      setError('Choose a receipt image first.');
      chooseRef.current?.focus();
      return;
    }
    mutation.mutate(file);
  };

  return (
    <div className="space-y-5">
      <form onSubmit={handleSubmit} className="finobix-card-elevated space-y-5 p-4 sm:p-8">
        {[
          { ref: fileInputRef, camera: false },
          { ref: cameraInputRef, camera: true },
        ].map(({ ref, camera }) => (
          <input
            key={String(camera)}
            ref={ref}
            type="file"
            hidden
            aria-label={camera ? 'Receipt photo' : 'Receipt image'}
            accept={camera ? 'image/*' : `${ACCEPTED_IMAGE_TYPES.join(',')},.heic,.heif`}
            capture={camera ? 'environment' : undefined}
            onChange={(e) => {
              selectFile(e.target.files?.[0]);
              e.target.value = ''; // Lets the same file be chosen again.
            }}
          />
        ))}

        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragActive(true);
          }}
          onDragLeave={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragActive(false);
          }}
          onDrop={(e) => {
            e.preventDefault();
            setDragActive(false);
            selectFile(e.dataTransfer.files[0]);
          }}
          className={`rounded-[12px] border-2 border-dashed transition ${
            dragActive
              ? 'border-[#42C251] bg-[#42C251]/10'
              : 'border-[var(--color-border)] bg-[var(--color-surface-subtle)]'
          }`}
        >
          {file && previewUrl ? (
            <div className="flex flex-col items-center gap-4 p-4 sm:flex-row sm:gap-5 sm:p-5">
              {previewFailed ? (
                <div className="flex h-36 w-full shrink-0 flex-col items-center justify-center gap-2 rounded-[10px] bg-[var(--color-surface-muted)] text-xs text-[var(--color-ink-secondary)] sm:w-40">
                  <FileImage className="h-6 w-6" aria-hidden="true" />
                  No preview for this image
                </div>
              ) : (
                <img
                  src={previewUrl}
                  alt="Your receipt"
                  onError={() => setPreviewFailed(true)}
                  className="max-h-72 max-w-full rounded-[10px] object-contain shadow-subtle sm:max-h-52 sm:max-w-[45%]"
                />
              )}
              <div className="w-full min-w-0 flex-1">
                <p className="break-words text-sm font-semibold text-[var(--color-ink-primary)] [overflow-wrap:anywhere]">
                  {file.name}
                </p>
                <p className="mt-0.5 text-xs text-[var(--color-ink-secondary)]">{formatSize(file.size)}</p>
                <div className="mt-3 flex gap-2">
                  <button
                    type="button"
                    disabled={uploading}
                    onClick={() => fileInputRef.current?.click()}
                    className={`${FINOBIX_SECONDARY_BTN_CLASS} max-sm:h-[44px] max-sm:flex-1`}
                  >
                    Change
                  </button>
                  <button
                    type="button"
                    disabled={uploading}
                    onClick={removeFile}
                    className={`${FINOBIX_SECONDARY_BTN_CLASS} max-sm:h-[44px] max-sm:flex-1`}
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    Remove
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <div className="flex flex-col items-center px-4 py-8 text-center sm:py-10">
              <p className="text-base font-semibold text-[var(--color-ink-primary)]">Add a photo of your receipt</p>
              <p className="mt-1 text-sm text-[var(--color-ink-secondary)]">
                <span className="pointer-coarse:hidden">Drop it here, paste a copied image, or choose a file.</span>
                <span className="hidden pointer-coarse:inline">Payment screenshots work too.</span>
              </p>
              <div className="mt-5 flex w-full flex-col justify-center gap-2.5 sm:flex-row">
                {/* Phones and tablets only: a desktop browser opens the same file picker for both. */}
                <button
                  type="button"
                  onClick={() => cameraInputRef.current?.click()}
                  className={`${FINOBIX_SECONDARY_BTN_CLASS} hidden! h-[46px]! pointer-coarse:inline-flex!`}
                >
                  <Camera className="h-4 w-4" aria-hidden="true" />
                  Take photo
                </button>
                <button
                  ref={chooseRef}
                  type="button"
                  aria-describedby="receipt-formats"
                  onClick={() => fileInputRef.current?.click()}
                  className={`${FINOBIX_SECONDARY_BTN_CLASS} pointer-coarse:h-[46px]`}
                >
                  <ImagePlus className="h-4 w-4" aria-hidden="true" />
                  Choose image
                </button>
              </div>
              <p id="receipt-formats" className="mt-4 text-xs text-[var(--color-ink-secondary)]">
                JPEG, PNG, WebP or HEIC, up to 10 MB
              </p>
            </div>
          )}
        </div>

        <Field id="receipt-note" label="Note" optional>
          {(props) => (
            <input
              {...props}
              type="text"
              maxLength={500}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Paid with HDFC credit card"
              className={INPUT_CLASS}
            />
          )}
        </Field>

        {error ? <FormError message={error} /> : null}

        {progress !== null ? (
          <div className="space-y-1.5">
            <div className="flex justify-between text-xs text-[var(--color-ink-secondary)]">
              <span id="receipt-progress-label">Uploading…</span>
              <span className="font-num">{progress}%</span>
            </div>
            <div
              role="progressbar"
              aria-labelledby="receipt-progress-label"
              aria-valuenow={progress}
              aria-valuemin={0}
              aria-valuemax={100}
              className="h-2 overflow-hidden rounded-full bg-[var(--color-surface-muted)]"
            >
              <div className="h-full bg-[#42C251] transition-all" style={{ width: `${progress}%` }} />
            </div>
          </div>
        ) : null}

        <button
          type="submit"
          disabled={uploading}
          className={`${FINOBIX_PRIMARY_BTN_CLASS} max-sm:h-[48px] max-sm:w-full sm:ml-auto sm:flex sm:px-6`}
        >
          {uploading ? 'Uploading…' : 'Add from receipt'}
        </button>
      </form>

      {captureId ? <CaptureStatus key={captureId} captureId={captureId} onEnterManually={onEnterManually} /> : null}
    </div>
  );
}
