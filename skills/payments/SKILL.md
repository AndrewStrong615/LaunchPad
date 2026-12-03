---
name: payments
description: Add payments and a paywall to an app. Stripe Checkout + Billing Portal for web (or the Paddle, Polar or Lemon Squeezy the app already uses), RevenueCat for iOS/Android subscriptions. Used by the payments and paywall launch steps.
---

# Payments and paywall

Goal: a user can upgrade to the app's paid tier, the app knows they're paid, and they can manage or cancel. Stay in **test mode** until the user explicitly says go live.

## Decide the offer
From reading the app, propose the paid tier (name it "<App> Pro"), what it unlocks, and prices (default: monthly + yearly, yearly ≈ 2 months free). Confirm with the user in one line before creating products.

A shop, a bakery, a restaurant or anything else that sells orders rather than a plan: use Checkout with `mode: 'payment'` (prices from the app's own menu or catalog can go in `price_data`), and the webhook needs only `checkout.session.completed` (plus `checkout.session.async_payment_succeeded` if delayed payment methods are on). Liftoff checks it as one-time sales from the code.

## Web (Stripe)
1. Install `stripe` (server) and, if the client needs it, `@stripe/stripe-js`.
2. Create the product and prices via the API, keys injected: `liftoff exec --only stripe -- node scripts/create-stripe-products.mjs` (write the script; idempotent by `lookup_key`). Or `liftoff exec --only stripe -- stripe products create ...` if the Stripe CLI exists.
3. Server routes:
   - `POST /api/checkout` → Checkout Session (`mode: 'subscription'`, `client_reference_id` = user id, success/cancel URLs).
   - `POST /api/portal` → Billing Portal session.
   - `POST /api/stripe/webhook` → verify with `stripe.webhooks.constructEvent` and the raw body; on `checkout.session.completed`, `customer.subscription.updated|deleted` update the user's `plan` in the database (Supabase table `subscriptions` if Supabase is used); on `invoice.payment_failed` send the failed-payment email if the email step is done.
   - When handling an event fails (the database write, a call to a POS or another service), the webhook must answer with an error (500), never 200, so Stripe tries again; report the error (Sentry's `captureException`, or the app's error tracker) so someone is told; check every answer (Supabase returns `{ error }` instead of throwing, `fetch` doesn't fail on a 500: check `res.ok`); give calls to other services a time limit (`signal: AbortSignal.timeout(5000)`); and make the work safe to repeat (upsert by the event or session id), since Stripe's retries can bring the same event twice. `liftoff scan` checks the first four (`pay-hook-retry`, `pay-hook-alert`, `pay-hook-calls`, and `pay-hook-found` for a webhook at all).
   - Register the webhook endpoint in Stripe at the **deployed** URL (`<live url>/api/stripe/webhook`). Hosting runs before payments for this reason; for local work use `stripe listen --forward-to`. Record it: `liftoff record payments --resource stripe:webhook:<id>`.
4. Paywall UI: an upgrade screen listing Pro features with yearly preselected, plus a gate component/hook (`usePro()`) that reads the server-side entitlement. Never trust a client flag.
5. Put `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` and price ids in the host's env vars, not the repo. In Liftoff Cloud, copy connected keys with `vercel_set_env` (Vercel), `netlify_set_env` (Netlify) or `supabase_set_secret` (Supabase Edge Functions, where Lovable apps keep their webhook and checkout code).
6. If the app has analytics (PostHog), send `upgraded_to_pro` (with `plan` and `price`) once, when a person's Pro first unlocks (from the webhook server-side, or in the app the first time it sees Pro after Checkout), and `paywall_viewed` where the upgrade screen shows. Analytics may have run before payments existed, so check: `liftoff verify --only ana-events` needs `upgraded_to_pro`.

## Web, when the app sells through Paddle, Polar or Lemon Squeezy
These are merchants of record: they collect and file sales tax for the user, for a bigger cut. If the app already uses one (`payments:` in `liftoff status --json`), or the user picks one, keep it; replacing it is the user's call. Same goals as Stripe, in sandbox mode:
- **Paddle** (`PADDLE_API_KEY`, `pdl_sdbx_apikey_…` works on `sandbox-api.paddle.com`): products and prices through the API; Paddle.js overlay checkout with the user id in `customData`; a notification destination at `<live url>/api/paddle/webhook` for `transaction.completed`, `subscription.updated`, `subscription.canceled`, verified with the `Paddle-Signature` header; the customer portal link for managing.
- **Polar** (`POLAR_ACCESS_TOKEN`, sandbox at `sandbox-api.polar.sh`): products, a checkout session with the user id in `external_customer_id` or metadata, a webhook endpoint for `order.paid` and `subscription.revoked` (or `subscription.canceled`) verified with Standard Webhooks, and the customer portal.
- **Lemon Squeezy** (`LEMONSQUEEZY_API_KEY`): published products and variants, checkout with `checkout_data.custom.user_id`, a webhook verified with `X-Signature`. Lemon Squeezy takes no new sign-ups and shuts down on March 31, 2027, so Liftoff adds a task to plan the move; don't start a new app on it.

- **PayPal** (`PAYPAL_CLIENT_ID` + `PAYPAL_CLIENT_SECRET`, sandbox at `api-m.sandbox.paypal.com`): orders created and captured on the server (or plans for subscriptions), a webhook for `PAYMENT.CAPTURE.COMPLETED` (and `BILLING.SUBSCRIPTION.ACTIVATED`/`CANCELLED` for plans) that posts to `/v1/notifications/verify-webhook-signature` with `PAYPAL_WEBHOOK_ID` and refuses anything but `verification_status: SUCCESS`. Pick the sandbox or live host from a setting, never a hard-coded one.

`liftoff verify --only pay-products,pay-webhook,pay-live` checks Paddle, Polar, Lemon Squeezy and PayPal the same way it checks Stripe. For Paddle and Polar `pay-e2e` is proven from a completed sandbox purchase and a cancelled subscription in the last 30 days, and `pay-delivery` from their delivery records. Lemon Squeezy and PayPal don't share delivery records, so those two stay the owner's to tick, unless the owner turned on event copies in Liftoff Cloud (Live tab): then Liftoff's own webhook gets a copy of each event, and the app's webhook must check in for every event it receives. Add this line right after the event is handled (and after the signature check), for every event type, using the parsed event: `await fetch(process.env.LIFTOFF_CHECKIN_URL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(event), signal: AbortSignal.timeout(3000) }).catch(() => {});`. The owner puts the check-in address from the Live tab in `LIFTOFF_CHECKIN_URL` on the host.

## iOS / Android (RevenueCat)
1. Expo/React Native: `react-native-purchases` (+ `react-native-purchases-ui` for a ready paywall). Flutter: `purchases_flutter`. Native: the RevenueCat SPM / Gradle package.
2. Configure at app start with the public SDK key per platform; call `logIn(userId)` after auth.
3. Entitlement `pro`; offering `default` with monthly + yearly packages. Products must also exist in App Store Connect / Play Console: add a **blocking task** for the user if you can't create them via API.
4. Paywall screen with Restore Purchases, gate with `customerInfo.entitlements.active.pro`.
5. Web part of a mobile app (if any) uses Stripe as above; RevenueCat can sync Stripe subscriptions.

## Record
- Each file you add or change: `liftoff record payments --file <path>`; each product/price: `liftoff record payments --resource stripe:price:<id>`.
- Check with `liftoff verify --only pay-products,pay-webhook` and `liftoff scan` before marking done. `pay-delivery` (events Stripe, Paddle or Polar couldn't deliver to the webhook) and the `pay-hook-*` checks come from those services and the code: fix what they say instead of ticking them.
- `liftoff step payments done --provider stripe` / `liftoff step paywall done --provider revenuecat`
- Tick: `pay-sdk`, `pay-webhook`, `pay-entitlement`, `pay-portal`, `pay-restore` (mobile), `pay-products` (once products exist).
- Task (blocks release): "Switch payments to live keys" unless the user already went live. `/liftoff:go-live` does that switch.
- Record the provider you used: `liftoff step payments done --provider paddle` (or polar, lemonsqueezy, paypal). Verify picks the checks for that provider from it.

## A service Liftoff doesn't list
If the user added the provider themselves (Liftoff Cloud: `customServices` in `liftoff_plan`), keep the goals above and get the how from its docs: read them with `liftoff_docs` (start at the link the user gave; `/llms.txt` or an OpenAPI file are quicker when they exist), call its API with `liftoff_call`, and have the app read the key from the env var named `keyName`. Use its test or sandbox mode. `liftoff verify` can't check it: tick the items you tested yourself (they show as reported), and record the service's name as the provider.
