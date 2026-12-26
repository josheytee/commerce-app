# Deploying the Ojalanta API

The API runs as one always-on Render web service (`render.yaml`). It uses
Postgres (Supabase) and S3-compatible object storage, and sends email over
SMTP.

## Before the first production deploy

1. **Use freshly issued credentials.** Rotate the Flutterwave keys and the
   database password before going live, and keep them only in the host's
   secret settings.
2. **Identify the production database.** Confirm the host and database name
   with the owner. Never point `DB_*` at a database you can't name.
3. **Check its roles:**

   ```sql
   SELECT id, name FROM roles WHERE id = 10 OR name = 'vendor_owner';
   ```

   Role 10 must be `vendor_owner`, or absent. If role 10 has any other
   name, migration `20261229000002-system-roles` stops the deploy on purpose.
   Fix that role first.
4. **Check stores that point at addresses they don't own.** Keep the result
   for the incident record; migration `20261229000001` unlinks them.

   ```sql
   SELECT s.id, s.vendor_id FROM stores s
   WHERE s.address_id IS NOT NULL AND NOT EXISTS (
     SELECT 1 FROM addresses a WHERE a.id = s.address_id
       AND a.addressable_type = 'store' AND a.addressable_id = s.id);
   ```

5. **Create the two buckets** (see Storage below).
6. **Fill in every `sync: false` value** in the Render dashboard. The app
   lists anything missing at boot and refuses to start.

## Build, migrate, start

| Step | Command | Notes |
|---|---|---|
| Build | `npm ci --include=dev && npm run build` | Dev dependencies are needed for the Nest CLI, `sequelize-cli` and `ts-node` |
| Pre-deploy | `npm run db:migrate:deploy` | Runs before the new version goes live. A failure stops the deploy, and the old version keeps serving |
| Start | `node dist/main.js` | |
| Health | `GET /api/health` | Returns 503 if the database is unreachable; `status: degraded` if a background job has gone stale |

- Migrations are idempotent, and CI proves they build an empty database (see
  `.github/workflows/ci.yml`).
- `sequelize-cli` prints the target as `host/db` before it runs, and refuses
  to run without `DB_HOST`, `DB_NAME` and `DB_USER`.
- Never run demo seeders in production. They skip themselves there, and
  anywhere `ALLOW_DEMO_SEED` isn't `true`.
- These seeders are safe in production if you need them:
  - `20260302000000-location-data` (countries, states, cities)
  - `20260302000001-categories-data`
  - the attribute seeders

## Environment

`src/config/env.validation.ts` is the source of truth. With
`NODE_ENV=production`, the app refuses to boot unless all of these are set:

