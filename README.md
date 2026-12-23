# SureWay Compliance

A responsive vehicle-document platform built with **Next.js App Router, TypeScript, Tailwind CSS, MongoDB, Cloudinary and Paystack**. The green-and-white layout follows the supplied SureWay references.

## Run locally

Requires Node.js 22.13 or later on the Node.js 22 or 24 LTS lines, and npm. In this directory:

```sh
npm install
cp .env.example .env.local
npm run dev
```

Open http://localhost:3000. `/admin` is the protected staff workspace.

If `APP_URL` uses a different local port, start Next.js on that port with `npm run dev -- --port 3001` (using the port from `APP_URL`). Open the exact origin in `APP_URL`. Admin form submissions require the hostname and port to match, so `localhost` and `127.0.0.1` are different origins.

Without the required configuration, the customer website runs in **clearly labelled preview mode**. Cart selections, preview orders and preview enquiries are kept in that browser's localStorage. Preview submissions are not sent to the team and cannot charge a card. A preview order can be tracked using its reference and the same email in the same browser.

## Customer experience

- Choose a vehicle type and select from vehicle licence, roadworthiness, proof of ownership, Hackney permit, tint permit, speed limiter and Central Motor Registry.
- Matrix V1.1 uses evidence version 4 for new retail orders. Upload one vehicle licence for all nine listed services, including standalone insurance. For a licence renewal use the previous licence. New CMR and tint requests also use the licence. Heavy Duty Permit alone is outside the matrix.
- Choose new or renewal for CMR, tint, speed limiter and insurance. Renewals of speed limiter and either insurance type require their matching previous certificates. A first-time applicant supplies the vehicle licence only. Historical orders retain their original evidence rules.
- Filter by category and search on mobile.
- See document fees, service charges, 7.5% VAT on service charges and delivery separately.
- Choose Lagos delivery for ₦5,000 or free collection.
- Supply contact details, make and model, colour and plate number. Attach PDF, JPG or PNG files up to 10 MB each, with a maximum of ten per order.
- Review the full order and proceed to hosted Paystack checkout.
- Track an order by random reference and matching email. Completed documents have expiring authenticated Cloudinary download links.
- Request new registration, fleet service, or support through a short enquiry form.

## Customer corrections

Staff with order write access can request corrections on paid version 4 retail orders before output documents are created. Use **Request a customer correction** in the order dialog. The existing email queue sends a private link based on APP_URL. Each link expires after 48 hours and can be submitted once. Sending another link invalidates the previous one. Fulfilment pauses while the request is outstanding, including after expiry.

Customers can correct name, phone, make/model, colour, plate, delivery address and required uploads. Email, service choices, vehicle classification, pricing and payment stay fixed. Submission resumes review under the original reference and queues an updated archive. Existing uploads are retained unless replaced.

## Staff experience

Staff sign in at `/admin` on any device with the email and password for their existing account. Super admins can create and manage staff accounts from **Staff access**. The sign-in page uses the staff records in the deployment's configured MongoDB database.

The retail overview and B2C register use MongoDB and support Lagos date filters, order search, status drill-down, and pagination. Staff roles control server access to orders, enquiries, notifications, refunds and staff management.

The super-admin **AI Operations Centre** includes a sandbox for the Master Operations Agent. Set `OPENAI_AGENT_ENABLED=true` and `OPENAI_API_KEY` in the server environment. Use an HTTP loopback `APP_URL` for local development and the canonical HTTPS `APP_URL` in production. Restart the dev server or redeploy the live app after changing the settings. A saved OpenAI Agents API ID in `OPENAI_AGENT_ID` selects the hosted agent and its saved model. The key needs session creation and deletion access in the same OpenAI project. Hosted runs are text-only, override the saved tool list with an empty list, and use a fresh session with a 5-cent USD session limit. The app requests session deletion after each run. Use synthetic questions only.

`OPENAI_MASTER_AGENT_ID` takes precedence when set. When both agent IDs are blank, `OPENAI_MODEL` selects the Responses API sandbox. That sandbox uses synthetic order counts and the public catalogue with response storage disabled. Both modes consume API usage and log actor, mode, outcome and available token counts.

