import { useRef, useState, type FormEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ClipboardPaste } from 'lucide-react';
import { FINOBIX_PRIMARY_BTN_CLASS, FINOBIX_SECONDARY_BTN_CLASS } from '../../components/ui';
import { api, ApiClientError } from '../../lib/api';
import { queryKeys } from '../../lib/queries';
import { CaptureStatus } from './CaptureStatus';
import { Field, FormError, INPUT_CLASS, INVALID_CLASS, TEXTAREA_CLASS } from './Field';

const MAX_TEXT = 20_000;
// Firefox before 125 and pages without https have no clipboard reading.
const CAN_READ_CLIPBOARD = typeof navigator.clipboard?.readText === 'function';

export function PasteText({ onEnterManually }: { onEnterManually: () => void }) {
  const queryClient = useQueryClient();
  const textRef = useRef<HTMLTextAreaElement | null>(null);
  const noteRef = useRef<HTMLInputElement | null>(null);
  const [text, setText] = useState('');
  const [note, setNote] = useState('');
  const [idempotencyKey, setIdempotencyKey] = useState(() => crypto.randomUUID());
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [captureId, setCaptureId] = useState<string | null>(null);

  const changeText = (value: string) => {
    setText(value);
    setFieldErrors(({ text: _cleared, ...rest }) => rest);
  };

  const showTextError = (message: string) => {
    setFieldErrors({ text: message });
    textRef.current?.focus();
  };

  const mutation = useMutation({
    mutationFn: () => api.createTextCapture({ text, note }, idempotencyKey),
    onSuccess: (capture) => {
      setCaptureId(capture.id);
      setIdempotencyKey(crypto.randomUUID());
      setText('');
      setNote('');
      setFieldErrors({});
      setFormError(null);
      void queryClient.invalidateQueries({ queryKey: queryKeys.captures });
    },
    onError: (err) => {
      if (err instanceof ApiClientError) {
        setFieldErrors(err.fieldErrors);
        setFormError(err.detail);
        if (err.fieldErrors.text) textRef.current?.focus();
        else if (err.fieldErrors.note) noteRef.current?.focus();
      } else {
        setFormError('Could not send the text. Please try again.');
      }
    },
  });

  const pasteFromClipboard = async () => {
    try {
      const copied = await navigator.clipboard.readText();
      if (!copied.trim()) {
        showTextError('There is no copied text. Copy the message first.');
        return;
      }
      changeText(copied.slice(0, MAX_TEXT));
      textRef.current?.focus();
    } catch {
      showTextError('Your browser did not allow this. Paste into the box instead.');
    }
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (mutation.isPending) return;
    setFieldErrors({});
    setFormError(null);
    if (text.trim().length < 3) {
      showTextError('Paste the message first.');
      return;
    }
    mutation.mutate();
  };

  return (
    <div className="space-y-5">
      <form onSubmit={handleSubmit} noValidate className="finobix-card-elevated space-y-5 p-4 sm:p-8">
        <div className="relative">
          <Field
            id="capture-text"
            label="Message"
            error={fieldErrors.text}
            hint={
              <>
                <p>
                  Bank SMS, UPI confirmations, emails and receipt text all work. Paste one payment at a time. Example:
                </p>
                <p className="mt-2 rounded-[8px] bg-[var(--color-surface-subtle)] px-3 py-2.5 leading-relaxed">
                  Rs.450.00 debited from A/c XX1234 on 12-12-26 to SWIGGY via UPI.
                </p>
                {text.length > MAX_TEXT * 0.9 ? (
                  <p className="font-num mt-2">
                    {text.length.toLocaleString('en-IN')} of {MAX_TEXT.toLocaleString('en-IN')} characters
                  </p>
                ) : null}
              </>
            }
          >
            {(props) => (
              <textarea
                {...props}
                ref={textRef}
                rows={5}
                aria-required="true"
                value={text}
                onChange={(e) => changeText(e.target.value)}
                maxLength={MAX_TEXT}
                placeholder="Paste the message here"
                className={`mt-5 block ${TEXTAREA_CLASS} ${INVALID_CLASS}`}
              />
            )}
          </Field>
          {CAN_READ_CLIPBOARD ? (
            <button
              type="button"
              onClick={() => void pasteFromClipboard()}
              className={`${FINOBIX_SECONDARY_BTN_CLASS} absolute -top-3 right-0`}
            >
              <ClipboardPaste className="h-3.5 w-3.5" aria-hidden="true" />
              Paste
            </button>
          ) : null}
        </div>

        <Field id="text-note" label="Note" optional error={fieldErrors.note}>
          {(props) => (
            <input
              {...props}
              ref={noteRef}
              type="text"
              maxLength={500}
              value={note}
              onChange={(e) => {
                setNote(e.target.value);
                setFieldErrors(({ note: _cleared, ...rest }) => rest);
              }}
              placeholder="Lunch with team"
              className={`${INPUT_CLASS} ${INVALID_CLASS}`}
            />
          )}
        </Field>

        {formError ? <FormError message={formError} /> : null}

        <button
          type="submit"
          disabled={mutation.isPending}
          className={`${FINOBIX_PRIMARY_BTN_CLASS} max-sm:h-[48px] max-sm:w-full sm:ml-auto sm:flex sm:px-6`}
        >
          {mutation.isPending ? 'Sending…' : 'Add from text'}
        </button>
      </form>

      {captureId ? (
        <CaptureStatus
          key={captureId}
          captureId={captureId}
          onEnterManually={onEnterManually}
          // Never over something typed since.
          onReuseText={
            text
              ? undefined
              : (previous) => {
                  changeText(previous);
                  textRef.current?.focus();
                }
          }
        />
      ) : null}
    </div>
  );
}
