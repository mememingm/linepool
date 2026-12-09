# Stripe card recharge — deployed (2026-12-04)

Branch `feat/stripe-recharge`, worktree `D:\ownline-stripe` (from D:\ownline-home HEAD f6f26d5 + its uncommitted tree):
Production: `/srv/ownline/releases/20261204-stripe-otp` (deployed 2026-12-04); rollback `/srv/ownline/releases/20261204-stripe`.
- cda8c35 snapshot of D:\ownline-home uncommitted working tree (trial-guard/turnstile)
- 3816720 port of D:\ownline-patches\20261204-otp-admin\frontend.diff (so web builds match live)
- 2f2f74a feat(recharge): Stripe card top-ups beside USDT
- 473e045 this deploy doc
- (fee commit) feat(recharge): card processing surcharge (gross-up) so the merchant nets the credited amount

Prebuilt overlay (built in Hark sandbox from that tree): /workspace/work/stripe/bundle/ownline-stripe-fee-20261204.tgz
(paths relative to the release root). It supersedes ownline-stripe-20261204.tgz (same file set, rebuilt with the surcharge).

## Files that change
Backend dist (services/core/dist/core/src/):
- payment/stripe.js (new), payment/payssion.js, payment/notification-body.js
- ownline/recharge.js, ownline/recharge-controller.js, ownline/http-configuration.js, ownline/module.js
- environment.js
Contracts: packages/contracts/dist/ownline.js (+ .d.ts)
Web: apps/ownline-web/web-dist (full rebuild incl. seo-prerender; contains the otp-admin admin page)

Live (current -> 20261204-tencent-ses-only) dist for all 8 backend files + contracts ownline.js is byte-identical to a compile of the base source,
so overlaying them drops nothing. tencent-ses-only's own changes (forward-senders, password-recovery, registration-email, tencent-ses) are untouched.

## Migration
None. recharge_orders.payment_method is free text (no CHECK); point_exceptions.kind free text.

## Env (names only, /etc/ownline/runtime.env)
- STRIPE_SECRET_KEY (rk_live_..., restricted "one-time payments" needs Checkout Sessions write incl. expire)
- STRIPE_WEBHOOK_SECRET (whsec_...)
- OWNLINE_STRIPE_ENABLED=false first; true to show the channel. With keys set and flag false, existing Stripe orders still settle.
- OWNLINE_STRIPE_FEE_PERCENT=4.4 (optional; default 4.4 = 2.9% + 1.5% international card, worst case; max 2 decimals, 0-20)
- OWNLINE_STRIPE_FEE_FIXED_CENTS=30 (optional; default 30, integer 0-500)
  Both are read at API start; changing them needs an ownline-api restart and only affects new orders (each order stores its own fee).
