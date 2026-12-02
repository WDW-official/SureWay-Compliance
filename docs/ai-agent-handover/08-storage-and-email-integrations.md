# Storage and email integrations

**Version 1.0.0**

| Provider | Existing behaviour and source | Readiness |
|---|---|---|
| Cloudinary | `lib/files.ts` stores authenticated raw files under an application prefix. Validates file signatures/size, issues a signed upload token for one hour, and generates authenticated download URLs valid about 24 hours. Uploads store metadata in MongoDB after order creation. Staff-completed output remains here. | Implemented in source. Availability, options, scan policy and retention unverified. |
| Google Drive | `connectDrive` exchanges refresh credentials. `DriveClient.save` uses one root, stable app properties, file lookup and resumable upload. `processSubmissions` archives an allowlisted submission JSON plus supporting files in one child per order/enquiry. Folder names include order/enquiry reference and customer name. | Implemented in source and mocked tests. Root ownership, permissions, scopes and live operation unverified. |
| Drive sharing | `shareWithReader` lists permissions and grants reader to the supplied email if no matching user permission exists. It does not create a public link or send Google’s notification. SureWay queues a Resend email with file/folder links after permission succeeds. Inherited permissions and ownership must be checked separately. | Implemented. Email ownership is not independently verified by this flow. |
| Resend | `queue/deliver` sends transactional email with application-generated text and signed document links where applicable. Resend idempotency key is the queue key. No delivery-event handler. | Implemented. Account, domain and delivery unverified. |
| Dropbox | No SDK, OAuth configuration, endpoint, storage adapter or background job. | Missing. |
| Gmail | No Gmail authorization, inbound watch/poll, mailbox/thread model or Gmail reply workflow. A Gmail recipient can receive Resend emails. That is separate from mailbox integration. | Missing. |

## OAuth and access boundaries

`GOOGLE_DRIVE_CLIENT_ID`, `GOOGLE_DRIVE_CLIENT_SECRET`, `GOOGLE_DRIVE_REFRESH_TOKEN` and `GOOGLE_DRIVE_FOLDER_ID` are server environment settings. README describes one-time offline OAuth via Google OAuth Playground with broad Drive scope, separately configured by an operator. There is no OAuth callback route, account chooser or tenant OAuth token store in this repository. Drive API access can only be inferred from the configuration contract. Avoid placing public policy sources or files for another tenant below the customer archive root.

B2C isolation currently consists of a submission folder per record and a recipient-specific share. There is no stable customer folder hierarchy, retention job, version/replacement registry or archived copy of completed staff outputs. Checkpointed copies and permissions help retries. Archive errors are visible in admin. Cloudinary and Drive duplicate certain submitted PII. Abandoned uploads have no cleanup process in source.

## Proposed storage and correspondence

- Model a storage connection owned by a verified tenant or SureWay, with provider, authorization reference, allowed roots, capabilities, owner and revocation status. Store provider credentials in a secrets manager. Enforce tenant and scoped root on every read/write. Confirm ownership and delegated access before connecting client-owned repositories.
- Design B2C `customerId/orderId/documentId/version` associations with immutable approved versions, lifecycle metadata, retention schedules, deletion/legal holds and permission revocation. Keep the old order reference linked for migration. Authorize recipients separately from user-entered contact addresses.
- Implement a Dropbox adapter and a Gmail mailbox/thread connector behind scoped backend services. For Gmail, define mailbox ownership, consent, thread linkage, ingestion deduplication and draft/approved sending. Keep communication history separate from provider-specific raw copies. Confirm file/version semantics, least-privilege provider scopes and enterprise restrictions before rollout.
- The brief describes an isolated Unilever repository. Its owner, provider, grants, and folder structure are unverified. Preserve isolation, obtain written authorization from the repository owner and validate it with a dedicated connection. Reuse no credential or root across tenants by assumption.