**Test live Google Drive connection** is enabled by default when the hosted agent and its vault are configured. Set `OPENAI_AGENT_VAULT_ID` to the existing OpenAI vault holding the saved agent’s `googledrive_v3` credential. Set `OPENAI_DRIVE_TEST_ENABLED=false` to disable the test. The test opens a short-lived session with `get_file_metadata` and `search_files`, then displays the folder and its direct children from the recorded tool results. An approval request stops the test. The app logs the result status and item count and requests session deletion after the run.

### Phase 8 · Master Agent operations

Open **Admin → AI Operations Centre → Live** as a super admin. Select **Retail orders** and include one order reference. The server supplies order facts, payment and refund records, service requirements, current service prices, eligible vendors, dispatch, archive, QA and delivery status. It limits the context to 30 candidate vendors, 60 recent delivery jobs and 20 failed attachment events per order. For retail summaries choose today, yesterday, the last 7 or 30 Lagos calendar days, or an inclusive custom range. The selected dates take precedence over question text. Automatic mode recognises today, yesterday, seven or thirty days and ISO dates. It defaults to 30 days when no period is specified. The current day ends at report generation time. Use automatic mode for individual order lookups.

Each live question emits a structured `agent_live_execution` event to server logs. Match the trace shown in the workspace to the trace ID on the hosted request. Report timestamps and exact bounds use UTC ISO strings alongside Lagos calendar dates. The event records agent ID, returned operation, duration, status and failure stage. A null operation means no validated value was available. Restrict log access to authorised operators and apply the deployment's retention policy.

Examples using a placeholder reference

- “What is holding up SW-0123456789ABCDEF?”
- “Which vendors support the services on SW-0123456789ABCDEF?”
- “Request the missing documents for SW-0123456789ABCDEF.”
- “Dispatch the approved services for SW-0123456789ABCDEF.”
- “Remind the overdue tint vendor for SW-0123456789ABCDEF.”
- “Retry the failed private vendor upload for SW-0123456789ABCDEF.”
- “Retry the failed customer delivery for SW-0123456789ABCDEF.”

The backend offers only eligible actions. The hosted agent can select one for confirmation. The super admin checks the action and reference before confirming within five minutes. The server rechecks permissions, the order and target when confirmed. Approval, QA, release and refunds remain staff decisions. The agent cannot supply arbitrary recipients, URLs, file IDs or outbound text. Drafts stay in the workspace. Queue acceptance does not guarantee delivery.

The agent can request a fresh AI review, email a correction link for missing required fields, queue a previously approved manual dispatch when vendor dispatch is enabled, request a single overdue reminder or retry a failed delivery. Check for previous manual contact before confirming a dispatch. Drive recovery can restart an exhausted customer submission archive after the worker lease expires or retry a failed matched vendor attachment through normal private storage checks. The separate Drive metadata connection stays read-only.

**Optional automation** uses the existing authenticated notifications job. Both settings default to false. Verify the WhatsApp webhook, provider templates and job schedule with controlled recipients before enabling either setting.

- `SUREWAY_AUTO_REMINDERS=true` requires vendor dispatch. New vendor requests and corrections get a deadline based on the assigned vendor's turnaround in 24-hour days from sending. The worker queues at most one follow-up per request. It rechecks the assignment and stops if the file has arrived. Existing jobs without deadlines are excluded.
- `SUREWAY_WHATSAPP_REPLIES=true` enables customer status and upload requirement replies using the customer template. Send “STATUS SW-0123456789ABCDEF” or “REQUIREMENTS SW-0123456789ABCDEF” from the number on an eligible paid live order with WhatsApp delivery selected. Exact commands are handled locally. For other supported phrases the hosted agent receives limited vocabulary without the reference and selects an intent. The backend composes the answer. Replies expire after one hour and are limited to one per sender per 15-minute time slot. The worker handles one incoming support question per invocation. Unsupported or unmatched requests go to **Communications** for staff follow-up. Raw free-form text is excluded from storage.

### Verification and vendor approval

