# Stripe card recharge — deploy plan (NOT deployed)

Branch `feat/stripe-recharge`, worktree `D:\ownline-stripe` (from D:\ownline-home HEAD f6f26d5 + its uncommitted tree):
- cda8c35 snapshot of D:\ownline-home uncommitted working tree (trial-guard/turnstile)
- 3816720 port of D:\ownline-patches\20261204-otp-admin\frontend.diff (so web builds match live)
- 2f2f74a feat(recharge): Stripe card top-ups beside USDT

Prebuilt overlay (built in Hark sandbox from that tree): /workspace/work/stripe/bundle/ownline-stripe-20261204.tgz
(paths relative to the release root).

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
Return URL uses OWNLINE_PUBLIC_BASE_URL (https://getownline.com) + /app/points?recharge=<id>#recharge.

## Steps
1. cp -a /srv/ownline/releases/20261204-tencent-ses-only /srv/ownline/releases/20261204-stripe
2. tar -xzf ownline-stripe-20261204.tgz -C /srv/ownline/releases/20261204-stripe (chown admin like the others)
3. add the 3 env lines (flag false), ln -sfn the release to /srv/ownline/current, restart ownline-api + ownline-worker
4. check: POST /api/ownline/recharge/stripe/webhook with junk -> 400 PAYMENT_SIGNATURE_INVALID (not 404);
   Stripe dashboard "Send test event" -> 200 {handled:false}
5. flip OWNLINE_STRIPE_ENABLED=true, restart api, do one small live card payment ($0.50-$1), verify credit + webhook 200, then refund it in Stripe and see the admin row flagged.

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
- Credit 1:1 like USDT: Stripe fees (~2.9% + 30c) are absorbed. First-top-up bonus applies to card top-ups too.
- Refund/dispute: order stays SUCCEEDED, no wallet debit, providerState refunded/chargeback + open exception PAYMENT_STATE_AFTER_SUCCESS (admin 充值记录 shows it under 异常).
- Buyer cancel expires the Checkout Session first.
- The Stripe account also has an unrelated subscription Checkout; its events are ignored (200).
