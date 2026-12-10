const test = require('node:test');
const assert = require('node:assert/strict');
const {
  validateProductionEnvironment,
  validateRuntimeEnvironment,
} = require('../config/stagingSafety');
const { createNodemailerOptions } = require('../config/nodemailerOptions');

function productionEnvironment(overrides = {}) {
  const env = {
    NODE_ENV: 'production',
    PORTEROQR_ENVIRONMENT: 'production',
    LEGACY_SOCKET_PROTOCOL_ENABLED: 'false',
    NODEMAILER_BYPASS_ENABLED: 'false',
    NODEMAILER_USER: 'smtp@example.test',
    NODEMAILER_PASSWORD: 'smtp-test-password',
    MONGO_URI: 'mongodb+srv://cluster-user:cluster-password@albieroseguridadportero.hloyyqq.mongodb.net/albiero?retryWrites=true',
    JWT_SECRET: 'j'.repeat(40),
    OTP_SECRET: 'o'.repeat(40),
    APP_PUBLIC_URL: 'https://videoporteroqr-back-3vhk.onrender.com',
    ANON_WEB_APP_URL: 'https://visitor.example.com',
    ALLOWED_ORIGINS: 'https://videoporteroqr-back-3vhk.onrender.com,https://visitor.example.com',
    ...overrides,
  };
  return env;
}

function productionConfig(env) {
  return {
    mongoUri: env.MONGO_URI,
    jwtSecret: env.JWT_SECRET,
    otpSecret: env.OTP_SECRET,
    appPublicUrl: env.APP_PUBLIC_URL,
    anonWebAppUrl: env.ANON_WEB_APP_URL,
    allowedOrigins: env.ALLOWED_ORIGINS.split(',').map((origin) => origin.trim()),
    nodeMailerUser: env.NODEMAILER_USER,
    nodeMailerPassword: env.NODEMAILER_PASSWORD,
    nodeMailerBypassEnabled: String(env.NODEMAILER_BYPASS_ENABLED).toLowerCase() === 'true',
  };
}

test('production accepts only the declared production MongoDB target and public HTTPS origins', () => {
  const env = productionEnvironment();
  assert.doesNotThrow(() => validateProductionEnvironment(env, productionConfig(env)));
});

test('production rejects staging/test MongoDB hosts and databases', () => {
  for (const mongoUri of [
    'mongodb+srv://cluster-user:cluster-password@porteroqr-staging.0dfomoj.mongodb.net/porteroqr_staging',
    'mongodb://127.0.0.1:27019/porteroqr_it_test',
    'mongodb+srv://cluster-user:cluster-password@albieroseguridadportero.hloyyqq.mongodb.net/porteroqr_it_test',
  ]) {
    const env = productionEnvironment({ MONGO_URI: mongoUri });
    assert.throws(() => validateProductionEnvironment(env, productionConfig(env)), /authorized production Atlas/);
  }
});

test('production rejects HTTP, localhost and staging URLs or origins', () => {
  for (const overrides of [
    { ANON_WEB_APP_URL: 'http://visitor.example.com' },
    { APP_PUBLIC_URL: 'https://localhost:3000' },
    { ANON_WEB_APP_URL: 'https://web-staging.example.com' },
    { ALLOWED_ORIGINS: 'https://videoporteroqr-back-3vhk.onrender.com,http://visitor.example.com' },
    { ALLOWED_ORIGINS: 'https://videoporteroqr-back-3vhk.onrender.com,https://web-staging.example.com' },
  ]) {
    const env = productionEnvironment(overrides);
    assert.throws(() => validateProductionEnvironment(env, productionConfig(env)));
  }
});

test('production requires legacy Socket.IO disabled, distinct secrets and email bypass off', () => {
  const cases = [
    [{ LEGACY_SOCKET_PROTOCOL_ENABLED: 'true' }, /legacy Socket.IO/],
    [{ NODEMAILER_BYPASS_ENABLED: 'true' }, /OTP bypass/],
    [{ OTP_SECRET: 'j'.repeat(40) }, /independent JWT_SECRET/],
    [{ OTP_SECRET: 'short' }, /independent JWT_SECRET/],
    [{ NODEMAILER_PASSWORD: '' }, /SMTP credentials/],
  ];
  for (const [overrides, message] of cases) {
    const env = productionEnvironment(overrides);
    assert.throws(() => validateProductionEnvironment(env, productionConfig(env)), message);
  }
  const env = productionEnvironment({ NODEMAILER_BYPASS_ENABLED: 'true' });
  assert.throws(() => validateRuntimeEnvironment(env, productionConfig(env)), /OTP bypass/);
});

test('admin bootstrap, when explicitly enabled, validates its complete input before database startup', () => {
  for (const overrides of [
    { ADMIN_BOOTSTRAP_ENABLED: 'true' },
    { ADMIN_BOOTSTRAP_ENABLED: 'true', ADMIN_NAME: 'Owner', ADMIN_EMAIL: 'invalid', ADMIN_PASSWORD: 'long-enough' },
    { ADMIN_BOOTSTRAP_ENABLED: 'true', ADMIN_NAME: 'Owner', ADMIN_EMAIL: 'owner@example.test', ADMIN_PASSWORD: 'short' },
  ]) {
    const env = productionEnvironment(overrides);
    assert.throws(() => validateProductionEnvironment(env, productionConfig(env)), /Explicit admin bootstrap/);
  }
});

test('production Node runtime cannot omit the explicit environment marker', () => {
  const env = productionEnvironment({ PORTEROQR_ENVIRONMENT: '' });
  assert.throws(() => validateRuntimeEnvironment(env, productionConfig(env)), /identify its environment/);
});

test('Gmail transport requires STARTTLS on port 587 and keeps certificate validation at defaults', () => {
  const options = createNodemailerOptions('test-user', 'test-password');
  assert.equal(options.host, 'smtp.gmail.com');
  assert.equal(options.port, 587);
  assert.equal(options.secure, false);
  assert.equal(options.requireTLS, true);
  assert.deepEqual(options.auth, { user: 'test-user', pass: 'test-password' });
  assert.equal(Object.hasOwn(options, 'tls'), false);
});
