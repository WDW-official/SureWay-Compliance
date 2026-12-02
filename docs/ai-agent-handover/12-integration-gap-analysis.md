# Integration gap analysis

**Version 1.0.0**

| Capability | Evidence status | Gap or decision needed |
|---|---|---|
| Retail app, pricing, uploads, tracking/cancel | Implemented in source, unit-tested subsets | End-to-end staging evidence and validation of issued file identity. |
| Admin cases and document fulfilment | Partial | Add assignment, explicit state transitions, approval/release, proof of handover, named operators and pagination. |
| Paystack | Implemented, provider runtime unverified | Verify callback/webhook/amounts, duplicate initialization recovery, transaction/refund reconciliation, multi-payment and ledger requirements. |
| Drive and Resend | Implemented, Drive mocked in tests | Verify authorized archive root, mailbox ownership, provider domains/scopes, retention and scheduler. |
| WhatsApp outbound | Implemented, account/template delivery unverified | Validate template parameter acceptance. Persist provider IDs, receipts and channel consent/suppression. |
| WhatsApp text 194 | Partial building blocks | Verify number and Coexistence, implement event ingestion, inbox, conversation linkage, human ownership and automation controls. |
| WhatsApp voice 192 / ElevenLabs | Missing in source, provider eligibility unverified | Confirm path with provider owners, implement call adapter and consent, transcripts and escalation. |
| Web contact intake | Partial | Add case ownership, sender verification, enquiry-to-client conversion, scoped enquiry API and communication timeline. |
| Dropbox/Gmail | Missing | Add independently authorized connectors, least-privilege credentials, record linking and provider idempotency. |
| B2B tenants and Unilever | Missing tenant model, separate client storage arrangements unverified | Confirm legal owner, permissions, authorized contacts, access boundaries and data migration per client. |
| Vendors, invoices, procurement, renewals | Missing | Define domain records, approvals, event history, corporate billing and schedules before exposing API tools. |
| AI tools, MCP and offline access | Proposed only | Build API gateway, versioned contracts, scoped projections, audit, deduplication, state validation and emergency suspension. |
| Policies and consent | Partial | Publish approved policies, confirm scope-specific notices and establish recording/notification consent, versioning and retention. |

**Delivery sequence.** First fix document release and credentials, define tenancy/identity and verify a full isolated retail flow. Next launch a read-only gateway for catalogue, status and supported enquiries. Then pilot the 194 text workflow and human handover. Build B2B and finance read models plus controlled draft writes as separate increments. Validate voice transport and consent before the 192 pilot. Connect Dropbox, Gmail or client storage once per-tenant grants and lifecycle are operational.

**Dependencies to resolve.** Confirm authorized test accounts, domain and scheduler owner, actual Meta number mappings and templates, ElevenLabs account and desired call transport, B2B account owner/access matrix, provider retention and regional requirements, exception reviewer roles and authorized cutover. The website repository cannot confirm these external details.
