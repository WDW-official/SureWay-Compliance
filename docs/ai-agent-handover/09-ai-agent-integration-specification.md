# External agent integration specification

**Version 1.0.0 · Proposed design**

Deploy a dedicated server-side gateway with a versioned REST interface. It resolves a verified principal, authorizes the operation and record, reads/writes backend projections, and logs the outcome. Agent runtimes receive no database, provider or staff credentials. Existing public config is suitable for readiness hints, with limited semantics. Existing tracking needs a reference/email pair and returns signed downloads. Use it as an implementation reference for a narrower projection. Broad admin reads, payment verification GET, webhook APIs and the scheduler are outside the agent interface.

| Interface | Role |
|---|---|
| REST | Canonical authorization and business rules. Explicit schemas, narrow scopes, pagination, versioning and stable errors. |
| Function calling | Thin adapter maps typed model tool calls to REST. Tool declarations provide discovery and input constraints. The server independently enforces scope and approvals. |
| Secure MCP | Optional authenticated layer exposing the same tool contracts and policies. Identity and scope travel from each MCP client through the same gateway. Allowlist tools per client. Validate resource IDs and redact results. No email, storage, payment or database passthrough. |
| Local or offline AI | A locally hosted model can use the same gateway when connected. An offline client may use a minimal encrypted, time-limited authorized snapshot for approved reads. Offline writes are drafts until reconnected, reauthorized and validated against the current version. |

## Shared contract

- Proposed namespace `/api/agent/v1`. Use machine identity with short-lived credentials, explicit audience and operation scopes. Verify channel/customer identity separately and bind it to the authorized record or tenant. Internal operations staff, customer self-service and corporate users receive distinct scope sets. Unauthenticated guests get only approved public catalogue information.
- Validate strongly typed inputs, record IDs, cursors, limits and state transitions at the server. Tenant and subject IDs come from the verified principal or approved mapping. A caller-supplied tenant or order number never grants membership. Default page size 25, cap 100, opaque cursors scoped to the principal and query.
- Use 400 validation, 401 invalid identity, 403 unauthorized operation, 404 unavailable/scope-filtered record, 409 state/version/idempotency conflict, 429 throttle and 503 unavailable dependency. Provide a request ID and safe error code. Retry only eligible reads or idempotent writes. Keep provider errors and PII out of agent responses.
- Read results use explicit projections. No raw document links, conversation transcripts, payment keys or provider credentials. Approve sensitive routes separately and issue short-lived one-purpose access after authorization.
- Controlled writes require `Idempotency-Key` and expected version where modifying existing data. Deduplicate by principal, tenant, action and key with a canonical request hash. Persist audit and state/outbox events together where possible. Persist actor, scope, record, request hash, decision, approval ID and outcome without storing secrets or unnecessary raw payload.
- Human approval binds tenant, actor/action, target record, exact proposed change, amount where relevant, expiry and version. The backend verifies that the approver is authorized and distinct where dual control applies. Request generation and execution are separate. Agent identities cannot approve, disburse, initiate payments, refund or change beneficiary details. Channel takeover and emergency suspension are server-side and checked before tool execution and any later queued send.

## Proposed tools

The [tool registry](13-agent-tool-registry.json) gives per-tool endpoint, schemas, scopes, validation, human gate, errors, audit and duplicate handling. The operation names below are a roadmap and are absent from the current API.

| Phase | Tools and safety boundary |
|---|---|
| Read pilot | `list_catalogue`, `get_document_requirements`, `get_order_summary`, `get_document_status`, `get_customer_summary`, `get_payment_summary`, `get_enquiry_summary`. Project record and monetary statuses only. |
| Corporate and operations reads | `get_corporate_configuration`, `get_vehicle_summary`, `list_renewals`, `list_invoices`, `get_approval_summary`, `get_vendor_summary`. Require corresponding tenant models and grants before exposure. |
| Controlled writes | `create_invoice_draft`, `request_approval`, `report_exception`, `propose_enquiry_update`, `propose_order_update`. Drafts and requests only. Staff approve actual state changes. No provider sends or financial execution. |
| Channels | Add verified 194 text ingress and human takeover after scoped reads. Pilot 192 voice separately after consent and transport readiness. |

Example proposed read `get_order_summary({"reference":"SW-0000000000000001"})` can return order state, redacted vehicle category, a timestamp and fulfilment summary after ownership checks. The same request without record ownership yields a scope-safe error. Public handler names and schemas stay in the separate existing OpenAPI.