| Variable | Why |
|---|---|
| `DB_HOST`, `DB_NAME`, `DB_USER`, `DB_PASSWORD` (+ `DB_SSL=true`) | Database |
| `APP_URL` | Storefront URL: payment return pages, email links |
| `CORS_ORIGINS` | Storefront and Shop Admin origins, comma-separated |
| `TRUST_PROXY` (`1` on Render) | Without it, every user shares one IP for rate limits, so sign-in is limited platform-wide |
| `FLUTTERWAVE_SECRET_KEY`, `FLUTTERWAVE_SECRET_HASH` | Payments and webhook verification |
| `MEDIA_STORAGE=s3`, `S3_BUCKET`, `S3_REGION`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | Uploads (the disk isn't persistent) |
| `S3_PRIVATE_BUCKET` (≠ `S3_BUCKET`) | KYC documents and digital products |
| `SMTP_HOST`, `MAIL_FROM` (+ `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_PORT`) | Password reset, order and booking emails |

Recommended:
- `VENDOR_APP_URL` (Shop Admin links in emails)
- `PLATFORM_ADMIN_USER_IDS` (platform staff)
- `S3_ENDPOINT` and `S3_PUBLIC_BASE_URL` for non-AWS storage (Supabase
  Storage, Cloudflare R2)

### Rate limits

Optional, per minute, read on each request (`src/shared/rate-limit/rate-limit.ts`).
A change needs only a restart, not a code deploy. Each must be a whole
number of at least 1, or the app refuses to boot.

| Variable | Default | Counted per | Applies to |
|---|---|---|---|
| `SENSITIVE_RATE_LIMIT_PER_MINUTE` | 10 | visitor IP | sign-in, sign-up, token refresh, forgot and reset password, payment verify (`POST /payments/verify`), "check payment" on an order, product reports |
| `API_CLIENT_RATE_LIMIT_PER_MINUTE` | 600 | secret key; publishable key + IP | requests with `X-Client-Key`, unless staff set that client's own `rate_limit_per_minute` |
| `RATE_LIMIT_PER_MINUTE` | 300 | IP | requests without a key |

- The IP is the client's only with `TRUST_PROXY` set; otherwise everyone
  shares Render's proxy IP and one bucket.
- **Storefront server-side rendering** calls the API from the Vercel
  server, so all of its requests with the publishable key count against one
  key + server-IP bucket. Watch for 429s in the API logs after launch. If
  you see them, raise that client's `rate_limit_per_minute`
  (`PATCH /api/v1/admin/api-clients/:id`, platform staff; no Shop Admin
  screen yet) or raise `API_CLIENT_RATE_LIMIT_PER_MINUTE`.
- Counters live in memory per instance, which is enough with one instance.

## Storage

- **Media bucket (`S3_BUCKET`):** product images, logos and covers. Public
  reads are allowed; files are served from `S3_PUBLIC_BASE_URL`.
- **Private bucket (`S3_PRIVATE_BUCKET`):** vendor KYC documents and digital
  product files.
  - Block all public access, with no bucket policy that grants reads.
  - The API is the only reader. It checks who is asking, then streams the
    file (documents only to the vendor's owner and platform staff; digital
    files through short-lived download links).
  - Boot refuses the media bucket as the private bucket.
- **Credentials:** one access key, limited to these two buckets.

Local disk (`MEDIA_STORAGE=local`, `PRIVATE_FILES_DIR`) is for development
only. Render's disk is wiped on every deploy and restart.

## Background jobs

These run inside the API process, on timers:

| Job | Every | Does |
|---|---|---|
| `email-outbox` | 15 s | Sends queued emails; retries with backoff up to 6 attempts |
| `checkout-expiry` | 60 s | Expires unpaid checkouts, releases stock, recovers late payments |
| `booking-reminders` | 10 min | Day-ahead appointment reminders, once each |
| `delivery-auto-confirm` | 1 h | Confirms deliveries the customer never confirmed |
| `settlement` | 1 h | The scheduled payout run (once per Lagos business day, when on) and a re-check of payouts processing for over 30 min |

- A failed run is logged (`Jobs` logger) and retried on the next tick; it no
  longer crashes the API.
- `/api/health` shows each job's last success. A job is marked `stale` after
  three intervals without one.
- The instance must stay on (`plan: starter`): a free instance sleeps, and
  the jobs stop.
- **Keep `numInstances: 1`.** The email outbox is safe on several instances,
  but the other sweeps haven't been checked for that yet. To scale the web
  tier, first move the jobs to a separate Render worker.

## Fees, settlement and payouts

Staff set these in Shop Admin (Platform → Fees & settlement); they are
stored in `platform_settings` and every change is audited. Until staff save
anything, the defaults match how things worked before:

| Setting | Default | Notes |
|---|---|---|
| Platform fee | `PLATFORM_COMMISSION_RATE`, the business pays | Businesses may choose only if staff allow it |
| VAT | 7.5% on everything | Exemptions by product kind or business category |
| Service charge | Off | |
| Hold after delivery | `PAYOUT_HOLD_DAYS` calendar days (7) | T+1 = 1 business day (Lagos; weekends and the holiday list skipped) |
| Scheduled payouts | Off | Requests only: staff approve each payout |
| Account-change hold | `PAYOUT_ACCOUNT_COOLDOWN_HOURS` (24) | |
| Minimum payout | `PAYOUT_MINIMUM` (₦1,000) | |
| Instant payouts | Off, and off for every business | Fee 1%, min ₦100, max ₦2,000; staff approve each |

The env variables only give the starting values; once staff save settings,
the saved values win. Orders keep the charges they were placed with, and
ledger entries keep their release date, whatever changes later.

Payouts go through the Flutterwave transfers API. The `transfer.completed`
webhook must be configured (it uses `FLUTTERWAVE_SECRET_HASH`), and the
Flutterwave balance must cover approved payouts. An instant payout sends the
amount less its fee. Check `admin/settlement/reconciliation` (Shop Admin:
Settlement → Check payouts) for payouts whose ledger entries or provider
report don't add up.

## Refunds and payment problems

Refunds (`admin/refunds`) always go back against the checkout's own
payment (`payment_reference`); a second charge or the excess of an
overpayment (payment problems `duplicate_payment` and `overpaid` in
`admin/payments/problems`) must be refunded in the Flutterwave dashboard,
then the problem closed with a note.

## Product reviews and ratings

Customers review an item once its order is delivered or completed: one
review per order item, published straight away. Service bookings can't be
reviewed yet. Staff hide, restore or remove reviews in Shop Admin
(Platform → Reviews); vendors read theirs (Sell → Reviews) and can't change
them.

Migration `20261231000008-product-reviews` adds the review columns and the
star counts, then **recounts every product and vendor rating from published
order-item reviews**. Ratings that no review backs (such as the random ones
the old vendor seeder wrote) go to zero. Its `down` refuses once order-item
reviews exist.

| Env | Default | Notes |
|---|---|---|
| `REVIEWS_TOP_RATED_MIN_REVIEWS` | 3 | Products with fewer reviews rank after those with enough under Top Rated |

Ratings are kept up to date on every review, edit and moderation. If they
ever look wrong, `POST admin/reviews/recalculate` (staff only, audited)
recounts them all from the reviews.

## Logs

- Logs are JSON on stdout, one line per request, with `X-Request-Id`.
- Query strings and download tokens are never logged (`loggablePath`).
- 5xx errors are logged with their stack trace.
- SQL isn't logged unless `DB_LOG_SQL=true`.

## Not covered here

- Hosting for the storefront (Next.js) and Shop Admin (Nuxt). They need the
  API URL, `NEXT_PUBLIC_CLIENT_KEY` / `NUXT_PUBLIC_CLIENT_KEY` (publishable
  `pk_` keys only), and their own `.env.example` values.
- Error tracking (for example Sentry) and uptime alerts on `/api/health`.
