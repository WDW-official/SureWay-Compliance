# Business and operational workflows

**Version 1.0.0**

## Retail submission and fulfilment

1. A visitor browses services, selects a vehicle type, adds eligible documents or insurance, enters contact/vehicle details, chooses delivery and follow-up channels, uploads evidence and confirms consent. There is no customer registration, password, account verification or persistent customer profile. The UI uses browser local storage for the cart and previews. See `components/platform.tsx` `checkout/pay`.
2. Server validates the request and recalculates pricing. Eight services are configured. Car/SUV/heavy tiers apply where specified, Pickup follows the heavy pricing tier, and Heavy Duty Permit is available to Bus or Truck / van. Document fees and charges are summed, VAT is 7.5% of the service charges, and Lagos document delivery adds ₦5,000. Collection is free and insurance-only has no delivery fee. Third-party insurance is ₦15,000, comprehensive is 5% of reported value at kobo precision. No rate versions, insurer API or quote approval. See `lib/catalog.ts` `servicesForVehicle/calculatePricing`.
3. CMR and Tint each require new/renewal selection. Any new request in the order requires Vehicle Licence. Renewals accept Vehicle Licence or Proof of Ownership. The customer declares that files belong to the vehicle. File content is not matched to the declared type or plate automatically. Other submissions can include optional evidence. There is no renewal schedule, expiry register or automated repeat order.
4. Live and local test orders use MongoDB, start `payment_pending` and return a reference plus a payment access token. Paystack checkout opens only after creation. Live archives and queued acknowledgements can happen before payment. Local explicit test orders omit submission markers and notifications. See `app/api/orders/route.ts`, `lib/submissions.ts`.
5. Verified Paystack settlement writes `paid` and provider transaction facts. Staff manually manage progress. Typical sequence is `paid → processing → soft_copies_ready → ready_for_collection/out_for_delivery → completed`. Digital insurance skips collection/dispatch. The API validates target state and selected conditions but does not enforce every chronological adjacency or prevent every backwards transition. `completed` cannot return to fulfilment, and `payment_pending` or `cancelled` cannot be processed. `soft_copies_ready` and `completed` require at least one output. Staff can set `documentsCreatedAt` from paid/processing. See `app/api/admin/orders/route.ts` `PATCH`, `app/api/admin/orders/documents-created/route.ts`.
6. Quality assurance and controlled release are missing as separate steps. Uploading a staff file can make it visible through customer tracking and attach it to the current status notification, regardless of formal review. Collection/dispatch states lack carrier, handover receipt and proof of delivery. See `app/api/orders/track/route.ts` and admin `PATCH`.

## Cancellation and refund

- For authenticated-by-reference/email tracking, self-service cancellation is available strictly before 15 minutes from creation for `payment_pending/paid/processing`, without output files, a creation marker, or prior issuance states in history. Database predicates arbitrate races. `cancelled` is terminal for normal processing. Replaying a cancellation returns the stored state. A verified payment that arrives after cancellation is recorded while status stays cancelled. Staff review any refund.
- The refund endpoint allows an administrator to request one full or partial refund with a 10–250 character reason after verified payment. It checks the selected mode, caps the amount at the total and claims a deterministic refund reference before contacting Paystack. Staff manually refresh the state. Provider processing status stays separate from order status. Pending/uncertain cases and processed full refunds can pause fulfilment. See `lib/cancellation.ts`, `lib/refunds.ts` and the cancel/refund routes.
- Draft consumer terms discuss statutory remedies and exceptions. The approved policy registry is empty. Refund authorization is currently a shared admin action, without a distinct reviewer, formal approval record or automated out-of-window complaint workflow. See `lib/policies.ts`.

## Corporate, procurement, invoicing and support

| Workflow | Source-grounded coverage |
|---|---|
| B2B onboarding | Fleet enquiry with company and size, team notification and manual follow-up. No corporate verification, tenant provisioning, contacts/entitlements, rates, credit approval or separate SLA tooling. Executive brief’s proposed SLA separation is a policy/business requirement. |
| Vehicle registration help | Registration enquiry form, then manual follow-up. No dedicated online issuance workflow for this enquiry. |
| Complaints | `support` enquiry can capture a complaint as free text. Staff states `new/contacted/resolved`. No priority, owner, SLA, escalation or customer-visible ticket timeline. |
| Procurement/vendor and invoice generation | Missing. No vendor assignments, purchase orders, invoices, balances or disbursements. |
| Administrative approvals | Shared administrator can upload, update, cancel via normal customer rule if eligible, and invoke refund roles exposed by the admin endpoints. No maker-checker or delegated permissions. Order status history records time and status only. |

**Document drift.** The older workflow plan describes a six-service catalogue and no vehicle-specific pricing. The current catalogue has eight services and tiered vehicle prices. The plan predates cancellation, refunds, receipt archiving and the acknowledge-only Meta webhook. Earlier validation notes are historical, not current test results.
