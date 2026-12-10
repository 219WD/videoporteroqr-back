
const dotenv = require('dotenv');

dotenv.config();

function required(name, value) {
  if (!value || String(value).trim() === '') {
    throw new Error(`Missing required environment variable: ${name}`);
  }

  return value;
}

const PORT = Number(process.env.PORT || 3000);
const NODE_ENV = process.env.NODE_ENV || 'development';
const MONGO_URI = required('MONGO_URI', process.env.MONGO_URI);
const JWT_SECRET = required('JWT_SECRET', process.env.JWT_SECRET);
const APP_PUBLIC_URL =
  process.env.APP_PUBLIC_URL || `http://localhost:${PORT}`;
const ANON_WEB_APP_URL =
  process.env.ANON_WEB_APP_URL || 'http://localhost:5173';
const NODEMAILER_USER = process.env.NODEMAILER_USER || '';
const NODEMAILER_PASSWORD = process.env.NODEMAILER_PASSWORD || '';
const NODEMAILER_BYPASS_ENABLED = String(process.env.NODEMAILER_BYPASS_ENABLED || '').toLowerCase() === 'true';
const OTP_SECRET = process.env.OTP_SECRET || JWT_SECRET;
const EXPO_PUSH_API =
  process.env.EXPO_PUSH_API || 'https://exp.host/--/api/v2/push/send';
const parsedChatSessionTimeoutMs = Number(process.env.CHAT_SESSION_TIMEOUT_MS);
const CHAT_SESSION_TIMEOUT_MS =
  Number.isFinite(parsedChatSessionTimeoutMs) && parsedChatSessionTimeoutMs > 0
    ? parsedChatSessionTimeoutMs
    : 60 * 1000;
const defaultAllowedOrigins = [APP_PUBLIC_URL, ANON_WEB_APP_URL];
const configuredAllowedOrigins = (process.env.ALLOWED_ORIGINS
  ? process.env.ALLOWED_ORIGINS.split(',')
  : defaultAllowedOrigins)
  .map((origin) => origin.trim())
  .filter(Boolean);
const localDevelopmentOrigins = NODE_ENV === 'development'
  ? [
      'http://localhost:5173',
      'http://127.0.0.1:5173',
      'http://localhost:5174',
      'http://127.0.0.1:5174',
    ]
  : [];
const ALLOWED_ORIGINS = [...new Set([...configuredAllowedOrigins, ...localDevelopmentOrigins])];
const ADMIN_NAME = process.env.ADMIN_NAME || '';
const ADMIN_EMAIL = process.env.ADMIN_EMAIL || '';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';
const ADMIN_BOOTSTRAP_ENABLED = String(process.env.ADMIN_BOOTSTRAP_ENABLED || '').toLowerCase() === 'true';
const PORTEROQR_ENVIRONMENT = process.env.PORTEROQR_ENVIRONMENT || '';
const STAGING_PUSH_ENABLED = String(process.env.STAGING_PUSH_ENABLED || 'false').toLowerCase() === 'true';
const STAGING_PUSH_TOKEN_ALLOWLIST = process.env.STAGING_PUSH_TOKEN_ALLOWLIST || '';

require('./stagingSafety').validateRuntimeEnvironment(process.env, {
  mongoUri: MONGO_URI,
  jwtSecret: JWT_SECRET,
  otpSecret: process.env.OTP_SECRET || '',
  appPublicUrl: APP_PUBLIC_URL,
  anonWebAppUrl: ANON_WEB_APP_URL,
  allowedOrigins: ALLOWED_ORIGINS,
  nodeMailerUser: NODEMAILER_USER,
  nodeMailerPassword: NODEMAILER_PASSWORD,
  nodeMailerBypassEnabled: NODEMAILER_BYPASS_ENABLED,
});

module.exports = {
  PORT,
  NODE_ENV,
  MONGO_URI,
  JWT_SECRET,
  APP_PUBLIC_URL,
  ANON_WEB_APP_URL,
  NODEMAILER_USER,
  NODEMAILER_PASSWORD,
  NODEMAILER_BYPASS_ENABLED,
  ADMIN_BOOTSTRAP_ENABLED,
  OTP_SECRET,
  EXPO_PUSH_API,
  CHAT_SESSION_TIMEOUT_MS,
  ALLOWED_ORIGINS,
  ADMIN_NAME,
  ADMIN_EMAIL,
  ADMIN_PASSWORD,
  PORTEROQR_ENVIRONMENT,
  STAGING_PUSH_ENABLED,
  STAGING_PUSH_TOKEN_ALLOWLIST,
};
