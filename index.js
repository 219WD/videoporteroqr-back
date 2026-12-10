const http = require('http')
const express = require('express')
const mongoose = require('mongoose')
const cors = require('cors')
const morgan = require('morgan')
const { randomUUID } = require('crypto')

const { ALLOWED_ORIGINS, APP_PUBLIC_URL, NODE_ENV, PORT } = require('./config/env')
const { buildCorsOptions, createRateLimiter, securityHeaders } = require('./middleware/security')
const { createScopedLogger, logger: baseLogger } = require('./utils/logger')
const { initializeWebSocket } = require('./websocket')
const { ensureDatabase } = require('./config/database')

const authRoutes = require('./routes/auth')
const dashRoutes = require('./routes/dashboard')
const backofficeRoutes = require('./routes/backoffice')
const notificationRoutes = require('./routes/notifications')
const serverRoutes = require('./routes/server')
const publicAppVersionRoutes = require('./routes/appVersion')
const adminAppVersionRoutes = require('./routes/appVersionAdmin')

const logger = createScopedLogger('app')
const httpLogger = createScopedLogger('http')

function createApp() {
  const app = express();

  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use((req, res, next) => {
    req.requestId = randomUUID();
    res.setHeader('X-Request-Id', req.requestId);
    next();
  });
  app.use(securityHeaders);
  app.use(cors(buildCorsOptions(ALLOWED_ORIGINS)));
  app.use(express.json({ limit: '1mb' }));
  morgan.token('id', (req) => req.requestId || '-');
  app.use(
    morgan(':date[iso] :method :status :res[content-length] - :response-time ms req=:id', {
      stream: {
        write: (message) => {
          httpLogger.http(message.trim());
        },
      },
    }),
  );
  app.get('/health', async (req, res) => {
    try {
      if (!mongoose.connection.db) return res.status(503).json({ status: 'unavailable' });
      await mongoose.connection.db.command({ ping: 1 });
      return res.status(200).json({ status: 'ok' });
    } catch {
      return res.status(503).json({ status: 'unavailable' });
    }
  });
  app.use((req, res, next) => {
    ensureDatabase()
      .then(() => next())
      .catch(() => res.status(503).json({ error: 'Servicio temporalmente no disponible', success: false }));
  });
  const publicLimiter = createRateLimiter({
    max: 120,
    message: 'Demasiadas solicitudes desde esta IP',
    windowMs: 60 * 1000,
  });
  const appVersionLimiter = createRateLimiter({
    max: 60,
    message: 'Demasiadas consultas de versión desde esta IP',
    windowMs: 60 * 1000,
  });
  const appVersionAdminLimiter = createRateLimiter({
    max: 30,
    message: 'Demasiados cambios de configuración desde esta IP',
    windowMs: 60 * 1000,
  });
  const authLimiter = createRateLimiter({
    max: 10,
    message: 'Demasiados intentos de autenticacion',
    windowMs: 15 * 60 * 1000,
  });
  const guestSessionLimiter = createRateLimiter({
    max: 10,
    message: 'Demasiadas solicitudes para iniciar conversaciones',
    windowMs: 15 * 60 * 1000,
  });
  app.use('/auth/guest-sessions', guestSessionLimiter);
  const accountDeletionLimiter = createRateLimiter({ max: 5, message: 'Demasiados intentos de eliminación', windowMs: 15 * 60 * 1000 });
  app.use(['/auth/account-deletion/request', '/auth/account-deletion/confirm'], accountDeletionLimiter);

  app.use(
    [
      '/auth/login',
      '/auth/register',
      '/auth/verify-email',
      '/auth/resend-email-otp',
      '/auth/forgot-password',
      '/auth/reset-password',
    ],
    authLimiter,
  );
  app.use(['/notifications/push-tokens'], publicLimiter);
  app.use(['/backoffice/users'], publicLimiter);
  app.use(['/dashboard/qr/report'], publicLimiter);

  app.use('/auth', authRoutes);
  app.use('/api/app', appVersionLimiter, publicAppVersionRoutes);
  app.use('/api/admin/app', appVersionAdminLimiter, adminAppVersionRoutes);
  app.use('/dashboard', dashRoutes);
  app.use('/backoffice', backofficeRoutes);
  app.use('/notifications', notificationRoutes);
  app.use('/server', serverRoutes);

  app.get('/', (req, res) => {
    res.type('text/plain').send('ok');
  });

  app.get('/scan', (req, res) => {
    const { code } = req.query;
    const anonWebBase = String(process.env.ANON_WEB_APP_URL || 'http://localhost:5173').replace(/\/$/, '');

    if (!code) {
      return res.redirect(`${anonWebBase}/`);
    }

    return res.redirect(`${anonWebBase}/qr/${encodeURIComponent(String(code))}`);
  });

  app.use((req, res) => {
    res.status(404).json({
      error: 'Ruta no encontrada',
      success: false,
    });
  });

  app.use((err, req, res, next) => {
    logger.error('Error del servidor', { error: err, path: req.path, method: req.method });
    res.status(500).json({
      error: 'Error interno del servidor',
      message: NODE_ENV === 'development' ? err.message : undefined,
      success: false,
    });
  });

  return app;
}

async function start() {
  await ensureDatabase();
  logger.info('MongoDB conectado');

  server.once('error', (error) => {
    logger.critical('Error iniciando el servidor HTTP', { error });
    process.exit(1);
  });

  server.listen(PORT, () => {
    logger.info(`Servidor ejecutandose en puerto ${PORT}`);
    logger.info(`URL local: ${APP_PUBLIC_URL}`);
    logger.info(`Entorno: ${NODE_ENV}`);
  });
}

const app = createApp();
const server = http.createServer(app);
initializeWebSocket(server);

if (require.main === module) {
  process.on('unhandledRejection', (reason) => {
    logger.critical('Unhandled promise rejection', { reason });
  });

  process.on('uncaughtException', (error) => {
    logger.critical('Uncaught exception', { error });
  });

  start().catch((error) => {
    logger.critical('No fue posible iniciar el servidor', { error });
    process.exit(1);
  });
}

module.exports = server;
module.exports.app = app;
module.exports.server = server;
module.exports.createApp = createApp;
module.exports.start = start;
module.exports.ensureDatabase = ensureDatabase;
