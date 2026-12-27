import * as Joi from 'joi';

const inProduction = (schema: Joi.Schema) =>
  Joi.when('NODE_ENV', { is: 'production', then: schema.required(), otherwise: schema.optional() });

/**
 * Environment checked at boot: a missing or malformed value stops the
 * app with a list of every problem, instead of failing on first use.
 * Unknown variables are allowed.
 */
export const envSchema = Joi.object({
  // No default: error responses include internals only when this is
  // explicitly 'development'.
  NODE_ENV: Joi.string().valid('development', 'test', 'staging', 'production'),
  PORT: Joi.number().port().default(3000),

  // Database (DATABASE_URL is not used).
  DB_HOST: inProduction(Joi.string()).default('localhost'),
  DB_PORT: Joi.number().port().default(5432),
  DB_USER: Joi.string().required(),
  DB_PASSWORD: Joi.string().allow('').required(),
  DB_NAME: Joi.string().required(),
  DB_SSL: Joi.boolean().default(false),
  DB_POOL_MAX: Joi.number().integer().min(1).default(10),
  DB_LOG_SQL: Joi.boolean().default(false),

  LOG_LEVEL: Joi.string().valid('error', 'warn', 'info', 'http', 'verbose', 'debug', 'silly'),
  LOG_FORMAT: Joi.string().valid('json', 'pretty'),

  // Public URLs and browser access.
  APP_URL: inProduction(Joi.string().uri()),
  // Production: the storefront and Shop Admin origins (comma-separated).
  CORS_ORIGINS: Joi.when('NODE_ENV', { is: 'production', then: Joi.string().required(), otherwise: Joi.string().allow('') }),
  // Rate limits (per minute) and proxy trust for client IPs.
  RATE_LIMIT_PER_MINUTE: Joi.number().integer().min(1),
  API_CLIENT_RATE_LIMIT_PER_MINUTE: Joi.number().integer().min(1),
  SENSITIVE_RATE_LIMIT_PER_MINUTE: Joi.number().integer().min(1),
  // Production runs behind the host's proxy: without this every user shares
  // one IP and one rate-limit bucket (e.g. 1 on Render).
  TRUST_PROXY: inProduction(Joi.string()),

  // Headless API clients: when true, every request needs X-Client-Key.
  REQUIRE_CLIENT_KEY: Joi.boolean().default(false),
  PLATFORM_ADMIN_USER_IDS: Joi.string().allow('').pattern(/^\s*\d+(\s*,\s*\d+)*\s*$/),

  // Top Rated: products need this many published reviews to rank above ones with fewer.
  REVIEWS_TOP_RATED_MIN_REVIEWS: Joi.number().integer().min(1).max(1000),

  // Payments.
  FLUTTERWAVE_SECRET_KEY: inProduction(Joi.string()),
  FLUTTERWAVE_SECRET_HASH: inProduction(Joi.string()),
  PLATFORM_COMMISSION_RATE: Joi.number().min(0).max(1),
  PAYOUT_HOLD_DAYS: Joi.number().integer().min(0).max(90),
  NEW_PRODUCT_DAYS: Joi.number().integer().min(0).max(365),
  PAYOUT_ACCOUNT_COOLDOWN_HOURS: Joi.number().min(0).max(720),
  PAYOUT_MINIMUM: Joi.number().min(0),

  // Email (any SMTP server). Without SMTP_HOST, emails are only logged.
  // Production must send email (password reset, orders, booking codes).
  SMTP_HOST: inProduction(Joi.string().hostname()),
  SMTP_PORT: Joi.number().port(),
  SMTP_SECURE: Joi.boolean(),
  SMTP_USER: Joi.string(),
  SMTP_PASSWORD: Joi.string(),
  MAIL_FROM: Joi.string().when('SMTP_HOST', { is: Joi.exist(), then: Joi.required() }),
  MAIL_BRAND_NAME: Joi.string().max(60),
  VENDOR_APP_URL: Joi.string().uri(),
  NOTIFICATION_SWEEP_INTERVAL_MS: Joi.number().integer().min(0),
  PASSWORD_RESET_URL: Joi.string().uri(),
  PASSWORD_RESET_TTL_MINUTES: Joi.number().integer().min(5).max(1440),
  DELIVERY_AUTO_CONFIRM_DAYS: Joi.number().integer().min(0).max(60),
  BOOKING_HOLD_MINUTES: Joi.number().integer().min(1).max(120),
  BOOKING_MIN_NOTICE_MINUTES: Joi.number().integer().min(0),
  BOOKING_MAX_DAYS_AHEAD: Joi.number().integer().min(1).max(365),
  BOOKING_REMINDER_HOURS: Joi.number().integer().min(0).max(168),
  SHIPPING_BASE_FEE: Joi.number().min(0),
  SHIPPING_FEE_PER_5KG: Joi.number().min(0),
  CHECKOUT_SWEEP_INTERVAL_MS: Joi.number().integer().min(0),

  // Custom shop domains (src/modules/vendor/domains).
  DOMAIN_PROVIDER: Joi.string().valid('manual', 'vercel').default('manual'),
  VERCEL_TOKEN: Joi.when('DOMAIN_PROVIDER', { is: 'vercel', then: Joi.string().required(), otherwise: Joi.string() }),
  VERCEL_PROJECT_ID: Joi.when('DOMAIN_PROVIDER', { is: 'vercel', then: Joi.string().required(), otherwise: Joi.string() }),
  VERCEL_TEAM_ID: Joi.string(),
  DOMAIN_CNAME_TARGET: Joi.string().hostname(),
  DOMAIN_A_TARGET: Joi.string(),
  DOMAIN_DNS_SERVERS: Joi.string(),
  DOMAIN_CHECK_INTERVAL_MS: Joi.number().integer().min(0),
  PLATFORM_HOSTS: Joi.string(),

  // Sessions.
  ACCESS_TOKEN_TTL_MINUTES: Joi.number().integer().min(1),
  REFRESH_TOKEN_TTL_DAYS: Joi.number().integer().min(1),

  // Uploads.
  IMAGE_MAX_BYTES: Joi.number().integer().min(1),
  // Production disks are temporary (Render): uploads must go to a bucket.
  MEDIA_STORAGE: Joi.when('NODE_ENV', {
    is: 'production',
    then: Joi.string().valid('s3').required().messages({ 'any.only': 'MEDIA_STORAGE must be s3 in production (the disk is not persistent)' }),
    otherwise: Joi.string().valid('local', 's3').default('local'),
  }),
  MEDIA_LOCAL_DIR: Joi.string(),
  S3_BUCKET: Joi.string().when('MEDIA_STORAGE', { is: 's3', then: Joi.required() }),
  S3_REGION: Joi.string().when('MEDIA_STORAGE', { is: 's3', then: Joi.required() }),
  S3_ENDPOINT: Joi.string().uri(),
  S3_PUBLIC_BASE_URL: Joi.string().uri(),
  S3_ACCESS_KEY_ID: Joi.string().when('MEDIA_STORAGE', { is: 's3', then: inProduction(Joi.string()) }),
  S3_SECRET_ACCESS_KEY: Joi.string().when('MEDIA_STORAGE', { is: 's3', then: inProduction(Joi.string()) }),
  // Private files (vendor documents): a folder the API never serves, or a
  // bucket without public reads. Never the public media folder or bucket.
  PRIVATE_FILES_DIR: Joi.string(),
  // Production: required, and never the public media bucket. KYC documents
  // and digital products live here and are only streamed by the API.
  S3_PRIVATE_BUCKET: Joi.string()
    .invalid(Joi.ref('S3_BUCKET'))
    .messages({ 'any.invalid': 'S3_PRIVATE_BUCKET must not be the public S3_BUCKET' })
    .when('NODE_ENV', { is: 'production', then: Joi.required() }),
  DOCUMENT_MAX_BYTES: Joi.number().integer().min(1),
});

export const envValidationOptions = { allowUnknown: true, abortEarly: false };
