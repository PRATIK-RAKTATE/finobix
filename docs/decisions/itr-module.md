# ITR documents and statement reconciliation

ITR Help has been retired. The account export and deletion flows still cover previously stored records.

Original status **internal prototype**. The Stage 1 SOW change request is awaiting approval. `ITR_ENABLED` defaults to `false`. The prototype does not set a default financial year or assume a tax regime. The user chooses the FY for every scan and confirms suggested sections with their CA.

| Decision | Implementation |
| --- | --- |
| D1 · Gmail scope | Search all selected connected mailboxes for ITR candidates, including invoices, premium receipts, statements and income evidence such as Form 16. Each scan requires explicit consent. Gmail access stays read-only. |
| D2 · Modules | `email` owns Gmail and candidate mail storage. `itr` owns document processing, statements and reconciliation. The API is under `/v1/itr`. |
| D3 · Tenancy | Candidate messages, attachments, bills, runs, settings, statements, rows, mappings and matches are owned by the authenticated user. PDF passwords are encrypted with `CryptoService`. The settings form can clear them by sending an empty list. |
| D4 · Money | Persist and return INR as integer paise. Foreign bills keep the original ISO currency and its integer minor units. CSV uses decimal INR formatting. |
| D5 · Sources | Reconcile Finobix transactions and parsed statement rows. Prefer the Finobix record when both sources represent the same payment. Manual confirmations, rejections and ignored rows survive reruns. |
| D6 · Storage | The ITR grant uses the r2store `files` domain. Objects use the user's tenant scope and the `itr/docs`, `itr/text` and `itr/statements` prefixes. Development uses BlobStore's local fallback. |
| D7 · Brainer | Use `decisions.medium`, `vision.medium` and optional `text.high` escalation, with `decisions.low` for column mapping and ties. User-level logs contain usage and outcome metadata. The ITR budget uses a monthly per-user reservation and Brainer still applies its global budget. |
| D8 · Worker fairness | One MongoDB processing lease per user. Work claims rotate by last processed time, back off on provider throttling and share a MongoDB RPM bucket with finance. Finance has reserved capacity. Document batch uploads use a separate per-user lease to store originals and queue processing. Account deletion waits for both leases. |
| D9 · Retention | Disconnect stops future mailbox reads. Extracted records and cached originals stay available. Account deletion removes the ITR and candidate-mail rows and their stored objects. Account export includes bills, statements and parsed rows as JSON. |
| D10 · Dependencies | PDF text uses unpdf, DOCX uses mammoth, exports use archiver and spreadsheets use SheetJS's pinned CDN package. Canvas is optional and loaded when needed. Image processing additionally needs the Tesseract executable and English language data on the server. |

## Prototype setup

Set `ITR_ENABLED=true` on an internal server. Use `ITR_AI_MONTHLY_USD` to set the per-user monthly ceiling (default `0` = no limit since 10 Dec 2026: production has one user and the provider keys carry their own caps; spend is still counted per user on the admin AI cost page) and `AI_GLOBAL_RPM` to set the shared rate. Reserve sizes for low, medium and high calls are $0.01, $0.05 and $0.25 respectively, with reported or estimated cost used on settlement when available.

Use the existing Brainer configuration to set a global monthly budget and disable request, response, media and tool payload capture for the prototype. Brainer's captured payloads live outside the user-scoped ITR collections. The route seeder checks that payload capture is disabled before writing its routes.

```sh
node --env-file-if-exists=.env apps/server/scripts/seed-ai-routes.mjs
```

The script validates its configured model IDs against the provider catalog. Model IDs can be supplied through `ITR_DECISIONS_MODEL`, `ITR_VISION_MODEL` and `ITR_ESCALATION_MODEL`.

The model receives text with known password values, PANs and credential patterns masked. For images, Tesseract reads the original locally, and the server rasterizes redacted text to send to `vision.medium`. Image-derived bills require manual review. Without local OCR or canvas, the original remains available for manual review.

## Release dependencies

Complete the SOW change request, update the Gmail consent and privacy materials for attachment processing, and validate the intended tax regime and document set with the client. Run a financial year on a consented test mailbox and measure accuracy on about 50 labelled documents before considering bulk approval. The web UI contract is in the handoff brief.
