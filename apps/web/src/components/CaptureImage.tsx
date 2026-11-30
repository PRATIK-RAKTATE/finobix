import { useEffect, useState } from 'react';
import { ImageOff, Maximize2, X } from 'lucide-react';
import { api } from '../lib/api';
import { Skeleton } from './ui';

/**
 * Fetches a capture's image using the authenticated fetch wrapper (Bearer token)
 * and renders it via an object URL, cleaning up on unmount.
 */
export function CaptureImage({ captureId, className = '' }: { captureId: string; className?: string }) {
  const [objectUrl, setObjectUrl] = useState<string | null>(null);
  const [error, setError] = useState(false);
  const [loading, setLoading] = useState(true);
  const [zoomOpen, setZoomOpen] = useState(false);

  useEffect(() => {
    let active = true;
    let createdUrl: string | null = null;
    setLoading(true);
    setError(false);

    api
      .getCaptureImageBlob(captureId)
      .then((blob) => {
        if (!active) return;
        createdUrl = URL.createObjectURL(blob);
        setObjectUrl(createdUrl);
      })
      .catch(() => {
        if (active) setError(true);
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
      if (createdUrl) URL.revokeObjectURL(createdUrl);
    };
  }, [captureId]);

  if (loading) {
    return <Skeleton className={`h-44 w-full ${className}`} />;
  }

  if (error || !objectUrl) {
    return (
      <div
        className={`flex h-40 w-full flex-col items-center justify-center rounded-[10px] border border-[var(--color-border-faded)] bg-[var(--color-surface-subtle)] text-[var(--color-ink-soft)] ${className}`}
      >
        <ImageOff className="mb-1.5 h-6 w-6" />
        <span className="text-xs">Receipt image unavailable</span>
      </div>
    );
  }

  return (
    <>
      <div
        className={`group relative overflow-hidden rounded-[10px] border border-[var(--color-border-faded)] bg-[var(--color-surface-subtle)] ${className}`}
      >
        <img
          src={objectUrl}
          alt="Uploaded receipt"
          className="max-h-64 w-full cursor-pointer object-contain"
          onClick={() => setZoomOpen(true)}
        />
        <button
          type="button"
          onClick={() => setZoomOpen(true)}
          className="absolute right-2 bottom-2 flex items-center gap-1 rounded-[6px] bg-[#20294C]/85 px-2.5 py-1 text-xs font-semibold text-white transition hover:bg-[#20294C]"
        >
          <Maximize2 className="h-3.5 w-3.5" />
          Zoom
        </button>
      </div>

      {zoomOpen ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#20294C]/85 p-4 backdrop-blur-xs"
          onClick={() => setZoomOpen(false)}
        >
          <button
            type="button"
            onClick={() => setZoomOpen(false)}
            className="absolute top-4 right-4 rounded-full bg-white/15 p-2 text-white hover:bg-white/25"
            aria-label="Close image preview"
          >
            <X className="h-5 w-5" />
          </button>
          <img
            src={objectUrl}
            alt="Uploaded receipt full view"
            className="max-h-[90vh] max-w-[95vw] rounded-[10px] object-contain"
            onClick={(e) => e.stopPropagation()}
          />
        </div>
      ) : null}
    </>
  );
}