Management and super-admins register vendors in **Vendors** with a unique international WhatsApp number, supported services and turnaround. In **Overview → Awaiting verification**, open a paid retail order to preview its files and compare the application with the review. Each service, including the specific insurance type, needs an active vendor. The same vendor can handle multiple services. Approval records the staff member, timestamp, application fingerprint, checklist, notes, vendor names and revisions in the order history. With automatic dispatch enabled, each new live approval queues a separate WhatsApp request per assigned service. Otherwise staff handle the handoff manually.

Operations and approvers can hold orders or request corrections on eligible applications. Holds, corrections and changes to vendor details revoke pending approval. Management or a super-admin must repeat the checks and approve before staff begin fulfilment. The server rechecks the application and vendor versions at that point. Orders with output documents already created continue through the existing QA and release process.

A matching preliminary report is advisory. Unreadable or inconsistent evidence requires correction. If file review is unavailable or inconclusive, the approver must record a manual check. Accepting an agent recommendation does not grant approval.

Operations staff can also attach output files manually during processing. For vendor returns, QA must check the customer, vehicle and service against the preview. Rejecting a vendor version sends the review note to the assigned vendor, so keep it suitable for external use. A replacement requires a new review. Management releases the exact approved version after checking the email and, for WhatsApp delivery, the phone number. Tracking shows released versions. Live orders queue delivery by the customer's chosen channel. Previously sent signed links expire independently.

The retail **Renewals** register uses approved, released B2C document versions. Staff with QA rights can open the source order and use **Record renewal details** to verify an expiry date or mark a document as superseded or non-expiring. Missing dates appear under **Unknown expiry**. The overview counts dates from today through day 30 in Africa/Lagos and excludes test orders.

**B2B operations** reads approved Google Sheets registers through a read-only server integration. See the [admin spreadsheet audit and setup](docs/admin-spreadsheet-integration.md) for exact worksheet configuration, access and sync behavior.

## Google Drive and sender confirmations

New live orders and enquiries are marked for processing in the same database write that saves the submission. The scheduled POST to `/api/jobs/notifications` queues an acknowledgement to the sender's email and WhatsApp number and archives the submission in Google Drive. Orders are archived before payment; the receipt explains that payment must be confirmed before processing. Preview submissions stay in the browser.

Each submission gets a folder under `GOOGLE_DRIVE_FOLDER_ID`, containing `submission.json` and copies of the supporting files attached to an order. Enquiry forms currently collect text only. Cloudinary remains the private upload/download store; Drive is an additional archive. Completed documents attached later by staff are delivered through the existing notification flow and are not part of the initial archive. Once the archive is complete, the app grants the sender’s email read-only access to their submission folder and emails direct links to the archived files and folder. Links require access through the recipient account. If sharing fails (for example, due to a Workspace policy), the job remains pending and shows an error rather than sending inaccessible links. The app creates no public sharing links. Staff can see archive status/errors and open the Drive folder from order details or enquiry cards.

One-time Google account setup:

1. Enable the Google Drive API in Google Cloud and create a Web application OAuth client. Configure its consent screen for your organization/account.
2. Authorize the folder owner's account with offline access. Store the client ID, client secret and resulting refresh token as `GOOGLE_DRIVE_CLIENT_ID`, `GOOGLE_DRIVE_CLIENT_SECRET` and `GOOGLE_DRIVE_REFRESH_TOKEN` in the host's secret manager. Never commit credentials or paste them into chat.
3. For administrator setup, Google's [OAuth Playground](https://developers.google.com/oauthplayground/) supports **Use your own OAuth credentials**. Register its redirect URL on your client, authorize `https://www.googleapis.com/auth/drive`, exchange the authorization code and save the refresh token. This grants broad Drive access to reach your existing folder; consider a dedicated business account. Follow Google's [server OAuth guide](https://developers.google.com/identity/protocols/oauth2/web-server) for production consent and token lifecycle requirements. Refresh tokens for external apps left in Testing may expire quickly.
4. Create a destination folder and set `GOOGLE_DRIVE_FOLDER_ID` to the ID in its URL. The authorized account needs permission to add files and share submission folders with customers there.
5. Configure Resend and the Meta WhatsApp utility template below. Schedule the authenticated job every minute on a host supporting 300-second invocations. Submission consent covers Drive storage and transactional email/WhatsApp updates.

The worker processes one submission per invocation, alternating priority between orders and enquiries. Large archives can continue across invocations with per-file checkpoints. Drive failures retry after a 15-minute lease delay, up to ten failures. Email and WhatsApp retry independently. Drive files use stable app properties so retries can reuse files after a partial archive; rare ambiguous network failures may still cause duplicates. After ten failures, staff must investigate the displayed error; super admins can request an archive retry through the live agent for eligible paid orders. Existing submissions without a work marker are not backfilled. Uploads follow Google's [resumable upload protocol](https://developers.google.com/workspace/drive/api/guides/manage-uploads).

## Production setup

1. Deploy the complete Next.js app to a **Node.js host** with MongoDB TCP access, such as Vercel or a Node container. This is a full-stack app and is not a static export. Standard Cloudflare Workers/Sites hosting does not provide the raw MongoDB TCP access this application requires.
2. Set deployment secrets through the host's secret manager and set `APP_URL` to the canonical HTTPS origin. Staff sign-in sessions use `ADMIN_SESSION_SECRET`.
3. Configure a MongoDB database and allow access from the application host. Unique order/reference indexes and expiring rate-limit indexes are created automatically on the first database connection. Keep regular backups and set your organization's retention policy.
4. Use a Cloudinary account that supports authenticated raw assets. Files are uploaded with random IDs as `authenticated`, not public assets. Downloads are signed and expire after 24 hours. Customers can obtain fresh links through order tracking. Uploaded but abandoned files remain in Cloudinary; apply a retention/cleanup policy before production use.
5. Add a Paystack **test** secret key initially. In Paystack, set the webhook to `https://YOUR_DOMAIN/api/payments/webhook`. The callback is `https://YOUR_DOMAIN/payment/return`. Payment initialization and amount calculations occur server-side. Payment verification checks status, reference, amount in kobo and NGN currency. Webhooks are authenticated with HMAC-SHA512; repeated success events use idempotent notification keys.
6. Configure Resend, verify your sending domain and set `EMAIL_FROM` and `TEAM_EMAIL`. Enquiries are stored before team notifications are queued, so staff can recover them even if a delivery provider fails.
7. Configure Meta WhatsApp Cloud API and an approved **utility template** with two body text parameters: notification subject, and notification body/document links. The recipient must be able to receive that approved template. International phone format is recommended; a leading Nigerian `0` is converted to `234` for sending. The customer's chosen channel controls delivery of completed documents. Submission receipts go to both email and WhatsApp; transactional payment confirmation is emailed.
8. Schedule an authenticated POST to `/api/jobs/notifications` every minute using `Authorization: Bearer YOUR_CRON_SECRET`. The durable MongoDB queue retries pending jobs up to ten attempts; failed provider configuration is shown in the staff workspace. Delivery uses a lease to avoid simultaneous processing. Provider timeouts can still lead to duplicate WhatsApp messages; Resend requests use idempotency keys.
9. Configure Google Drive using the setup above.
10. **Confirm pricing before launch.** `lib/catalog.ts` uses the supplied vehicle-specific rates, ₦5,000 Lagos delivery, and two insurance options. Pickup uses the bus, truck and van rates for its available services. Heavy Duty Permit is available for buses, trucks and vans. Trucks are commercial only. Third-party insurance costs ₦15,000 for private vehicles and ₦20,000 for commercial vehicles. Comprehensive cover costs 5% of vehicle value. Both options incur a ₦3,500 service charge. VAT is calculated on document and insurance service charges, and insurance-only orders have no delivery fee. Confirm these assumptions, permit eligibility, and the insurance fulfillment process before configuring the production Paystack key. Registration and unlisted vehicle types use the enquiry flow for quotes.

### WhatsApp webhook and vendor dispatch

1. Generate a verify token with `openssl rand -hex 32` and save it as `WHATSAPP_VERIFY_TOKEN` in the host's secret manager. Save your Meta app's **App Secret** as `WHATSAPP_APP_SECRET` to authenticate event notifications.
2. Deploy the app with those settings. In Meta's **Configure Webhooks** screen, enter your public HTTPS `APP_URL` with `/api/whatsapp/webhook` appended as the **Callback URL**. Enter the same `WHATSAPP_VERIFY_TOKEN` as the **Verify token** and click **Verify and save**.

3. Subscribe to the **messages** webhook field. Configure `WHATSAPP_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, the customer template and a separate approved `WHATSAPP_VENDOR_TEMPLATE_NAME` using the same two text parameters and `WHATSAPP_TEMPLATE_LANGUAGE`. Signed events record delivery receipts and inbound media references. The worker uses [Meta's media retrieval flow](https://www.postman.com/meta/whatsapp-business-platform/request/ptjyi84/retrieve-media-url).
4. Create a separate private Drive root for `GOOGLE_DRIVE_VENDOR_FOLDER_ID` outside all customer folders. Grant access only to individually named staff and the configured Drive account. Verify inherited permissions. The worker rejects broad sharing and access by the order email. Originals and corrections stay here. Authenticated Cloudinary copies support preview and delivery.
5. Verify the scheduled notifications job, `TEAM_EMAIL`, email sender and provider settings in staging with controlled recipients. Only enable `SUREWAY_VENDOR_DISPATCH=true` in production after testing. Only new approvals of paid live orders made while enabled qualify for automatic dispatch. Enabling the flag does not backfill previous approvals.

Vendors should reply directly to each service request from their registered number or include its exact `SW-R-…` code in the caption. Send one PDF, JPEG or PNG up to 10 MB per service. Combine comprehensive insurance policy and certificate in one PDF. Staff can review unmatched messages in **Communications**, check delivery status and retry failed jobs after resolving the cause. The worker alerts the team about new returns and failed or blocked deliveries. Provider acceptance alone does not confirm receipt.

### Service Documents and customer controls

- In the staff order details, open a supporting upload or output document to view a watermarked image preview. The original download and private Drive archive links are available to super admins. Staff preview sessions use the order’s existing read permission.
- Review the four draft policies in `lib/policies.ts`. Copy the reviewed sections and effective date into `approvedPolicies` to publish that version at its permanent address under `/service-documents`. Publish Privacy and Terms first and verify the homepage footer and both pages while signed out before entering their URLs in Google Auth Platform. Keep policy sources separate from the private customer submission archive set by `GOOGLE_DRIVE_FOLDER_ID`. B2B SLAs belong in separately agreed corporate contracts.
- Tracking allows customers to cancel within 15 minutes of order creation while no requested documents have been created or issued. Staff must use **Mark documents created** as soon as creation is confirmed outside SureWay, before issuing an external document. An already-started checkout can still settle after cancellation; SureWay records the payment on the cancelled order for staff review.
- **Exceptional refund** in the admin order details supports one full or partial Paystack refund per order. Staff record the reason and use **Check status with Paystack** to reconcile the result. If submission is ambiguous or a refund needs additional action, reconcile it against the displayed refund reference in Paystack before taking further action. Run an end-to-end refund using Paystack test mode before using the feature with a live payment.
- **Cookie settings** lets visitors accept or reject optional cookies, select categories, and change preferences from the footer. The current site has no optional analytics or marketing integrations. Any such integration must use the matching preference before loading.

## Validation

Set `PAYSTACK_SECRET_KEY` to an `sk_test_…` or `sk_live_…` key to select the Paystack environment. Both run the same order, archive, notification, document and admin workflows. Drive and messaging use the configured providers, so use synthetic order details and controlled recipients when testing. Each order's payment environment is retained for verification and refunds after key rotation. With no recognized key, checkout stays in preview.

```sh
npm run typecheck
npm test
npm run build
npm start
```

Launch checks: test a successful and cancelled Paystack transaction, confirm webhook replay does not duplicate the payment state, verify uploads and private file links, complete an order through the staff workspace, verify customer email/WhatsApp delivery, submit a fleet enquiry and confirm team receipt, and check desktop/mobile keyboard navigation. Credentials were not supplied with the request, so external-service integration checks must use your test accounts.

## Operations and limits

Staff sessions use eight-hour signed HTTP-only cookies and check the staff account and role on every protected request. Disabling or re-enabling a staff account invalidates earlier sessions. Secure cookies require HTTPS in production. Mutating browser endpoints check the canonical request origin. MongoDB rate limiting protects login, order creation, uploads and tracking. Configure your hosting proxy to provide a trusted client IP header. Tracking requires both a high-entropy order reference and the email. Treat both as private. Enquiries retain a 200-record limit. Notification job execution requires an external scheduler.

The collection point, regulatory eligibility, processing timelines and delivery coordination are confirmed directly by the team. The app does not claim a guaranteed completion date. The Unilever reference comes from the project brief; no additional customer logos or testimonials are invented.

## Project structure

- `components/platform.tsx`: responsive customer website and request flows.
- `app/admin/page.tsx`: staff workspace.
- `app/api/`: orders, enquiries, file uploads, payments, admin and notifications.
- `lib/catalog.ts`: service catalogue and server-shared pricing.
- `lib/validation.ts`: request validation.
- `lib/server.ts`: MongoDB access, sessions, rate limiting and readiness.
- `lib/files.ts`: authenticated Cloudinary storage.
- `lib/paystack.ts`: server-side payment verification.
- `lib/notifications.ts`: durable email/WhatsApp delivery queue.
- `tests/pricing.test.ts`: pricing and validation checks.

### B2C AI order review

Production reviews are enabled by default when live Paystack checkout and the hosted Master Operations Agent are configured. Set `OPENAI_B2C_LIVE_REVIEW_ENABLED=false` to pause live reviews. For synthetic orders, enable `OPENAI_B2C_PILOT_ENABLED=true` with Paystack test checkout and a saved OpenAI agent.

The backend queues an assessment in the same MongoDB update that records the first verified payment. The standard assessment uses service categories, vehicle category, permit request types, declared upload types and the vehicle confirmation flag. If a live customer opts into document review at checkout, the first assessment also sends their contact details, vehicle and insurance information covered by their consent, the verified Paystack amount, currency, confirmation time and transaction identifiers, and copies of their supporting uploads. The Files API copies expire after one hour and the app requests deletion when the review finishes. Staff acknowledgements use the standard assessment data.

In **Admin → B2C operations**, open the order and use **Refresh assessment** to see its progress. A Super Admin can accept or dismiss the recommendation. The decision is recorded before the agent acknowledges it. The timeline includes payment, assessment, review, and failure events. **Run pending assessment** recovers a queued, failed, stale or expired run within the attempt budget. Staff retain control of fulfilment and document release.

Set `OPENAI_B2C_PILOT_EMAIL` only for an authorized test recipient. When set, the app queues a generic test email through the existing Resend worker. Verify actual provider delivery in Notifications. Leave this variable blank to run the pilot without sending email.

### Corporate fleet pilot

Company representatives register or sign in at `/corporate`. In **Admin → B2B operations**, a Super Admin verifies the representative and sets the agreed licence renewal price per vehicle. Corporate accounts and work are stored in MongoDB. The existing Google Sheets register keeps its own data source.

Upload a plain `.xlsx` workbook of up to 512 KB and 1,000 vehicles. On the first sheet, use the following headers in this exact order.

| Vehicle ID | Plate | Vehicle type | Licence expiry |
| --- | --- | --- | --- |
| FLEET-001 | ABC 123 XY | Car | 2027-01-31 |

Use a stable text ID for each vehicle. The supported vehicle types are `Car`, `SUV`, `Pickup`, `Truck`, and `Bus/Van`. Use an Excel date or `YYYY-MM-DD` for the expiry. Leave it blank when unknown. Reimporting an ID updates that vehicle. Omitting a vehicle leaves its existing record in place.

Company representatives can quote up to 200 vehicles with a licence due within 30 days or already expired. They submit the quote to SureWay. A Super Admin records an approved credit reference before the backend creates one queued work item per vehicle. Staff can start each item individually. Both views use the same work record and show the current status after refresh.

Set `OPENAI_CORPORATE_AGENT_ENABLED=true` to offer optional summaries. They use the configured hosted `OPENAI_MASTER_AGENT_ID` or `OPENAI_AGENT_ID` and `OPENAI_API_KEY`, with `OPENAI_PROJECT_ID` when required. The backend sends aggregate counts and enforces pricing, approval and work status independently.

The pilot covers one representative, one service and an approved corporate credit workflow. Purchase orders, live payments, invoices, vendor assignments, QA, final document delivery and scheduled reminders are outside this pilot.