Return URL uses OWNLINE_PUBLIC_BASE_URL (https://getownline.com) + /app/points?recharge=<id>#recharge.

## Steps
1. cp -a /srv/ownline/releases/20261204-tencent-ses-only /srv/ownline/releases/20261204-stripe
2. tar -xzf ownline-stripe-fee-20261204.tgz -C /srv/ownline/releases/20261204-stripe (chown admin like the others)
3. add the env lines (flag false; the two FEE lines are optional, defaults shown above), ln -sfn the release to /srv/ownline/current, restart ownline-api + ownline-worker
4. check: POST /api/ownline/recharge/stripe/webhook with junk -> 400 PAYMENT_SIGNATURE_INVALID (not 404);
   Stripe dashboard "Send test event" -> 200 {handled:false}
5. flip OWNLINE_STRIPE_ENABLED=true, restart api, do one small live card payment (e.g. $1 credit -> $1.36 charged), verify the
   credit is $1.00, the Checkout page shows the separate "银行卡通道费 / Card processing fee" line, webhook 200, and in the Stripe
   balance transaction that net >= $1.00; then refund it in Stripe and see the admin row flagged.

## Rollback
ln -sfn /srv/ownline/releases/20261204-tencent-ses-only /srv/ownline/current; restart api+worker. Env lines can stay (ignored by old code).

## Route / raw body
nginx `location ^~ /api/` proxies to 127.0.0.1:3030 without touching the body; Nest gets the raw bytes via the route-specific
raw() parser (512kb) registered before the JSON parser. Before deploy the path answers 404 (route not yet present).
Stripe webhook endpoint we_...VWD already points at https://getownline.com/api/ownline/recharge/stripe/webhook,
version 2026-11-18.endive, events: checkout.session.completed, async_payment_succeeded, charge.refunded, charge.dispute.created.
Site is behind Cloudflare (origin firewall allows CF IPs only) — Stripe's calls come through CF; a CF WAF/bot rule could block them (not verified).

## Behaviour notes
- Card only (payment_method_types=card), min $0.50, session expires 31 min, one session per order (Idempotency-Key).
- Card surcharge (gross-up): the buyer picks the credit X; charged = ceil((X + fixed) / (1 - pct)) cents, defaults pct 4.4%, fixed $0.30.
  Examples: $5 -> $5.55 (fee $0.55), $10 -> $10.78 (fee $0.78), $50 -> $52.62 (fee $2.62). Worst-case Stripe fee (4.4% + 30c) leaves >= X.
  (Exact formula gives $10.78 for $10, not $10.77: $10.77 nets $9.996 at 4.4% + 30c before Stripe's own cent rounding.)
- Credited points = X (not the charged amount); amount_minor/points on recharge_orders stay X, the first-top-up bonus is computed on X.
  The order's source_payload.ownlineRecharge.cardFee = {creditMinor, feeMinor, chargedMinor, percentBps, fixedMinor} (no migration).
- Checkout shows two line items: "OwnLine balance top-up" X and "银行卡通道费 / Card processing fee" (disclosed before paying);
  session metadata also carries ownline_credit_minor / ownline_fee_minor.
- Crediting requires Stripe's amount_total == stored chargedMinor (webhook, refresh and cancel paths); otherwise no credit and a
  PAYMENT_EVIDENCE_MISMATCH exception (details carry amountMinor and expectedAmountMinor) for admin review.
- $0.50 Stripe minimum applies to the charged total; the credit minimum stays OWNLINE_RECHARGE_MIN (whole dollars).
- Recharge page (card selected): live breakdown 到账 $X · 通道费 $Y · 实付 $Z (+ balance after), from overview.stripeFee; USDT unchanged, no fee.
- Admin 充值记录: card rows show 到账 / 通道费 / 实付 under the amount. Order API: cardFee on the order view and admin records.
- Card surcharging rules vary (some US states, EU/UK ban or cap surcharges on consumer cards; Visa/Mastercard require disclosure
  and caps). Not legal advice; check before enabling for those buyers. USDT top-ups carry no fee.
- Refund/dispute: order stays SUCCEEDED, no wallet debit, providerState refunded/chargeback + open exception PAYMENT_STATE_AFTER_SUCCESS (admin 充值记录 shows it under 异常).
- Buyer cancel expires the Checkout Session first.
- The Stripe account also has an unrelated subscription Checkout; its events are ignored (200).

## One-time OTP card orders (2026-12-04, not deployed)
- `/otp` can pay the exact platform price by card; the Stripe Session is still `mode=payment` with one line for that order.
  The API allows Stripe on `exactAmount` and marks the recharge order `purpose=OTP`; no DB migration.
- Customer-facing line is the placeholder constant `OWNLINE_STRIPE_SERVICE_NAME` in
  `services/core/src/ownline/recharge.ts` (`购买服务`). Replace that value when the final wording is decided.
  The PaymentIntent description is `OwnLine order OLR...`; the return URL is `/otp?recharge=<order id>#recharge`.
- Card charge = platform price + surcharge (same gross-up as top-ups). Because Stripe rejects charges below $0.50, the
  UI disables card when the charged total would be below $0.50 and the API returns `RECHARGE_AMOUNT_INVALID`.
  This is Stripe's floor, not an OwnLine business rule; adjust platform prices if a card test is needed.
- One-time card orders do not receive the first-top-up bonus. The wallet is still the internal settlement:
  the card payment credits the exact price, the OTP order reserves it, and a placed order leaves no new balance.
- Refunds are NOT implemented in this step. If the platform sells out, the price changes, or no code arrives, the paid
  amount stays in the wallet and the buyer is told to contact support. The hook is marked in
  `OwnlineOtpIntents.fulfil`; complete the Stripe refund path before enabling this channel for customers.
- Verification for this step: contracts build, API typecheck/build, web `tsc --noEmit`/`vite build`, and a fake-fetch
  Stripe form check (line name, split amount, `/otp` success URL, PaymentIntent description).

## Card minimum + anti-fraud hardening + SES/OTP merge (2026-12-04, deployed as `20261204-stripe-hardened`)
- Cheap items are never card-charged one by one. Card payments need at least `OWNLINE_STRIPE_MIN_CREDIT_USD` of credit
  (default 10, before the surcharge); below that the API returns 400 `CARD_MINIMUM`. Overview exposes `stripeMinMinor`.
- /otp: a platform under the minimum shows "先用银行卡充值 $10 起，再回来用余额购买" with a 去充值 button to /app/points#recharge.
  Today every OTP platform is $0.10-$0.80, so in practice OTP card buyers top up first and pay from balance. `/otp` also resumes from `?recharge=<uuid>` if a direct card order is ever used.
- Recharge page (`/app/points`) & long-term checkout modal (`QuickTopUp.tsx` on `/buy/checkout`): both offer `USDT` / `银行卡 (Stripe)` switching, surcharge disclosure, `$10` minimum guard, and cancelling open orders (which expires the Stripe Checkout Session).
- Every Stripe Checkout (top-ups included) shows the line `OwnLine one-time service order` (constant
  `OWNLINE_STRIPE_SERVICE_NAME`) and PaymentIntent description `OwnLine order <order number>`.
- Anti-fraud & edge guards: `POST /api/ownline/recharge/orders` throttled to 12/min + max 3 open (`PENDING`/`CHECKING`) Stripe orders per user in 35 min (`429 RECHARGE_PENDING_LIMIT`); `StripeProvider` enforces `livemode === this.livemode`; webhook controller has `@SkipThrottle()`; `charge.dispute.created` automatically disables the buyer (`users.account_status='DISABLED'`) and clears active sessions.
- Merged `tencent-ses.ts`, `registration-email.ts`, `password-recovery.ts`, `ownline/forward-senders.ts`, `environment.ts` (`TENCENT_SES_*`) and `20261204-otp-admin` (`GET /api/ownline/admin/otp/messages`) into `D:\ownline-stripe` so full builds keep Tencent SES and admin SMS list intact.
