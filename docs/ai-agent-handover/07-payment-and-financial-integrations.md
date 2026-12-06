# Payment and financial integrations

**Version 1.0.0 · Paystack implementation observed in source**

| Stage | Source behaviour |
|---|---|
| Reference and identity | `POST /api/orders` builds `SW-` plus 8 random bytes in uppercase hex. MongoDB enforces uniqueness on string references. A random access token is returned at create and only its SHA-256 hash is stored. |
| Initialization | `POST /api/payments/initialize` requires matching browser origin, approved checkout mode, matching token, pending status and matching test marker. It uses stored NGN total in kobo, customer email, order reference and callback under `APP_URL`. It returns only an HTTPS `checkout.paystack.com` URL. |
| Verification | `GET /api/payments/verify?reference=…` uses the Paystack verify call with a server key and calls `settle` upon a usable result. `app/payment/return/page.tsx` reads the reference. The GET can write state and trigger notifications. |
| Webhook | `POST /api/payments/webhook` validates the raw body with HMAC-SHA512 and `x-paystack-signature`. Only `charge.success` triggers `settle`. Other event types are acknowledged. |
| Matching and settlement | `settle` checks successful status, NGN, matching reference and exact amount. Test orders additionally require Paystack test domain. Atomically changes a pending order to paid. Writes `paidAt` and `paystackTransactionId`. A charge for a cancelled order records payment without reopening it. |
| Duplicate handling | Unique order reference and conditional state updates prevent repeated transition. Notification keys are stable. The UI retains an in-memory pending order for retries. There is no API idempotency key, persistent initialization session/recovery, payment-attempt ledger or explicit webhook deduplication log. Verify concurrency and provider duplicate/timeout behaviour in staging. |
| Refunds | Admin POST accepts one full or partial refund, with a verified transaction and a recorded reason. Amount is capped to the order total. A conditional write reserves `REFUND-<order reference>` before provider submission. An uncertain result remains reserved and gets a 502. Staff can refresh via Paystack transaction/refund search. |

**State and units.** Stored order statuses are `payment_pending`, `paid`, fulfilment states and `cancelled`. The `paidAt` marker distinguishes paid cancelled orders. Tracking can derive refund status `review`. Refund persistence uses `submitting/pending/processed/failed/needs-attention`. Unknown provider states map to pending. Order quote snapshots use naira. Provider amounts and refund inputs use kobo integers. There are no partial customer payments, invoice balances, payout/vendor payment, or automated financial reconciliation in source. Refund events do not automatically update refund state.

**Environment separation.** The server-only `PAYSTACK_SECRET_KEY` selects the Paystack environment. Both key types use the same order, archive and notification workflow. Each order retains its payment environment for verification and refunds. Test payment keys do not switch the app’s configured storage or messaging providers. See README for checkout setup.

**Agent access proposal.** An authorized, tenant-scoped read projection may return order reference, currency, amount, paid/unpaid state, settlement timestamp, refund status and amount. Customer-facing tools should omit Paystack IDs unless there is an approved operational need. Verification for agents should read a settled snapshot. Payment return, live verification, initialization and refund endpoints stay outside agent credentials. Finance personnel make and approve payment/refund actions in an attributed backend workflow. No agent receives provider credentials, bank/beneficiary authority, card data or broad reconciliation exports.
