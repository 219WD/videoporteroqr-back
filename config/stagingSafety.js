const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PRODUCTION_MONGODB_HOST = 'albieroseguridadportero.hloyyqq.mongodb.net';
const PRODUCTION_DATABASE_NAME = 'albiero';
const STAGING_MONGODB_HOST = 'porteroqr-staging.0dfomoj.mongodb.net';
const STAGING_DATABASE_NAME = 'porteroqr_staging';

function parseCsv(value) {
  return String(value || '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

function isStagingHostname(hostname) {
  return String(hostname || '').toLowerCase().split('.').some((label) => label.includes('staging'));
}

function requireStagingHttpsUrl(value, name) {
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error(`Staging requires a valid ${name} URL.`);
  }
  if (parsed.protocol !== 'https:' || !isStagingHostname(parsed.hostname)) {
    throw new Error(`Staging requires ${name} to use HTTPS and a staging hostname.`);
  }
  return parsed;
}

function requireProductionHttpsUrl(value, name) {
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error(`Production requires a valid ${name} URL.`);
  }
  const hostname = parsed.hostname.toLowerCase();
  const unsafeHost = hostname === 'localhost'
    || hostname.endsWith('.localhost')
    || hostname.endsWith('.local')
    || hostname.endsWith('.test')
    || isStagingHostname(hostname)
    || /^127\./.test(hostname)
    || hostname === '::1';
  if (parsed.protocol !== 'https:' || unsafeHost || parsed.username || parsed.password) {
    throw new Error(`Production requires ${name} to use an authorized public HTTPS origin.`);
  }
  return parsed;
}

