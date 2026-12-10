const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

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
  if (!['mongodb:', 'mongodb+srv:'].includes(mongoUrl.protocol)
    || !isStagingHostname(mongoUrl.hostname)
    || !/_staging$/i.test(databaseName)
    || /prod/i.test(databaseName)) {
    throw new Error('Staging MongoDB must use a staging host and a database name ending in _staging.');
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
  validateStagingEnvironment,
};
