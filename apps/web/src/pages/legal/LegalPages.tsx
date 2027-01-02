import type { ReactNode } from 'react';
import { Link } from 'react-router';

const UPDATED = '2 January 2027';
/** Set VITE_SUPPORT_EMAIL at build time to show a contact address. */
const SUPPORT_EMAIL = (import.meta.env.VITE_SUPPORT_EMAIL as string | undefined)?.trim();

function Contact() {
  return SUPPORT_EMAIL ? (
    <a href={`mailto:${SUPPORT_EMAIL}`} className="font-semibold underline">{SUPPORT_EMAIL}</a>
  ) : (
    <>the support email shown on Google&apos;s sign-in screen when you connect Gmail</>
  );
}

function LegalLayout({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="min-h-dvh bg-[var(--color-canvas,var(--color-surface-subtle))] px-4 py-10 text-[var(--color-ink-primary)]">
      <article className="mx-auto max-w-3xl space-y-6 rounded-[14px] border border-[var(--color-border-faded)] bg-[var(--color-surface)] p-6 text-sm leading-6 shadow-card sm:p-10">
        <header className="space-y-1">
          <Link to="/login" className="text-xs font-semibold uppercase tracking-[0.06em] text-[var(--color-ink-secondary)] hover:underline">
            Finobix
          </Link>
          <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
          <p className="text-xs text-[var(--color-ink-secondary)]">Last updated {UPDATED}</p>
        </header>
        {children}
        <footer className="flex gap-4 border-t border-[var(--color-border-faded)] pt-4 text-xs text-[var(--color-ink-secondary)]">
          <Link to="/privacy" className="hover:underline">Privacy policy</Link>
          <Link to="/terms" className="hover:underline">Terms of service</Link>
          <Link to="/login" className="hover:underline">Sign in</Link>
        </footer>
      </article>
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-2">
      <h2 className="text-base font-semibold">{title}</h2>
      {children}
    </section>
  );
}

const list = 'list-disc space-y-1 pl-5';

export function PrivacyPage() {
  return (
    <LegalLayout title="Privacy policy">
      <p>
        Finobix is a personal finance ledger. It builds your list of payments, bills and receipts from your bank SMS, your Gmail
        and what you add yourself, and helps you collect the documents you need for your income-tax return. This page explains
        what Finobix reads, where it keeps it, who processes it, and how you delete it.
      </p>

      <Section title="What we collect">
        <ul className={list}>
          <li><strong>Your account:</strong> email address, name, and a hashed password.</li>
          <li><strong>Bank SMS</strong> (Android app, with your permission): bank and card alerts, used to record transactions.</li>
          <li>
            <strong>Gmail</strong> (only after you connect it and allow access): with Google&apos;s read-only Gmail permission
            (<code>gmail.readonly</code>), Finobix downloads the messages in your mailbox from 1 December 2026 onwards and new messages
            as they arrive: sender, recipients, subject, date, labels, the message body and attachments. Spam, trash and drafts are skipped.
            Older messages downloaded before this start date was set are kept until you delete them.
          </li>
          <li><strong>What you add:</strong> manual entries, receipt photos, pasted text, uploaded bank or card statements and bills, and PDF passwords you save (stored encrypted).</li>
        </ul>
      </Section>

      <Section title="How we use it">
        <ul className={list}>
          <li>To summarize and sort each email (for example: bank alert, bill, receipt, newsletter) so you can see which mail is about money.</li>
          <li>To read the payment in finance emails and their attachments (amount, date, merchant, invoice number, GST) and add it to your transactions for you to confirm.</li>
          <li>To find the bill or receipt behind a line on your bank or card statement, and to prepare documents for your income-tax return.</li>
          <li>To show you your own data in the Finobix app. We do not use your data for advertising, and we do not sell it.</li>
        </ul>
      </Section>

      <Section title="AI processing">
        <p>
          Summaries, sorting and payment reading are done by AI models. To do this, Finobix sends the text of your emails and, for
          scanned bills, images of the pages, to AI model providers through our AI service, only to get the answer back for you.
          Known passwords, PAN and similar identifiers are masked before text is sent where Finobix can detect them. Finobix does not
          use your data to train AI models. A log of each AI request (without images) is kept for up to 90 days so you can see it on
          the AI activity page.
        </p>
      </Section>

      <Section title="Google user data">
        <p>
          Finobix&apos;s use and transfer of information received from Google APIs adheres to the{' '}
          <a className="font-semibold underline" href="https://developers.google.com/terms/api-services-user-data-policy" target="_blank" rel="noreferrer">
            Google API Services User Data Policy
          </a>
          , including the Limited Use requirements. Gmail data is used only to provide the features described here to you. It is
          not used for advertising, not sold, and not read by people except when you ask us for help with a specific message, when
          it is needed for security or to comply with the law. Finobix only reads Gmail: it never sends, deletes or changes your email.
        </p>
      </Section>

      <Section title="Where it is stored">
        <ul className={list}>
          <li>Account data, transactions, and email text up to 8 KB per message: MongoDB Atlas.</li>
          <li>Larger email bodies, attachments, receipts and statements: Cloudflare R2 object storage.</li>
          <li>The Finobix server runs on a Hostinger virtual server, reached through Cloudflare. Data is encrypted in transit (HTTPS). Gmail access tokens and saved PDF passwords are stored encrypted.</li>
        </ul>
        <p>These providers process the data only to host and run Finobix for us.</p>
      </Section>

      <Section title="Keeping and deleting your data">
        <ul className={list}>
          <li>Your data is kept until you delete it.</li>
          <li>On the Mails tab you can delete any single email, or delete all non-financial mail at once. Deleted mail is removed from our database and storage and is not downloaded again.</li>
          <li>You can disconnect Gmail in Settings, and remove Finobix&apos;s access at any time in your Google Account under Security → Third-party apps with account access.</li>
          <li>Deleting your Finobix account (Settings) removes your transactions, stored mail, attachments, documents and settings. You can also export your data from Settings.</li>
        </ul>
      </Section>

      <Section title="Children">
        <p>Finobix is not meant for anyone under 18.</p>
      </Section>

      <Section title="Changes and contact">
        <p>
          If this policy changes, we will update the date above and tell you in the app before the change affects data already
          collected. Questions or requests: <Contact />.
        </p>
      </Section>
    </LegalLayout>
  );
}