function validateProductionEnvironment(env, config) {
  if (env.NODE_ENV !== 'production' || env.PORTEROQR_ENVIRONMENT !== 'production') {
    throw new Error('Production requires NODE_ENV=production and PORTEROQR_ENVIRONMENT=production.');
  }
  if (env.LEGACY_SOCKET_PROTOCOL_ENABLED !== 'false') {
    throw new Error('Production must explicitly disable the legacy Socket.IO protocol.');
  }
  if (config.nodeMailerBypassEnabled) {
    throw new Error('Email OTP bypass is forbidden in production.');
  }
  if (!config.nodeMailerUser || !config.nodeMailerPassword) {
    throw new Error('Production requires SMTP credentials when email OTP bypass is disabled.');
  }
  if (String(config.jwtSecret || '').length < 32
    || String(config.otpSecret || '').length < 32
    || config.jwtSecret === config.otpSecret) {
    throw new Error('Production requires independent JWT_SECRET and OTP_SECRET values of at least 32 characters.');
  }

  let mongoUrl;
  try {
    mongoUrl = new URL(config.mongoUri);
  } catch {
    throw new Error('Production requires a valid MongoDB URI.');
  }
  const databaseName = decodeURIComponent(mongoUrl.pathname.replace(/^\//, '').split('/')[0] || '');
  if (mongoUrl.protocol !== 'mongodb+srv:'
    || mongoUrl.hostname.toLowerCase() !== PRODUCTION_MONGODB_HOST
    || databaseName !== PRODUCTION_DATABASE_NAME) {
    throw new Error('Production MongoDB must use the authorized production Atlas host and database.');
  }

  const appUrl = requireProductionHttpsUrl(config.appPublicUrl, 'APP_PUBLIC_URL');
  const visitorUrl = requireProductionHttpsUrl(config.anonWebAppUrl, 'ANON_WEB_APP_URL');
  const origins = config.allowedOrigins || [];
  if (origins.length === 0) throw new Error('Production requires explicit ALLOWED_ORIGINS.');
  const normalizedOrigins = origins.map((origin) => requireProductionHttpsUrl(origin, 'ALLOWED_ORIGINS').origin);
  if (!normalizedOrigins.includes(appUrl.origin) || !normalizedOrigins.includes(visitorUrl.origin)) {
    throw new Error('Production ALLOWED_ORIGINS must include APP_PUBLIC_URL and ANON_WEB_APP_URL.');
  }

  if (String(env.STAGING_PUSH_ENABLED || 'false').toLowerCase() === 'true') {
    throw new Error('Staging push delivery must remain disabled in production.');
  }
  if (String(env.ADMIN_BOOTSTRAP_ENABLED || '').toLowerCase() === 'true') {
    if (!String(env.ADMIN_NAME || '').trim()
      || String(env.ADMIN_NAME).trim().length > 120
      || !emailPattern.test(String(env.ADMIN_EMAIL || '').trim())
      || String(env.ADMIN_PASSWORD || '').length < 8
      || String(env.ADMIN_PASSWORD || '').length > 128) {
      throw new Error('Explicit admin bootstrap requires ADMIN_NAME, ADMIN_EMAIL and ADMIN_PASSWORD.');
    }
  }
}

function validateRuntimeEnvironment(env, config) {
  const environment = env.PORTEROQR_ENVIRONMENT || '';
  if (env.NODE_ENV === 'production' && !['production', 'staging'].includes(environment)) {
    throw new Error('Production runtime must explicitly identify its environment.');
  }
  if (environment === 'production') {
    validateProductionEnvironment(env, config);
    return;
  }
  if (environment === 'staging') {
    validateStagingEnvironment(env, config);
    return;
  }
  if (env.NODE_ENV === 'production' && config.nodeMailerBypassEnabled) {
    throw new Error('Email OTP bypass is forbidden in production.');
  }
}

function validateStagingEnvironment(env, config) {
  if (env.PORTEROQR_ENVIRONMENT !== 'staging') return;

  if (env.NODE_ENV !== 'production') throw new Error('Staging must run with NODE_ENV=production.');
  if (env.LEGACY_SOCKET_PROTOCOL_ENABLED !== 'false') throw new Error('Staging must explicitly disable the legacy Socket.IO protocol.');
  if (config.nodeMailerBypassEnabled) throw new Error('Email OTP bypass is forbidden in staging.');
  if (!config.nodeMailerUser || !config.nodeMailerPassword) throw new Error('Staging requires dedicated SMTP credentials.');

  let mongoUrl;
  try {
    mongoUrl = new URL(config.mongoUri);
  } catch {
    throw new Error('Staging requires a valid MongoDB URI.');
  }
  const databaseName = decodeURIComponent(mongoUrl.pathname.replace(/^\//, '').split('/')[0] || '');
  if (mongoUrl.protocol !== 'mongodb+srv:'
    || mongoUrl.hostname.toLowerCase() !== STAGING_MONGODB_HOST
    || databaseName !== STAGING_DATABASE_NAME) {
    throw new Error('Staging MongoDB must use the authorized staging Atlas host and database.');
  }

  if (String(config.jwtSecret || '').length < 32
    || String(config.otpSecret || '').length < 32
    || config.jwtSecret === config.otpSecret) {
    throw new Error('Staging requires independent JWT_SECRET and OTP_SECRET values of at least 32 characters.');
  }

  requireStagingHttpsUrl(config.appPublicUrl, 'APP_PUBLIC_URL');
  const visitorUrl = requireStagingHttpsUrl(config.anonWebAppUrl, 'ANON_WEB_APP_URL');
  const origins = config.allowedOrigins || [];
  if (origins.length === 0) throw new Error('Staging requires explicit ALLOWED_ORIGINS.');
  for (const origin of origins) requireStagingHttpsUrl(origin, 'ALLOWED_ORIGINS');
  if (!origins.some((origin) => {
    try { return new URL(origin).origin === visitorUrl.origin; } catch { return false; }
  })) {
    throw new Error('Staging ALLOWED_ORIGINS must include ANON_WEB_APP_URL.');
  }

  const emailAllowlist = parseCsv(env.STAGING_EMAIL_ALLOWLIST).map((email) => email.toLowerCase());
  if (emailAllowlist.length === 0 || emailAllowlist.some((email) => !emailPattern.test(email))) {
    throw new Error('Staging requires a comma-separated STAGING_EMAIL_ALLOWLIST of test inboxes.');
  }

  const pushEnabled = String(env.STAGING_PUSH_ENABLED || 'false').toLowerCase();
  if (!['true', 'false'].includes(pushEnabled)) throw new Error('STAGING_PUSH_ENABLED must be true or false.');
  if (pushEnabled === 'true' && parseCsv(env.STAGING_PUSH_TOKEN_ALLOWLIST).length === 0) {
    throw new Error('Staging push requires an explicit STAGING_PUSH_TOKEN_ALLOWLIST.');
  }
}

function assertStagingEmailAllowed(to, env = process.env) {
  if (env.PORTEROQR_ENVIRONMENT !== 'staging') return;
  const allowed = new Set(parseCsv(env.STAGING_EMAIL_ALLOWLIST).map((email) => email.toLowerCase()));
  const recipients = String(Array.isArray(to) ? to.map((item) => typeof item === 'string' ? item : item?.address || '').join(',') : to || '')
    .match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi)
    ?.map((email) => email.toLowerCase()) || [];
  if (recipients.length === 0 || recipients.some((email) => !allowed.has(email))) {
    throw new Error('Staging email recipient is not on the approved test allowlist.');
  }
}

function filterStagingPushMessages(messages, env = process.env) {
  if (env.PORTEROQR_ENVIRONMENT !== 'staging') return messages;
  if (String(env.STAGING_PUSH_ENABLED || 'false').toLowerCase() !== 'true') return [];
  const allowed = new Set(parseCsv(env.STAGING_PUSH_TOKEN_ALLOWLIST));
  return messages.filter((message) => allowed.has(message?.to));
}

module.exports = {
  assertStagingEmailAllowed,
  filterStagingPushMessages,
  isStagingHostname,
  parseCsv,
  requireProductionHttpsUrl,
  STAGING_DATABASE_NAME,
  STAGING_MONGODB_HOST,
  validateProductionEnvironment,
  validateRuntimeEnvironment,
  validateStagingEnvironment,
};
