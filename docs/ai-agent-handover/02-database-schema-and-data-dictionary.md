# Database schema and data dictionary

**Version 1.0.0 · Inferred from source writes**

The application uses MongoDB without an ODM schema or collection validators in this repository. Required below means required by the normal application writer. Existing documents may omit fields. No database was connected to for this audit. MongoDB automatically assigns ObjectId `_id` to the order, enquiry and notification inserts/upserts, while rate-limit documents use string IDs.

## orders

One record per retail order with embedded contact, vehicle, quote, payment and refund data. There are no customer, vehicle or payment foreign keys. Sources `lib/validation.ts` `orderSchema`, `app/api/orders/route.ts` `POST`, `lib/paystack.ts` `settle`, `app/api/admin/orders/route.ts` `PATCH`, and refund/cancel/creation handlers.

| Fields | Type and presence | Validation or meaning |
|---|---|---|
| `_id`, `reference`, `accessTokenHash` | ObjectId and strings, created by writer | `SW-` plus 16 uppercase hex characters. SHA-256 of a random opaque token. Unique index only on string references. |
| `name`, `email`, `phone` | Required strings | Name trimmed 2–100, email lowercased and max 200, phone characters constrained with 10–15 digits after stripping punctuation. |
| `vehicleType`, `make`, `plate` | Required strings | Vehicle enum in catalogue, make 2–100, plate 3–30. “Other / not sure” excluded from orders. No normalised vehicle master. |
| `services`, `insurance`, `requests` | Required service ID array, optional discriminated object, defaulted map | At least one document or insurance. Insurance `third-party` or `comprehensive` with positive, valid two-decimal `vehicleValue`. `requests.cmr/tint` use `new/renewal` when selected. |
| `delivery`, `address`, `channel` | Required enums, defaulted address string | Delivery or collection. Address max 500 and at least 10 for document delivery, cleared if no shipping. Insurance-only forces collection internally. Channel email, WhatsApp or both. |
| `uploads`, `documents` | Arrays, default empty | Uploads are existing supporting documents with customer-selected `documentType`. Documents are staff output files. Each stored item has `publicId`, `name`, `resourceType`, `bytes`. Types `vehicle-licence`, `proof-of-ownership`, `other`. Uploads max 10 per create request, duplicate object IDs rejected in that request. |
| `documentsBelongToVehicle`, `consent` | Booleans | Vehicle attestation required for selected CMR/Tint. Submission consent must be true. |
| `quotedTotalKobo`, `pricing`, `total` | Positive integer, object, number | Client quote rechecked in kobo. Snapshot `items[]` with `id/name/fee/charge`, plus `documents/charges/premium/vat/shipping/total` in naira. |
| `status`, `createdAt`, `updatedAt` | Required string and BSON dates | Initial `payment_pending`. See workflows for the transition rules. |
| `paidAt`, `paystackTransactionId` | Optional BSON date and string | Verified Paystack charge. Date records server settlement time. |
| `cancelledAt`, `documentsCreatedAt` | Optional BSON dates | Cancellation and document-creation markers. |
| `fulfillmentRevision`, `history` | Optional integer and array of `{status, at}` | Optimistic version check and fulfilment transition history. History lacks individual actor identity. |
| `refund` | Optional embedded object | `reference` and `reason` strings, positive integer `amountKobo`, `status`, BSON `requestedAt`, optional numeric `providerId` and BSON `checkedAt`. One application-created refund per order. |
| `paymentMode` | `test` or `live` | Paystack environment inferred from the key at order creation. Legacy orders can have a boolean test marker. Both modes queue normal submissions. |
| Archive fields | See below | Normal order writer sets `submissionState=pending` and `submissionAttempts=0`. |

## enquiries

Sources `lib/validation.ts` `enquirySchema`, `app/api/enquiries/route.ts`, `app/api/admin/enquiries/route.ts`, `lib/submissions.ts`.

| Fields | Type and presence | Meaning |
|---|---|---|
| `_id`, `name`, `email`, `phone`, `consent` | ObjectId, shared contact fields and required true boolean | No verified customer ID. |
| `kind`, `company`, `fleetSize` | Required enum, defaulted string, optional coerced integer | `fleet/registration/support`. Fleet needs trimmed company length at least two and fleet size 1–100,000. Company max 150. |
| `documents`, `message` | Defaulted string array and string | Up to 10 document-interest labels of max 100 chars and message max 3,000. No attachment uploads in this form. |
| `status`, `createdAt`, `updatedAt` | String and dates, updated optional | `new/contacted/resolved`. No staff assignee. |
| Archive fields | See below | New records enter the same worker as orders. `ENQ-<ObjectId>` is derived for messages, not stored as a public lookup key by the enquiry handler. |

## Archive fields shared by orders and enquiries

`submissionState` is `pending/archived`. `submissionAttempts` is a failure count. Optional `submissionLockedUntil`, `archivedAt` are BSON dates, and `submissionError` is a string. `driveFolderId` is a provider identifier. `driveFiles` maps stable file keys to `{id,name}`. `archivedFileKeys` is an array of completed keys. Pending records with at least ten failures remain pending but excluded from work. Compound indexes use `submissionState, submissionLockedUntil, createdAt` in both collections. See `processSubmissions`.

## notification_jobs

`key` unique string, `to`, `subject`, `text` strings, optional `phone`, `files` array of stored file metadata, boolean `emailSent` and `whatsappSent`, integer `attempts`, `status` in `pending/sending/sent`, `createdAt` date, optional `lockedAt`, `sentAt` dates and `lastError` string. Business linkage lives in key conventions rather than validated foreign keys. Flags reflect provider request acceptance or absence of a recipient, not verified delivery. See `lib/notifications.ts` `queue/deliver/retryNotifications`.

## rate_limits

`_id` string hashes an IP, operation key and current minute. `count` increments atomically and `expiresAt` is set on insert to roughly two minutes later, with a TTL index. The IP derives from the first forwarded entry or a local fallback. See `lib/server.ts` `limit`.

## Other requested records

| Domain | Representation |
|---|---|
| Customers, corporate clients and users | Contact snapshots on orders/enquiries, optional company name on enquiry, shared admin session. No persistent customer, corporate account, contact role or user model. |
| Vehicles, document types, renewal dates | Vehicle fields embedded in orders. Service IDs, vehicle enum and upload types defined in `lib/catalog.ts`. No per-vehicle register, typed output document version, issue date or expiry/renewal model. |
| Pricing and payments | Static catalogue plus embedded order pricing and settlement fields. No standalone rate, quotation, payment attempt or ledger collection. |
| Invoices, vendors, procurement and approvals | Missing models and workflow. |
| Refunds | One embedded refund record, no refund ledger or approvals collection. |
| Communication history and audit | Notification queue and limited order-history arrays. No conversation, transcript, delivery receipt, actor-attributed approval or append-only audit collections. |

Synthetic order fragment `{"reference":"SW-0000000000000001","email":"customer@example.invalid","vehicleType":"Car","make":"Example vehicle","plate":"TEST 001","services":["vehicle-licence"],"status":"payment_pending","total":7225}`. This is an illustrative projection, not a complete insert payload.
