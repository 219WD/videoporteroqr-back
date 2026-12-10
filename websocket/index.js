const socketIo = require('socket.io');
const { ALLOWED_ORIGINS } = require('../config/env');
const { createConnectionHandlers } = require('./handlers');
const { createSecureConnectionHandlers } = require('./secureHandlers');
const { createEventLimiter, createSocketAuthMiddleware } = require('../utils/socketProtocol');
const User = require('../models/User');
const AnonymousConversation = require('../models/AnonymousConversation');
const { JWT_SECRET } = require('../config/env');
const { ensureDatabase } = require('../config/database');
const { createWebSocketStats } = require('./stats');
const { createScopedLogger } = require('../utils/logger');

let io;
let stats = createWebSocketStats();
const log = createScopedLogger('websocket');
const allowLegacyConnection = createEventLimiter({ max: 30, windowMs: 60 * 1000 });
const allowLegacyPacket = createEventLimiter({ max: 120, windowMs: 60 * 1000 });

function initializeWebSocket(server) {
  io = socketIo(server, {
    maxHttpBufferSize: 16 * 1024,
    cors: {
      methods: ['GET', 'POST'],
      origin: ALLOWED_ORIGINS,
    },
  });

  const authenticateSocket = createSocketAuthMiddleware({
    secret: JWT_SECRET,
    legacyEnabled: process.env.LEGACY_SOCKET_PROTOCOL_ENABLED !== 'false',
    allowLegacyConnection: (socket) => allowLegacyConnection(`ip:${socket.handshake.address}`),
    findUser: (id) => User.findById(id).select('_id role name tokenVersion deletionRequestedAt qrCode qrStatus').lean(),
    findConversation: (id) => AnonymousConversation.findById(id).lean(),
  });
  io.use(async (socket, next) => {
    try {
      await ensureDatabase();
      return authenticateSocket(socket, next);
    } catch {
      return next(new Error('service_unavailable'));
    }
  });

  io.on('connection', (socket) => {
    stats.trackConnect(socket.data.protocolVersion || 1);
    log.info('connect', { protocolVersion: socket.data.protocolVersion || 1 });
    const handler = socket.data.protocolVersion === 2 ? createSecureConnectionHandlers : createConnectionHandlers;
    socket.use((packet, next) => {
      const protocolVersion = socket.data.protocolVersion || 1;
      stats.trackEvent(protocolVersion, packet?.[0]);
      if (protocolVersion !== 1 || allowLegacyPacket(`ip:${socket.handshake.address}:${packet?.[0] || 'unknown'}`)) return next();
      return next(new Error('rate_limited'));
    });
    if (socket.data.protocolVersion === 1) {
      socket.emit('protocol:legacy', { upgradeRequired: true });
    }
    handler(socket, {
      io,
      onDisconnect: () => {
        stats.trackDisconnect();
        log.info('disconnect', { socketId: socket.id });
      },
    });
  });

  return io;
}

function getIO() {
  if (!io) {
    throw new Error('Socket.io no inicializado');
  }

  return io;
}

function disconnectUserSockets(userId) {
  if (!io || !userId) return;
  io.in(`host:${String(userId)}`).disconnectSockets(true);
  io.in(`v2:host:${String(userId)}`).disconnectSockets(true);
}

function getWebSocketStats() {
  return stats.snapshot({
    activeConnections: io?.sockets?.sockets?.size || 0,
  });
}

module.exports = {
  getIO,
  disconnectUserSockets,
  getWebSocketStats,
  initializeWebSocket,
};
