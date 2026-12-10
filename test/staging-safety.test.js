const test = require('node:test');
const assert = require('node:assert/strict');
const {
  assertStagingEmailAllowed,
  filterStagingPushMessages,
  validateStagingEnvironment,
} = require('../config/stagingSafety');
const { assertStagingSeedTarget } = require('../scripts/seedStaging');

function stagingEnvironment(overrides = {}) {
  return {
    PORTEROQR_ENVIRONMENT: 'staging',
    NODE_ENV: 'production',
    LEGACY_SOCKET_PROTOCOL_ENABLED: 'false',
    NODEMAILER_BYPASS_ENABLED: 'false',
    NODEMAILER_USER: 'smtp-staging@example.test',
    NODEMAILER_PASSWORD: 'x'.repeat(40),
    STAGING_EMAIL_ALLOWLIST: 'qa-one@example.test,qa-two@example.test',
    STAGING_PUSH_ENABLED: 'false',
    MONGO_URI: ['mongodb+srv:', '', 'staging.example.test', 'porteroqr_staging'].join('/'),
    JWT_SECRET: 'j'.repeat(40),
    OTP_SECRET: 'o'.repeat(40),
    APP_PUBLIC_URL: 'https://videoporteroqr-back-staging.onrender.com',
    ANON_WEB_APP_URL: 'https://videoporteroqr-web-staging.onrender.com',
    ALLOWED_ORIGINS: 'https://videoporteroqr-web-staging.onrender.com',
    ...overrides,
  };
}

function stagingConfig(env) {
  return {
    mongoUri: env.MONGO_URI,
    jwtSecret: env.JWT_SECRET,
    otpSecret: env.OTP_SECRET,
    appPublicUrl: env.APP_PUBLIC_URL,
    anonWebAppUrl: env.ANON_WEB_APP_URL,
    allowedOrigins: env.ALLOWED_ORIGINS.split(','),
    nodeMailerUser: env.NODEMAILER_USER,
    nodeMailerPassword: env.NODEMAILER_PASSWORD,
    nodeMailerBypassEnabled: env.NODEMAILER_BYPASS_ENABLED === 'true',
  };
}

test('staging configuration accepts independent staging hosts, secrets and HTTPS origins', () => {
  const env = stagingEnvironment();
  assert.doesNotThrow(() => validateStagingEnvironment(env, stagingConfig(env)));
});

test('staging configuration rejects a production MongoDB target', () => {
  const env = stagingEnvironment({
    MONGO_URI: ['mongodb+srv:', '', 'production.example.test', 'porteroqr_prod'].join('/'),
  });
  assert.throws(() => validateStagingEnvironment(env, stagingConfig(env)), /staging host/);
});

test('staging configuration requires V1 disabled and independent JWT/OTP secrets', () => {
  const env = stagingEnvironment({ LEGACY_SOCKET_PROTOCOL_ENABLED: 'true' });
  assert.throws(() => validateStagingEnvironment(env, stagingConfig(env)), /legacy Socket.IO protocol/);
  const sameSecret = stagingEnvironment();
  sameSecret.OTP_SECRET = sameSecret.JWT_SECRET;
  assert.throws(() => validateStagingEnvironment(sameSecret, stagingConfig(sameSecret)), /independent JWT_SECRET/);
});

test('staging mail sends only to explicitly approved test inboxes', () => {
  const env = stagingEnvironment();
  assert.doesNotThrow(() => assertStagingEmailAllowed('QA One <qa-one@example.test>', env));
  assert.throws(() => assertStagingEmailAllowed('resident@example.com', env), /not on the approved test allowlist/);
});

test('staging push stays disabled by default and filters tokens when explicitly enabled', () => {
  const messages = [{ to: 'test-token-one' }, { to: 'test-token-other' }];
  const disabled = stagingEnvironment();
  assert.deepEqual(filterStagingPushMessages(messages, disabled), []);
  const enabled = stagingEnvironment({
    STAGING_PUSH_ENABLED: 'true',
    STAGING_PUSH_TOKEN_ALLOWLIST: 'test-token-one',
  });
  assert.deepEqual(filterStagingPushMessages(messages, enabled), [messages[0]]);
});

test('seed refuses production hosts and only accepts a staging database/password', () => {
  const valid = stagingEnvironment({ STAGING_SEED_PASSWORD: 's'.repeat(24) });
  assert.deepEqual(assertStagingSeedTarget(valid), { databaseName: 'porteroqr_staging' });
  assert.throws(() => assertStagingSeedTarget({ ...valid, PORTEROQR_ENVIRONMENT: 'production' }), /must be staging/);
  assert.throws(() => assertStagingSeedTarget({
    ...valid,
    MONGO_URI: ['mongodb+srv:', '', 'production.example.test', 'porteroqr_prod'].join('/'),
  }), /staging MongoDB host/);
});
