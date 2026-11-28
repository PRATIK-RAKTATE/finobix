# API Contract and Engineering Standards

## 1. Executive summary

Use a contract-first development process for HTTP APIs across web and mobile clients, backend services, and third-party integrations. The reviewed, version-controlled OpenAPI document is the source of truth for each service’s HTTP contract. Shared conventions govern the API lifecycle, including validation, security, observability, reliability, versioning, and compatibility. Each operation defines its business payload and follows the semantics of its protocol.

| Component | Standard or candidate |
| --- | --- |
| API specification | OpenAPI |
| Data format | JSON by default for REST APIs |
| Schema validation | JSON Schema Draft 2020-12, using the applicable OpenAPI dialect |
| Error response | RFC 9457 Problem Details |
| Authentication | OAuth 2.0 and OpenID Connect where applicable, or the approved session or service authentication scheme |
| Distributed tracing | W3C Trace Context |
| Observability | OpenTelemetry |
| Documentation | Swagger UI or Redoc |
| Contract linting | Spectral |
| Contract testing | Schemathesis for schema-based testing and Pact where consumer-driven tests are needed |
| API design and enforcement | Contract-first design, CI/CD checks, and runtime validation |

HTTP REST/JSON is the primary protocol. Apply protocol-specific conventions to streaming, webhooks, RPC, and event-driven interfaces where they exist. The Stage 1 endpoint scope and design remain governed by the project requirements. The examples below illustrate conventions. [Stage 1 technical requirements](../TRD/trd.md#4-logical-data-model-and-api-contracts)

## 2. Centralized API contract architecture

| Layer | Responsibility |
| --- | --- |
| Organization API engineering standard | Define design, security, reliability, review, and governance rules. |
| Central API contract registry | Store version-controlled service contracts, shared schemas and headers, security schemes, and reusable responses. Publish immutable versioned bundles. |
| Runtime and delivery tooling | Apply validation, authentication and authorization, error formatting, telemetry, SDK generation, and CI/CD checks. |
| Consumers and integrations | Use the published contract for web, mobile, service-to-service traffic, and third-party boundaries. Map external provider contracts to the application’s own contracts. |
| Centralized observability | Correlate logs, traces, metrics, audits, and alerts across requests and background work. |

Maintain one organizational standard and modular, service-owned OpenAPI documents. Use **OpenAPI 3.1.2** as the initial compatibility baseline. OpenAPI 3.2.1 is also published. Confirm support across validators, bundlers, documentation renderers, and SDK generators before adopting a different version. [OpenAPI 3.1.2](https://spec.openapis.org/oas/v3.1.2.html) · [OpenAPI 3.2.1](https://spec.openapis.org/oas/v3.2.1.html)

## 3. Master guideline index

| No. | Standard | What to define |
| --- | --- | --- |
| **A** | **API design** | |
| 01 | API architecture | REST, RPC, streaming, and webhooks |
| 02 | URL conventions | Resource names and hierarchy |
| 03 | HTTP methods | GET, POST, PUT, PATCH, and DELETE |
| 04 | HTTP status codes | Status usage and required headers |
| 05 | Naming conventions | Fields, parameters, and operation IDs |
| 06 | API versioning | Versioning and compatibility rules |
| 07 | Content negotiation | JSON, multipart, binary, and server-sent events |
| **B** | **Request and response** | |
| 08 | Request structure | Body, headers, query, and path |
| 09 | Success response | Envelope and protocol-specific conventions |
| 10 | Error response | Standardized problem details |
| 11 | Error code registry | Stable machine-readable codes |
| 12 | Data types | IDs, dates, currency, enums, and nulls |
| 13 | Request validation | Schema and business validation |
| 14 | Response validation | Status, headers, media type, and schema compliance |
| 15 | Pagination | Cursor and offset conventions |
| 16 | Filtering and searching | Allowed operators and fields |
| 17 | Sorting | Syntax, allowlists, and stable ordering |
| 18 | Bulk operations | Partial failures, atomicity, and batch limits |
| **C** | **Security** | |
| 19 | Authentication | Tokens, sessions, and API keys where applicable |
| 20 | Authorization | Roles, attributes, scopes, and permissions |
| 21 | Resource ownership | Object-level access checks |
| 22 | Tenant isolation | Boundaries derived from trusted identity |
| 23 | Input sanitization | Schema validation, allowlists, and injection prevention |
| 24 | Data protection | Encryption, masking, and redaction |
| 25 | Rate limiting | Quotas and abuse protection |
| 26 | CORS and CSRF | Browser security controls |
| 27 | Replay protection | Nonces, signatures, and idempotency |
| 28 | Secrets management | Rotation and credential storage |
| **D** | **Reliability and performance** | |
| 29 | Idempotency | Duplicate operation prevention |
| 30 | Timeout policy | Request and dependency deadlines |
| 31 | Retry policy | Backoff, jitter, and retry limits |
| 32 | Caching | ETag and Cache-Control |
| 33 | Concurrency control | Optimistic locking and preconditions |
| 34 | Async operations | Jobs, queues, and status polling |
| 35 | Webhook standards | Signing, retries, and delivery semantics |
| 36 | Failure handling | Circuit breakers and graceful degradation |
| 37 | Resource limits | Payload, upload, and query limits |
| **E** | **Observability and debugging** | |
| 38 | Request identification | Unique request IDs |
| 39 | Distributed tracing | Trace and span IDs |
| 40 | Structured logging | Common JSON log schema |
| 41 | Audit logging | Security and sensitive business actions |
| 42 | Metrics | Latency, traffic, errors, and saturation |
| 43 | Health checks | Liveness, readiness, and startup |
| **F** | **Governance and development** | |
| 44 | Contract ownership | Owner and approval process |
| 45 | API documentation | OpenAPI and examples |
| 46 | Contract testing | Consumer and provider tests |
| 47 | Breaking-change detection | Automated comparison against a released baseline |
| 48 | CI/CD enforcement | Required quality gates |
| 49 | API lifecycle | Experimental, active, deprecated, and retired |
| 50 | SDK generation | Type-safe clients and versioning |

## 4. URL and naming conventions

| Rule | Standard example |
| --- | --- |
| Base URL | `https://api.example.com/v1` |
| Resource naming | `/users`, `/transactions` |
| Nested resources | `/users/{userId}/accounts` where the parent is material to the operation |
| URL words | Lowercase `kebab-case` |
| JSON properties and query parameters | `camelCase` |
| Error codes | `UPPER_SNAKE_CASE` |
| Operation IDs | Stable and unique within the API, such as `createTransaction` |
| Boolean fields | `isActive`, `hasAccess` |
| Date-time | RFC 3339, with UTC used for emitted event instants |
| Resource identifiers | Opaque strings, including UUIDv7 where selected |

Model paths around resources. Use `GET` for reads, `POST` for creation or processing requests, `PUT` for replacement of a known resource, `PATCH` for documented partial updates, and `DELETE` for removal. Define the patch media type and the meaning of omitted fields and explicit `null`. Select status codes and headers according to HTTP semantics. [RFC 9110 HTTP Semantics](https://www.rfc-editor.org/rfc/rfc9110.html) · [RFC 5789 PATCH](https://www.rfc-editor.org/rfc/rfc5789.html)

Use `/v1` for the public API major version by default. Track the OpenAPI specification version, contract release version, and application build version independently. Review compatibility against a published contract and the consuming Android and web versions. Treat removals, renamed fields, type changes, new required request inputs, and changes to documented behavior as breaking. Check enum additions against generated clients with exhaustive handling. Document a migration path and sunset date before retiring a public version.

## 5. Standard request

| Header | Requirement | Purpose |
| --- | --- | --- |
| `Authorization` | Required where the declared authentication scheme uses it | Access token or other approved credential |
| `Content-Type` | Required for an operation body | Request media type |
| `Accept` | Recommended | Acceptable response media types |
| `X-Request-ID` | Optional inbound | Request identification, subject to validation |
| `traceparent` | When tracing across a supported boundary | W3C trace context |
| `tracestate` | Optional | Additional W3C vendor context |
| `Idempotency-Key` | Required for designated writes | Duplicate prevention |
| `Accept-Language` | Optional where localization is supported | Language preference |
| `If-Match` | Conditional | Concurrency protection |
| `If-None-Match` | Optional where supported | Cache or creation precondition |

Put authenticated identity in credentials, operational metadata in headers, and business data in the request body. Define supported media types per operation. Use `415` for an unsupported request media type and document `406` where the server enforces response content negotiation. Keep GET filters in path and query parameters.

```http
POST /v1/transactions HTTP/1.1
Host: api.example.com
Authorization: Bearer <access_token>
Content-Type: application/json
Accept: application/json, application/problem+json
Idempotency-Key: txn_5a8c93f2

{
  "accountId": "acc_12345",
  "amountMinor": 150000,
  "currency": "INR",
  "category": "FOOD",
  "description": "Restaurant payment"
}
```

## 6. Standard success response

Use the common `data` envelope for ordinary JSON business responses. Return `201 Created` when a resource is created and include `Location` for the resource in the example below. Use `202 Accepted` for accepted asynchronous work with a documented status reference. Use an empty response body for `204 No Content` and `304 Not Modified`. Follow the relevant protocol for file downloads, streams, redirects, authentication endpoints, and webhook acknowledgements. [RFC 9110 HTTP Semantics](https://www.rfc-editor.org/rfc/rfc9110.html)

```http
HTTP/1.1 201 Created
Content-Type: application/json
X-Request-ID: req_8a7c92b1
Location: /v1/transactions/txn_12345

{
  "data": {
    "id": "txn_12345",
    "accountId": "acc_12345",
    "amountMinor": 150000,
    "currency": "INR",
    "status": "COMPLETED",
    "createdAt": "2026-11-26T15:52:00Z"
  }
}
```

An HTTP `200` paginated collection has an array in `data`.

```json
{
  "data": [
    {
      "id": "txn_12345",
      "amountMinor": 150000,
      "currency": "INR"
    }
  ],
  "meta": {
    "pagination": {
      "limit": 20,
      "nextCursor": "eyJpZCI6MTIzfQ",
      "hasMore": true
    }
  }
}
```

| Field | Policy |
| --- | --- |
| `data` | Required for enveloped business responses |
| `meta` | Optional except where the contract requires metadata |
| `meta.pagination` | Required for paginated enveloped collections |
| `links` | Optional, with documented link relations or meanings |
| `message` | Optional human-readable text |
| `success`, `statusCode` | Use the HTTP status to express the result |
| `requestId` | Prefer `X-Request-ID` in response headers |
| `executionTime` | Keep in internal telemetry |

## 7. Standard error response

Use RFC 9457 Problem Details with `Content-Type: application/problem+json` for business HTTP API errors. Keep `type` stable and the HTTP status consistent with the optional `status` member. Use the organization’s `code` extension for client decisions. Return safe details and optional validation entries using JSON Pointer when a body field can be identified. Keep stack traces, file paths, database queries, infrastructure details, credentials, and raw exception messages in restricted diagnostic channels only, with appropriate redaction. [RFC 9457 Problem Details](https://www.rfc-editor.org/rfc/rfc9457.html) · [RFC 6901 JSON Pointer](https://www.rfc-editor.org/rfc/rfc6901.html)

HTTP `422` validation example

```json
{
  "type": "https://api.example.com/problems/validation-error",
  "title": "Request validation failed",
  "status": 422,
  "detail": "One or more fields are invalid.",
  "instance": "urn:request:req_8a7c92b1",
  "code": "VALIDATION_ERROR",
  "requestId": "req_8a7c92b1",
  "errors": [
    {
      "pointer": "/amountMinor",
      "code": "MIN_VALUE_VIOLATION",
      "message": "Amount must be greater than zero."
    }
  ]
}
```

HTTP `500` internal error example

```json
{
  "type": "https://api.example.com/problems/internal-error",
  "title": "Internal server error",
  "status": 500,
  "detail": "The request could not be completed.",
  "code": "INTERNAL_SERVER_ERROR",
  "requestId": "req_8a7c92b1"
}
```

## 8. Central error code registry

| HTTP status | Error code | Meaning |
| --- | --- | --- |
| 400 | `INVALID_REQUEST` | Malformed request |
| 401 | `AUTHENTICATION_REQUIRED` | Missing or invalid credentials |
| 401 | `TOKEN_EXPIRED` | Expired token, where the authentication scheme permits disclosure |
| 403 | `PERMISSION_DENIED` | Insufficient permissions |
| 403 | `ACCESS_DENIED` | Resource access denied |
| 404 | `RESOURCE_NOT_FOUND` | Resource unavailable, including when required by the access policy |
| 405 | `METHOD_NOT_ALLOWED` | Unsupported method for the target resource |
| 409 | `RESOURCE_CONFLICT` | Conflicting resource state |
| 409 | `IDEMPOTENCY_CONFLICT` | Idempotency key reused with a different request |
| 412 | `PRECONDITION_FAILED` | A supplied precondition failed |
| 413 | `PAYLOAD_TOO_LARGE` | Request exceeds the configured size limit |
| 415 | `UNSUPPORTED_MEDIA_TYPE` | Unsupported request content type |
| 422 | `VALIDATION_ERROR` | Well-formed content violates schema or business input rules |
| 429 | `RATE_LIMIT_EXCEEDED` | Request limit exceeded |
| 500 | `INTERNAL_SERVER_ERROR` | Unexpected application failure |
| 502 | `UPSTREAM_ERROR` | Invalid upstream response |
| 503 | `SERVICE_UNAVAILABLE` | Temporary unavailability |
| 504 | `UPSTREAM_TIMEOUT` | Upstream request timed out |

For each code, register its status, public title or message, retry conditions, owner, and documentation. Add domain codes such as `USER_ALREADY_EXISTS` or `ACCOUNT_SUSPENDED` when permitted by the contract and access policy. Use the relevant `WWW-Authenticate` challenge on `401` and `Allow` on `405`. Document `Retry-After` behavior for applicable `429` or `503` responses. [RFC 9110 HTTP Semantics](https://www.rfc-editor.org/rfc/rfc9110.html) · [RFC 6585 Additional HTTP Status Codes](https://www.rfc-editor.org/rfc/rfc6585.html)

## 9. Common data types and validation

| Data | Representation |
| --- | --- |
| IDs | Opaque strings |
| Timestamps | RFC 3339 instant, such as `2026-11-26T15:52:00Z` |
| Calendar dates | `2026-11-26` with the calendar or timezone context defined where needed |
| Currency | ISO 4217, such as `INR` |
| Money | Integer minor units or decimal strings, with currency, scale, allowed sign, and rounding defined |
| Phone numbers | E.164 where exposed by the contract |
| Country | ISO 3166-1 alpha-2 |
| Language | BCP 47 |
| Duration and measurements | Explicit units, such as `durationMs`, or a documented unit field |
| Status | Documented enum with a compatibility policy |
| Missing values | Omitted or explicitly nullable as specified by the operation |
| Empty collection | `[]` |
| Validation field path | JSON Pointer for body fields |
| Large integers | Strings beyond the safe JavaScript integer range |

Use exact decimal or integer arithmetic for monetary calculations. Define the difference between an omitted field, `null`, zero, and an empty collection, particularly for patch requests, bank balances, and statement data. Use a declared JSON Schema dialect and ensure the validator enforces the required formats. Apply schema validation at the request boundary and business validation in the operation. Verify response status, headers, media type, and schema in contract tests and apply runtime response validation according to the service policy. [JSON Schema Draft 2020-12](https://json-schema.org/draft/2020-12) · [RFC 3339 Date and Time on the Internet](https://www.rfc-editor.org/rfc/rfc3339.html)

## 10. API security contract

| Security area | Policy |
| --- | --- |
| Transport | Use HTTPS and enforce trusted transport on service boundaries. |
| Authentication | Apply the approved token, session, API key, or workload identity mechanism for the operation. When validating JWTs, verify signature, allowed algorithm, issuer, audience, and expiry. Validate opaque tokens through the approved mechanism. |
| Authorization | Deny by default. Apply scopes, role-based permissions, and attribute-based checks where the policy requires them. |
| Resource ownership | Check access to each protected object and its fields, including for list, bulk, and nested operations. |
| Tenant isolation | Derive tenant or account scope from trusted identity context. Validate resource membership and scope cache entries, jobs, and data queries accordingly. |
| Input and field validation | Allowlist readable and writable fields. Reject unauthorized properties and use parameterized database operations. |
| Outbound requests | Restrict destinations and apply approved egress controls. |
| Rate limiting | Apply the endpoint’s policy per user, tenant, IP address, or client as appropriate. |
| Data protection | Encrypt and redact sensitive data according to its classification. Apply the same policy to operational evidence. |
| Service authentication | Use approved workload identity or mTLS where appropriate. |
| Browser security | Configure explicit trusted CORS origins. Apply CSRF protection when using cookie-based authentication. |
| Replay and webhooks | Verify signature and replay controls for applicable requests. Use idempotency for designated writes. |
| Secrets and audit | Store and rotate secrets through approved mechanisms. Audit sensitive and privileged actions with access controls and retention. |
| API inventory | Track endpoints, versions, owners, and exposure. |

Declare security per operation. For a financial resource, verify the caller’s permission, applicable tenant or user boundary, object ownership, allowed fields, and business-state restrictions before access. Recheck valid consent and permitted use before a bank fetch, including refreshes and retries. [OWASP API Security Project](https://owasp.org/projects/api-security-project/) · [RFC 9700 OAuth 2.0 Security BCP](https://www.rfc-editor.org/rfc/rfc9700.html) · [Stage 1 security requirements](../NFR/nfr.md#1-security-consent-and-data-protection)

## 11. Request execution pipeline

1. Receive the HTTP request and apply ingress controls for transport, payload size, and initial rate limiting.
2. Establish request ID, trace context, and structured logging context.
3. Authenticate the caller using the declared security scheme.
4. Validate bounded request headers, parameters, and body against the contract.
5. Authorize the operation, requested resources, and fields.
6. Apply idempotency checks for designated writes within the authorized caller and operation scope.
7. Validate business rules and execute the operation.
8. Serialize the response and apply the configured response validation.
9. Record telemetry and audit events and return the HTTP response or Problem Details body.

Centralize error handling and telemetry around the entire pipeline. Capture failures from ingress, authentication, validation, dependencies, and serialization according to the same redaction and access policies.

## 12. Debugging and observability

| Identifier | Purpose |
| --- | --- |
| `requestId` | Identify one HTTP request. Generate an ID if the inbound value is missing or invalid. Return it as `X-Request-ID`. |
| `traceId` | Identify a distributed operation across services. |
| `spanId` | Identify one operation within a trace. |
| `correlationId` | Link related business operations when needed. |
| `jobId` | Identify asynchronous processing. |
| `eventId` | Identify a webhook or message for delivery tracking and deduplication. |
| `idempotencyKey` | Identify a logical write operation within its defined scope. Apply the approved logging and retention policy to the key. |

Use W3C Trace Context for `traceparent` and `tracestate` and use OpenTelemetry for instrumentation and export. Validate incoming trace context according to the trust boundary. Map HTTP, service, and error attributes to OpenTelemetry semantic conventions. Use a route template and bounded attributes in metrics so raw paths, IDs, and input values do not create unbounded cardinality. [W3C Trace Context](https://www.w3.org/TR/trace-context/) · [OpenTelemetry semantic conventions](https://opentelemetry.io/docs/specs/semconv/)

Example application log

```json
{
  "timestamp": "2026-11-26T15:52:00Z",
  "level": "ERROR",
  "environment": "production",
  "service": "transaction-service",
  "serviceVersion": "1.4.2",
  "contractVersion": "1.2.0",
  "requestId": "req_8a7c92b1",
  "traceId": "4bf92f3577b34da6a3ce929d0e0e4736",
  "spanId": "00f067aa0ba902b7",
  "operationId": "createTransaction",
  "method": "POST",
  "route": "/v1/transactions",
  "statusCode": 503,
  "durationMs": 124,
  "errorCode": "SERVICE_UNAVAILABLE",
  "message": "Database temporarily unavailable"
}
```

The client can report `503` and `req_8a7c92b1`. An operator can locate the matching log, follow the trace through the gateway, authentication, application, and database, and compare spans to identify a dependency timeout. Parent spans include child time, and concurrent spans can overlap.

- Use allowlisted log fields, redaction, restricted access, and retention policies. Keep passwords, credentials, cookies, OTPs, unredacted financial data, and raw request or response bodies out of standard logs. Include user or tenant references only where approved.
- Keep application, audit, and security logs logically distinct. For audited actions, record the approved actor reference, action, target, outcome, and time.
- Monitor latency, traffic, errors, and saturation. Where relevant, track sync outcomes, retry rates, reconciliation failures, and dependency latency separately from application time.
- Define startup, liveness, and readiness checks where supported by the runtime. Use readiness to determine whether an instance can serve traffic and keep health responses free of sensitive details. Route actionable alerts to an owner.

## 13. Reliability and performance standards

| Concept | Proposed starting policy |
| --- | --- |
| Request timeout | 10 seconds for ordinary synchronous operations |
| Dependency timeout | Use the remaining request deadline and leave time for response handling |
| Retries | Up to two additional attempts where safe and allowed by the deadline and provider policy |
| Retry strategy | Exponential backoff with jitter, honoring applicable `Retry-After` guidance |
| Idempotency retention | 24 hours as an initial candidate, subject to operation and recovery requirements |
| JSON body limit | 1 MiB initially |
| Default and maximum page sizes | 20 and 100 respectively |
| Maximum bulk items | 100 initially, where a bulk endpoint is supported |
| Upload and query limits | Document separately per operation, including compressed and expanded sizes where applicable |
| Rate limiting and backpressure | Configure by endpoint and caller, and reject excess work safely |
| Caching | Document policy per endpoint. Use `Cache-Control: no-store` for sensitive responses where required, and scope any permitted caches to the authorized caller and resource. |
| Concurrency | Use ETag with `If-Match` or equivalent version checks when preventing lost updates. |
| Asynchronous work | Use `202 Accepted` with a documented status reference and define the job’s completion and failure states. |
| Circuit breakers and degradation | Apply where useful to remote dependencies. Define which fallback data or actions remain valid. |
| Graceful shutdown | Drain active requests and handle in-progress jobs according to their delivery semantics. |
| Database consistency | Document transaction boundaries, including how dependent side effects are recorded. |
| Availability objective | 99.9% as a service-dependent proposal |
| Latency objective | p95 under 300 ms as a proposal for ordinary lightweight operations |

Confirm defaults and service-level objectives through design and workload testing. Stage 1 numerical targets are tracked for agreement in the NFR. Bank refreshes must operate within provider limits and consent validity. [Stage 1 service levels](../NFR/nfr.md#5-service-levels-and-test-conditions-to-agree) · [RFC 9111 HTTP Caching](https://www.rfc-editor.org/rfc/rfc9111.html)

### Idempotency and retries

For a designated write, atomically associate the key with the authenticated scope, operation, request fingerprint, and result. Define concurrent handling for a request already in progress. Replay a completed result for the same key and payload after applying current access checks. Reject reuse with a different payload using `409 IDEMPOTENCY_CONFLICT`. Document key retention, the outcomes that are recorded, and recovery when execution and persistence are interrupted. For long-lived effects, review whether the domain also needs a durable uniqueness rule.

Retry only selected transient failures for idempotent operations or writes whose duplicate protection is documented and active. A client retrying a logical write reuses the original key. For scheduled bank retrieval, recheck consent when each retry executes. Coordinate retries across layers to fit the remaining deadline and provider limits.

### Webhooks, jobs, and failures

Document payloads, authentication and signature requirements, replay protection, event identity, acknowledgement, ordering expectations, retry windows, and failure destinations. Keep a defined outcome for a duplicate delivery. For a bulk endpoint, specify size limits, whether the batch is atomic, how individual outcomes are reported, and how a caller safely retries. For an async operation, document access to job status and the terminal outcome.

## 14. Pagination, filtering, and searching

| Operation | Example |
| --- | --- |
| Cursor pagination | `?limit=20&cursor=abc123` |
| Offset pagination, where supported | `?limit=20&offset=40` |
| Search | `?search=restaurant` |
| Descending sort | `?sort=-createdAt` |
| Multiple sort keys | `?sort=-createdAt,id` |
| Filtering | `?status=COMPLETED` |
| Date range | `?from=2026-11-01&to=2026-11-26` |
| Field selection | `?fields=id,amountMinor` |
| Related resources | `?include=account` |

Prefer cursor pagination for large or frequently changing datasets. Define stable ordering with a unique tie-breaker, cursor scope and expiry where applicable, limits, allowed sort fields and filter operators, and date boundary behavior. Validate field selection and includes against schema and authorization. Limit query complexity and accept only documented query shapes. Define a clear end-of-pagination state and keep `hasMore` consistent with `nextCursor`.

## 15. Required contract for each endpoint

| Category | Required definition |
| --- | --- |
| Identity and purpose | Unique `operationId`, summary, and business purpose |
| Ownership | Responsible service or team |
| Endpoint | HTTP method, path, and major version |
| Authentication and authorization | Security scheme, scopes or permissions, and resource-access checks |
| Parameters and request | Headers, path and query parameters, media type, constraints, schemas, and examples |
| Success responses | Status, required headers, media type, schema, and examples |
| Error responses | Expected failures, statuses, applicable headers, and Problem Details schema |
| Operational policy | Applicable rate limit, timeout, cache policy, idempotency, and performance objective |
| Side effects | Writes, generated events, notifications, or jobs |
| Data classification | Public, internal, confidential, or restricted |
| Audit | Required audit events |
| Lifecycle | Stability, versioning, and deprecation status |
| Dependencies | Relevant services or provider contracts |

Use consistent `x-` extensions for organization-specific metadata where standard OpenAPI fields do not express it. Runtime middleware and CI enforce extension policies. Prefer reusable components and shared policy references when publishing full service contracts. [OpenAPI specification extensions](https://spec.openapis.org/oas/v3.1.2.html#specification-extensions)

### Self-contained OpenAPI example

```yaml
openapi: 3.1.2
info:
  title: Illustrative Transaction API
  version: 1.0.0
servers:
  - url: https://api.example.com
paths:
  /v1/transactions:
    post:
      operationId: createTransaction
      summary: Create a transaction
      description: Create a transaction for an account the caller may write to.
      x-owner: transaction-team
      x-data-classification: confidential
      x-idempotency-required: true
      x-timeout-ms: 10000
      x-rate-limit-policy: standard-write
      x-cache-policy: no-store
      x-lifecycle: experimental
      x-dependencies: [transaction-store]
      x-side-effects: [transaction-created]
      x-slo: pending
      x-audit-event: transaction.created
      x-permissions:
        - transaction:create
      security:
        - bearerAuth: []
      parameters:
        - $ref: '#/components/parameters/IdempotencyKey'
      requestBody:
        required: true
        content:
          application/json:
            schema:
              $ref: '#/components/schemas/CreateTransaction'
      responses:
        '201':
          description: Transaction created
          headers:
            Location:
              required: true
              schema:
                type: string
                format: uri-reference
            X-Request-ID:
              required: true
              schema:
                type: string
          content:
            application/json:
              schema:
                type: object
                required: [data]
                properties:
                  data:
                    $ref: '#/components/schemas/Transaction'
        '400':
          $ref: '#/components/responses/Problem'
        '401':
          description: Authentication required
          headers:
            WWW-Authenticate:
              required: true
              schema:
                type: string
          content:
            application/problem+json:
              schema:
                $ref: '#/components/schemas/Problem'
        '403':
          $ref: '#/components/responses/Problem'
        '409':
          $ref: '#/components/responses/Problem'
        '413':
          $ref: '#/components/responses/Problem'
        '415':
          $ref: '#/components/responses/Problem'
        '422':
          $ref: '#/components/responses/Problem'
        '429':
          description: Rate limit exceeded
          headers:
            Retry-After:
              schema:
                type: string
          content:
            application/problem+json:
              schema:
                $ref: '#/components/schemas/Problem'
        '500':
          $ref: '#/components/responses/Problem'
components:
  securitySchemes:
    bearerAuth:
      type: http
      scheme: bearer
      bearerFormat: JWT
  parameters:
    IdempotencyKey:
      in: header
      name: Idempotency-Key
      required: true
      schema:
        type: string
        minLength: 1
        maxLength: 128
  responses:
    Problem:
      description: Operation error described using Problem Details
      content:
        application/problem+json:
          schema:
            $ref: '#/components/schemas/Problem'
  schemas:
    CreateTransaction:
      type: object
      additionalProperties: false
      required: [accountId, amountMinor, currency, category]
      properties:
        accountId:
          type: string
          minLength: 1
        amountMinor:
          type: integer
          minimum: 1
          maximum: 9007199254740991
        currency:
          type: string
          pattern: '^[A-Z]{3}$'
        category:
          type: string
          minLength: 1
        description:
          type: string
    Transaction:
      type: object
      required: [id, accountId, amountMinor, currency, status, createdAt]
      properties:
        id:
          type: string
        accountId:
          type: string
        amountMinor:
          type: integer
          minimum: 1
          maximum: 9007199254740991
        currency:
          type: string
          pattern: '^[A-Z]{3}$'
        status:
          type: string
          enum: [COMPLETED]
        createdAt:
          type: string
          format: date-time
    Problem:
      type: object
      required: [type, title, status, code]
      properties:
        type:
          type: string
          format: uri-reference
        title:
          type: string
        status:
          type: integer
          minimum: 400
          maximum: 599
        detail:
          type: string
        instance:
          type: string
          format: uri-reference
        code:
          type: string
          pattern: '^[A-Z][A-Z0-9_]*$'
        requestId:
          type: string
        errors:
          type: array
          items:
            type: object
            required: [code, message]
            properties:
              pointer:
                type: string
                format: json-pointer
              code:
                type: string
              message:
                type: string
```

## 16. Central API standards repository layout

Use `api-standards/` as the proposed home for standards and published contracts. Individual teams own their service contracts. Consumers pin an immutable, versioned contract bundle for reproducible builds.

```text
api-standards/
  guidelines/
    API_ENGINEERING_STANDARD.md
    SECURITY_STANDARD.md
    OBSERVABILITY_STANDARD.md
    VERSIONING_POLICY.md
    RELIABILITY_STANDARD.md
  contracts/
    common/
      headers.yaml
      parameters.yaml
      responses.yaml
      security.yaml
      problem-details.yaml
      pagination.yaml
      data-types.yaml
    services/
      auth-service/openapi.yaml
      user-service/openapi.yaml
      transaction-service/openapi.yaml
  registries/
    error-codes.yaml
    permissions.yaml
    audit-events.yaml
  policies/
    rate-limits.yaml
    data-classification.yaml
    timeouts.yaml
  packages/
    api-runtime/
    api-client/
    api-telemetry/
    api-testing/
  tooling/
    .spectral.yaml
    breaking-change-policy.yaml
    contract-test-config.yaml
  templates/
    service-template.yaml
    endpoint-template.yaml
```

## 17. Shared engineering packages

The following are logical module names for a TypeScript ecosystem. A workspace or shared library can group these responsibilities until there is a reason to version them independently.

| Package | Responsibility |
| --- | --- |
| `@company/api-contracts` | Generated types and reusable schemas |
| `@company/api-runtime` | Shared request and response handling |
| `@company/api-errors` | Error classes and registry integration |
| `@company/api-validation` | Contract validation |
| `@company/api-security` | Authentication and authorization helpers |
| `@company/api-client` | Standard outbound HTTP client |
| `@company/api-telemetry` | Logs, metrics, and traces |
| `@company/api-idempotency` | Duplicate write protection |
| `@company/api-testing` | Contract and authorization test utilities |
| `@company/api-lint-rules` | Organization-specific lint rules |

## 18. Technology candidates

| Requirement | Candidate tools or standards |
| --- | --- |
| API specification and schema validation | OpenAPI 3.1.2, JSON Schema Draft 2020-12, and Ajv for JavaScript validation |
| Node.js backend | Fastify, Express, or NestJS |
| Contract linting and bundling | Spectral and Redocly CLI |
| Type generation and typed clients | openapi-typescript, openapi-fetch, or OpenAPI Generator for multiple languages |
| Generated documentation and mocks | Swagger UI or Redoc, and Prism |
| Contract testing | Schemathesis for schema-based tests and Pact for consumer-driven tests |
| Breaking-change detection | oasdiff |
| Structured logging and telemetry | Pino and OpenTelemetry |
| Metrics and dashboards | Prometheus and Grafana |
| Distributed trace storage | Tempo or Jaeger |
| Central logging | Loki or OpenSearch |
| Rate limiting and policy | API gateway with Redis where needed, or Open Policy Agent for an approved policy use case |
| Event contracts | AsyncAPI |

Choose tools against the selected architecture and validate their support for the pinned specification and generation targets before locking dependencies. Include the native Android client and web dashboard in that compatibility check. [Stage 1 engineering decisions](../TRD/trd.md#7-open-engineering-decisions)

## 19. Contract-first development lifecycle

1. Confirm business requirements and operation ownership.
2. Create or update the OpenAPI contract and examples.
3. Validate naming, schemas, references, and required metadata.
4. Review authorization, privacy, and backward compatibility.
5. Approve the contract through a pull request.
6. Generate the agreed types, SDKs, mocks, and documentation from the approved version.
7. Develop clients and backend in parallel against that version.
8. Run automated contract, authorization, and applicable reliability tests.
9. Deploy through CI/CD gates and publish the immutable contract release.
10. Monitor runtime behavior, errors, traces, and performance.

Use the lifecycle states **experimental**, **active**, **deprecated**, and **retired**. Record the contract owner, affected consumers, lifecycle changes, and migration and retirement dates. Review any exception with the appropriate owner and record its scope and duration.

### Release readiness checklist

- [ ] The OpenAPI specification validates against the pinned version.
- [ ] Organizational lint rules pass.
- [ ] Every schema reference resolves and the contract bundles successfully.
- [ ] Compatibility is checked against the published baseline and any breaking change has an approved migration plan.
- [ ] Request and response contract tests pass.
- [ ] Authentication and authorization tests pass.
- [ ] Resource ownership and applicable cross-tenant access tests pass.
- [ ] Error responses follow the registered status and Problem Details schema.
- [ ] Idempotency tests pass for designated writes.
- [ ] Sensitive-data exposure and redaction checks pass.
- [ ] Generated clients and SDKs compile for the selected targets.
- [ ] Documentation is generated from the approved contract.
- [ ] Required ownership, security, and operational metadata are present.

## 20. Advanced governance options

| No. | Improvement | Benefit |
| --- | --- | --- |
| 1 | Runtime contract drift detection | Detect undocumented endpoints and response deviations. |
| 2 | Authorization matrix testing | Verify role, scope, ownership, and tenant decisions against the policy. |
| 3 | Schema-based negative and boundary tests | Verify rejection and error formatting for invalid inputs in approved test environments. |
| 4 | API dependency graph | Identify consumers and service dependencies before changing a contract. |
| 5 | Contract-aware traffic replay | Exercise compatible changes with approved, sanitized traffic or representative fixtures. |
| 6 | Schema-based data classification | Apply redaction and field-level policies consistently. |
| 7 | SLO-aware deployment gates | Detect regressions and trigger the agreed rollout or rollback policy. |
| 8 | Contract-based failure testing | Verify behavior during controlled timeouts, dependency failures, retries, and duplicate delivery. |
| 9 | API governance scorecards | Review documentation, reliability, and policy coverage by service. |
| 10 | AI-assisted contract review | Surface missing cases and inconsistencies for human review alongside deterministic CI checks. |

## 21. Implementation priorities

| Phase | Priority |
| --- | --- |
| 1 · Foundation before new API development | Establish the OpenAPI version, reusable schemas, naming, request and response conventions, error definitions, validation, and security rules. |
| 2 · Enforcement before production | Apply shared middleware, contract testing, client generation where used, linting, CI/CD, logging, and tracing. |
| 3 · Production maturity | Refine reliability with operational evidence. Tune rate limits, retries, alerting, reliability targets, audit coverage, and compatibility checks. Apply operation-specific security and reliability controls before releasing operations that require them. |
| 4 · Advanced governance | Expand the published registry, dependency graph, drift monitoring, governance checks, and service-level reporting when the organization needs them. |

The three foundational pieces are the **API engineering standard** for rules, the **API contract registry** for versioned promises to consumers, and the **API runtime framework** for enforcement. Introduce additional capabilities as the contracts and deployment needs evolve.

## 22. Official references

| Topic | Reference |
| --- | --- |
| OpenAPI | [OpenAPI 3.1.2](https://spec.openapis.org/oas/v3.1.2.html) · [OpenAPI 3.2.1](https://spec.openapis.org/oas/v3.2.1.html) |
| HTTP methods, status, and caching | [RFC 9110](https://www.rfc-editor.org/rfc/rfc9110.html) · [RFC 9111](https://www.rfc-editor.org/rfc/rfc9111.html) |
| Error responses | [RFC 9457](https://www.rfc-editor.org/rfc/rfc9457.html) |
| OAuth security | [RFC 9700](https://www.rfc-editor.org/rfc/rfc9700.html) |
| API security | [OWASP API Security Project](https://owasp.org/projects/api-security-project/) |
| Distributed tracing | [W3C Trace Context](https://www.w3.org/TR/trace-context/) |
| Observability | [OpenTelemetry documentation](https://opentelemetry.io/docs/) |
| Schema validation | [JSON Schema Draft 2020-12](https://json-schema.org/draft/2020-12) |
| Event-driven APIs | [AsyncAPI specification repository](https://github.com/asyncapi/spec) |