export function TermsPage() {
  return (
    <LegalLayout title="Terms of service">
      <p>By creating a Finobix account or using the app you agree to these terms.</p>

      <Section title="The service">
        <p>
          Finobix records your transactions from bank SMS, Gmail and your own entries, reads bills and receipts with AI, and helps
          you gather documents for your income-tax return. Features may change while Finobix is in early access.
        </p>
      </Section>

      <Section title="Your account">
        <ul className={list}>
          <li>Keep your password safe; you are responsible for activity on your account.</li>
          <li>Connect only mailboxes and phones that are yours, or that you are allowed to use.</li>
          <li>Do not misuse the service, try to reach other users&apos; data, or interfere with how it runs.</li>
        </ul>
      </Section>

      <Section title="Not financial or tax advice">
        <p>
          Amounts, categories and documents found by Finobix, including by AI, can be wrong or incomplete. Check them before you rely
          on them. Finobix does not give financial, legal or tax advice, and you remain responsible for your tax return and for what
          you file. Transactions read by AI are added to your totals automatically; you can correct or delete them.
        </p>
      </Section>

      <Section title="Your data">
        <p>
          Your data stays yours. We use it only to run Finobix for you, as described in the{' '}
          <Link to="/privacy" className="font-semibold underline">privacy policy</Link>. You can export or delete it at any time.
        </p>
      </Section>

      <Section title="Availability and liability">
        <p>
          Finobix is provided &quot;as is&quot;. We work to keep it available and correct but cannot promise it will be uninterrupted
          or error-free. To the extent the law allows, we are not liable for indirect losses, or for decisions made on the basis of
          data shown in the app.
        </p>
      </Section>

      <Section title="Ending your use">
        <p>
          You can stop using Finobix and delete your account at any time. We may suspend accounts that break these terms. These terms
          are governed by the laws of India.
        </p>
      </Section>

      <Section title="Contact">
        <p>Questions about these terms: <Contact />.</p>
      </Section>
    </LegalLayout>
  );
}
