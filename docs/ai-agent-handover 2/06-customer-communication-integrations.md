# Customer communication integrations

**Version 1.0.0**

## WhatsApp text agent, number ending 194

The number and its intended role come from the handover brief. The repository has one outbound phone-number ID setting. Which line it addresses, Business App Coexistence enrolment, approved templates, webhook subscriptions and staff access are unverified. The app sends a utility template via Meta Graph `v23.0` with two positional body values, subject and text (the latter sliced to 3,000 characters). It strips non-digits and replaces a leading local zero with 234. It stores acceptance flags, not provider message IDs or delivered/read events. Confirm the template name, language, parameter formatting, length and number permissions in an isolated account. See `lib/notifications.ts` `deliver`.

The existing webhook supports challenge verification and HMAC verification. On a valid POST it returns an empty 200 without interpreting or persisting inbound messages, status updates or call events. There is no agent runner, WhatsApp message-to-enquiry conversion, conversation inbox, verified linkage, or human takeover. See `app/api/whatsapp/webhook/route.ts`.

### Proposed text-agent sequence

1. Verify actual 194 number ownership, Business Account, scope, Coexistence eligibility and message/event behaviour, including staff activity from the supported clients.
2. Authenticate and durably record inbound events before acknowledgement. Deduplicate by provider account, number and event/message identity. Store delivery events separately and correlate them to the outbound message ID.
3. Resolve channel identity through a verified customer/tenant mapping. Unknown and ambiguous matches go to staff. A sender phone number alone does not authorize order or file access.
4. Route text requests to the scoped gateway. Begin with general requirements and verified order-status summaries. Introduce secure link delivery only after the document release controls ship.
5. Staff can claim/transfer a conversation, suppress automation, and resume it explicitly. Update ownership atomically so agents and people do not reply at the same time.

## Voice agent, number ending 192

The intended ElevenLabs deployment and number suffix are brief requirements. The source contains no ElevenLabs client, telephony adapter, WhatsApp calling handler, call-control event handling, recordings, transcript storage or handoff. Account eligibility, number registration, calling entitlement, provider transport compatibility and escalation routing are unverified. This repository cannot establish direct WhatsApp calling support.

### Proposed voice verification and design

- Validate the number’s WhatsApp Calling entitlement and whether the chosen ElevenLabs deployment can connect directly or requires a supported media/signalling bridge. Conventional PSTN/SIP voice is a separate transport and establishes no WhatsApp interoperability.
- Map a provider-specific call control interface and signed events for call request, answer/reject, connect, transfer, end and failures. Confirm transport, authentication and replay handling with each provider before specifying event field names or public routes.
- Establish a recording/transcription notice and approved consent workflow, allow non-recorded escalation where required, and define access, retention, redaction and deletion for transcripts and recordings. Store minimal call metadata and summaries with provenance and event IDs.
- Verify the caller before disclosing order information. Keep agents on read-only tools. Use an explicit, tested human transfer, callback or support-ticket fallback when the chosen transport cannot transfer a call.

## Website contact form and shared history

`components/platform.tsx` `enquiry` calls `POST /api/enquiries` for fleet, registration and support in normal use. It gathers name/email/phone, optional company/size, message and consent. Server uses `enquirySchema`, an Origin check and five requests per IP/minute. There is no CAPTCHA, mailbox/phone verification, account linkage, assignment or escalation. It stores MongoDB metadata, queues team email and leaves archive/acknowledgement work for the scheduler. Staff have `new/contacted/resolved` states. The API returns `received:true`, with no public ticket ID. Preview enquiries are browser-only in the UI. See `app/api/enquiries/route.ts`, `app/api/admin/enquiries/route.ts`.

For unified customer support, add tenant, verified channel identity, contact, conversation, message/event, case and ownership records. Cross-channel merges need verified evidence and audit, with links from web enquiry, WhatsApp text, voice session or Gmail thread to the same case. Proposed agent reads receive case membership checks and redacted summaries. Raw attachments, numbers and transcripts require a separate authorized retrieval path. Treat incoming text, email and transcripts as untrusted data for tool use. See [gateway contract](09-ai-agent-integration-specification.md).
