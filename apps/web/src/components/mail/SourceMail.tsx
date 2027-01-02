import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ErrorBanner, Skeleton } from '../ui';
import { api, ApiClientError, type ApiEmailDetail } from '../../lib/api';
import { formatIstDateTime } from '../../lib/date';
import { mailApi, type MailMessage } from '../../lib/mail';
import { MailContent } from './MailContent';

/** Stored mail for a transaction, the one it was read from first; else the text the email sync kept. */
async function findSourceMail(transactionId: string): Promise<{ messages: MailMessage[]; email: ApiEmailDetail | null }> {
  const messages = await mailApi.list({ transactionId, limit: 10 }).then(
    (r) => r.items,
    (err) => {
      // The server runs without the full-mailbox store.
      if (err instanceof ApiClientError && err.status === 404) return [];
      throw err;
    },
  );
  if (messages.length) {
    const rank = (m: MailMessage) => (m.posting?.transaction === 'created' ? 0 : 1);
    return { messages: messages.sort((a, b) => rank(a) - rank(b)), email: null };
  }
  const [found] = (await api.getEmails({ transactionId, limit: 1 })).items;
  return { messages, email: found ? await api.getEmail(found.id) : null };
}

function MailHeader({ subject, from, date }: { subject: string | null; from: string; date: string }) {
  return (
    <header>
      <h3 className="break-words text-sm font-semibold text-[var(--color-ink-primary)]">{subject || '(no subject)'}</h3>
      <p className="mt-0.5 break-words text-xs text-[var(--color-ink-secondary)]">
        {from} · {formatIstDateTime(date)}
      </p>
    </header>
  );
}

/** One stored email, read in place. */
export function StoredMail({ id }: { id: string }) {
  const gone = (error: unknown) => error instanceof ApiClientError && error.status === 404;
  const q = useQuery({ queryKey: ['mail', 'message', id], queryFn: () => mailApi.get(id), retry: (n, error) => !gone(error) && n < 1 });
  if (gone(q.error)) return <p className="text-sm text-[var(--color-ink-secondary)]">This email is not in Finobix any more. It was probably deleted.</p>;
  if (q.isError) return <ErrorBanner message="Could not load this email." onRetry={() => void q.refetch()} />;
  if (!q.data) return <Skeleton className="h-64 w-full" />;
  return (
    <>
      <MailHeader subject={q.data.subject} from={q.data.from || q.data.fromEmail} date={q.data.date} />
      <MailContent mail={q.data} original />
    </>
  );
}

/** The email a transaction was read from, with any receipts linked to it. */
export function SourceMail({ transactionId }: { transactionId: string }) {
  const [picked, setPicked] = useState<string | null>(null);
  const q = useQuery({ queryKey: ['mail', 'transaction', transactionId], queryFn: () => findSourceMail(transactionId) });

  if (q.isError) return <ErrorBanner message="Could not load the email." onRetry={() => void q.refetch()} />;
  if (!q.data) return <Skeleton className="h-64 w-full" />;

  const { messages, email } = q.data;
  const current = messages.find((m) => m.id === picked) ?? messages[0];
  if (current) {
    return (
      <div className="space-y-4">
        {messages.length > 1 ? (
          <div className="flex flex-wrap gap-2" role="group" aria-label="Emails for this payment">
            {messages.map((m, i) => (
              <button
                key={m.id}
                type="button"
                aria-pressed={m.id === current.id}
                onClick={() => setPicked(m.id)}
                title={m.subject}
                className={`max-w-full truncate rounded-[8px] border border-[var(--color-border-faded)] px-2.5 py-1 text-xs font-semibold text-[var(--color-ink-primary)] ${
                  m.id === current.id ? 'bg-[var(--color-surface-subtle)]' : 'opacity-60 hover:opacity-100'
                }`}
              >
                {i + 1}. {m.fromEmail}
              </button>
            ))}
          </div>
        ) : null}
        <StoredMail key={current.id} id={current.id} />
      </div>
    );
  }
  if (email) {
    return (
      <div className="space-y-4">
        <MailHeader subject={email.subject} from={email.sender} date={email.receivedAt} />
        <pre className="max-h-[55vh] overflow-auto whitespace-pre-wrap break-words rounded-[10px] border border-[var(--color-border-faded)] bg-[var(--color-surface-subtle)] p-3.5 text-[12px] leading-relaxed text-[var(--color-ink-primary)]">
          {email.body || 'Finobix no longer keeps the text of this email.'}
        </pre>
      </div>
    );
  }
  return <p className="text-sm text-[var(--color-ink-secondary)]">Finobix no longer has this email. You can still find it in your Gmail.</p>;
}
