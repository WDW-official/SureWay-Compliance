# Testing and deployment readiness

**Version 1.0.0**

## Evidence recorded

`node --import tsx --test tests/*.test.ts` passed **19/19** with Node v24.13.0, and `npm run typecheck -- --incremental false` passed. Six tests cover input and permit validation. Four cover pricing, two cover cancellation policy and filters, and seven exercise a stubbed HTTP transport for Drive sharing, resumable upload and retry behaviour. These tests require no real records or provider requests. The audit did not exercise any live endpoint, external integration, payment, message, database dump, build, browser session or deployment. The older `VALIDATION.md` reports a different source snapshot.

`package.json` defines dev, typecheck, test, build and start. README describes Node 20.9+ and hosted Node deployment. `next.config.ts` emits standalone output. No staging deployment definition, GitHub workflow or scheduler configuration was found. Build/deployment, local browser rendering and account entitlements remain unverified. For future integration tests use synthetic identities, isolated MongoDB/Cloudinary/Drive data, a Paystack test key and dedicated WhatsApp/voice/sandbox recipients. Live contact endpoints and notification jobs are writes.

## Observability and recovery

- Use admin job `status/attempts/lastError`, submission state and Paystack dashboard evidence for current diagnosis. The code has no central metrics, tracing setup, alerts, queue dashboard or runbook automation. Add redacted request/event IDs, queue age, provider error buckets and alarm thresholds.
- Worker route permits 300 seconds and processes one submission before up to 15 queued jobs. Drive leases are 15 minutes, work can checkpoint and resume near the processing deadline, and retries stop after ten failures. Notification locks become eligible for recovery after five minutes, with up to ten attempts. `README.md` describes manual reset of archive attempts and lease by an authorized operator. No code backfills records without a work marker.
- If a refund response is ambiguous, reconcile against the stored refund reference in Paystack before another action. For duplicate, stale or delayed payments, verify the exact reference/amount/currency in staging and compare the order record. Practice backup and restoration for MongoDB, provider file metadata and least-privilege credentials.
- Give staging and production separate provider configuration, storage, sender accounts where appropriate, signed webhook secrets and scheduler transports. Verify the scheduler sends authenticated POST. Check environment flags independently of real provider permissions and plan.

## Proposed acceptance test plan

| Scenario | Evidence required before rollout |
|---|---|
| API inventory and permissions | Request/response contract tests for all current methods. Reject wrong origin, invalid credentials, stale versions, incorrect file types and unsupported schema. Test route errors against documentation. |
| Tenant isolation and privacy | Use two synthetic tenants. Try cross-tenant reads, cursor reuse, record-ID substitutions and revoked channels. No metadata, URLs, financial details or transcript leaks. Test role and projection restrictions with direct REST and MCP/tool adapters. |
| Retail and Paystack | Create a permit order with valid synthetic evidence, verify amounts and dark/preview cases, initialize hosted test checkout, verify callback + webhook replay and late payment after cancellation. Exercise paid/unpaid cancellation at the boundary, uncertain refunds and provider reconciliation. |
| Document lifecycle | Reject an incorrect plate/file/version. Test unreviewed upload remains private in tracking and notifications. Approve and release intended version with actor/audit. Verify cannot release after cancellation or with stale approval. |
| Drive, Dropbox and Gmail | Test restricted folder ownership, permission inheritance, revoked receiver, retry and duplicate events. Confirm no tenant crossing, signed URL expiry, retention/deletion and failure recovery. Dropbox/Gmail cases apply after connector implementation. |
| WhatsApp 194 | Use Meta test sender or authorized dedicated staging line, verify signatures, duplicate event handling, approved template and language, consent, verified identity, human takeover, delivery outcomes and safe resume. Test confirmed Coexistence behaviour explicitly. |
| Voice 192 | Verify supported transport/entitlement first. Test calls in an isolated environment, with consent before any recording, redacted transcripts, identity checks, successful transfer/callback fallback, timeout and suspension. Validate a real WhatsApp route separately from PSTN. |
| Financial and human approval | Agent cannot initiate a payment/refund, approve its own request or change beneficiaries. Replay, approval tampering, timeout, amount/version changes and concurrent requests preserve state and audit. |
| Offline and suspension | Local model works over the same gateway. Cached data expires, revoked scope prevents sync, replayed drafts cannot execute twice, and emergency stop suppresses pending tool calls and queued sends. |
