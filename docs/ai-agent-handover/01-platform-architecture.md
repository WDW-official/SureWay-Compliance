# Platform architecture

**Version 1.0.0 · Implemented in source unless stated otherwise**

SureWay is one Next.js App Router application. Node.js route handlers are the backend and MongoDB is the system of record. The browser has no direct Paystack, MongoDB, or Drive credentials. The customer app supports a catalogue, cart, three-step checkout, uploads, tracking, cancellation, and fleet/registration/support enquiries. The staff app at `/admin` lists orders, enquiries and unfinished notification jobs, manages document progress and uploads, and initiates or refreshes exceptional refunds.

```mermaid
flowchart LR
  Customer[Customer browser] --> Web[Next.js customer pages and route handlers]
  Staff[Staff browser] --> Admin[Next.js staff pages and route handlers]
  Web --> DB[(MongoDB)]
  Admin --> DB
  Web --> Cloud[Authenticated Cloudinary files]
  Admin --> Cloud
  Web --> Pay[Paystack hosted checkout]
  Pay -->|signed charge event| Web
  Scheduler[External scheduler] -->|authenticated POST| Worker[One Next.js worker endpoint]
  Worker --> DB
  Worker --> Cloud
  Worker --> Drive[Google Drive private archive]
  Worker --> Email[Resend]
  Worker --> WA[Meta WhatsApp Cloud API]
  Meta[Meta webhook] -->|verification and signed events| Web
  Agents[External agents, proposed] -.-> Gateway[Scoped agent gateway, proposed]
  Gateway -.-> Web
```

| Boundary | Implementation and source |
|---|---|
| Frontend | TypeScript, React 19, Next.js 16, CSS/Tailwind tooling and Lucide. `app/page.tsx`, `app/layout.tsx`, `components/platform.tsx`, `app/globals.css`. |
| API | App Router handlers under `app/api`. Zod for order, enquiry, cancel and refund inputs, with manual checks elsewhere. `lib/validation.ts`, `lib/server.ts`. |
| Database | Official MongoDB driver 6.x, database override with default `sureway`, lazy connection and index creation in `lib/server.ts` `db`. Types are inferred from writes rather than ODM migrations. |
| Authentication | Customer order tracking uses reference plus email. Payment initialization uses reference plus opaque order access token, stored as a hash. Admin uses one shared password and a signed session cookie. Webhooks and job routes have separate authentication. |
| File stores | Cloudinary authenticated raw files store uploads and staff outputs. Drive archives submitted metadata and supporting files to one configured root. MongoDB stores metadata and workflow state. `lib/files.ts`, `lib/drive-client.ts`, `lib/submissions.ts`. |
| Background work | `POST /api/jobs/notifications` calls `processSubmissions`, then `retryNotifications`. Some notification attempts occur inline through `queue`. There is no in-repository scheduler. |
| Hosting | `next.config.ts` sets standalone output and baseline response headers. README describes Vercel or Node hosting with MongoDB TCP access and an external scheduler. Live deployment, environment bindings and scheduler activity were unverified. |
| Public policies | The Service Documents index and cookie preferences exist. `approvedPolicies` is empty in this snapshot so policy pages require approved snapshots before publication. `app/service-documents`, `lib/policies.ts`, `components/cookie-preferences.tsx`. |

**Environment variable names only**

| Purpose | Variables |
|---|---|
| Platform | `APP_URL`, `MONGODB_URI`, `MONGODB_DB`, `ADMIN_PASSWORD`, `ADMIN_SESSION_SECRET`, `CRON_SECRET`, `PRICING_CONFIRMED`, `NODE_ENV` |
| Payments | `PAYSTACK_SECRET_KEY`, `LOCAL_PAYSTACK_TEST` |
| Cloudinary | `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET` |
| Drive | `GOOGLE_DRIVE_CLIENT_ID`, `GOOGLE_DRIVE_CLIENT_SECRET`, `GOOGLE_DRIVE_REFRESH_TOKEN`, `GOOGLE_DRIVE_FOLDER_ID` |
| Email | `RESEND_API_KEY`, `EMAIL_FROM`, `TEAM_EMAIL` |
| Meta outbound | `WHATSAPP_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_TEMPLATE_NAME`, `WHATSAPP_TEMPLATE_LANGUAGE` |
| Meta webhook | `WHATSAPP_VERIFY_TOKEN`, `WHATSAPP_APP_SECRET` |

Readiness in `isLive` checks variable presence, minimum administrator secret lengths and pricing confirmation. It does not probe providers, folder permissions, template approval or job scheduling. The scheduler secret is checked separately by its route. Browser preview uses local storage. Explicit localhost Paystack test mode uses MongoDB and hosted test checkout while suppressing order notifications and Drive submission jobs.
