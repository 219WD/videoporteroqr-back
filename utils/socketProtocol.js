const jwt = require('jsonwebtoken');

const GUEST_PURPOSE = 'socket-guest-v2';

function authenticateSocketToken(token, { secret, findUser, findConversation, now = Date.now() }) {
  if (typeof token !== 'string' || !token || !secret) throw new Error('unauthorized');
  let claims;
  try { claims = jwt.verify(token, secret, { algorithms: ['HS256'], clockTimestamp: Math.floor(now / 1000) }); }
  catch { throw new Error('unauthorized'); }

  if (claims?.purpose === GUEST_PURPOSE) {
    if (!claims.conversationId || !claims.hostId || !claims.qrCode) throw new Error('unauthorized');
    return Promise.all([findConversation(claims.conversationId), findUser(claims.hostId)]).then(([conversation, host]) => {
      if (!conversation || Number(conversation.protocolVersion || 1) !== 2 || String(conversation._id) !== String(claims.conversationId) || String(conversation.hostId) !== String(claims.hostId) || conversation.qrCode !== claims.qrCode || ['timeout', 'rejected'].includes(conversation.status)) throw new Error('unauthorized');
      if (!host || host.deletionRequestedAt || host.role !== 'host' || (host.qrStatus || 'active') !== 'active' || host.qrCode !== claims.qrCode) throw new Error('unauthorized');
      const expiry = new Date(conversation.expireAt || conversation.timeoutAt || 0).getTime();
      if (!Number.isFinite(expiry) || expiry <= now) throw new Error('unauthorized');
      return { kind: 'guest', conversationId: String(conversation._id), hostId: String(conversation.hostId), guestName: conversation.guestName, qrCode: claims.qrCode, tokenExpiresAt: claims.exp * 1000 };
    });
  }

  if (!claims?.id || !Number.isFinite(Number(claims.ver))) throw new Error('unauthorized');
  return Promise.resolve(findUser(claims.id)).then((user) => {
    if (!user || user.deletionRequestedAt || String(user.tokenVersion || 0) !== String(claims.ver)) throw new Error('unauthorized');
    if (!['host', 'admin', 'plate_manager', 'technician'].includes(user.role)) throw new Error('unauthorized');
    return { kind: 'resident', userId: String(user._id), role: user.role, tokenVersion: Number(user.tokenVersion || 0), name: user.name, tokenExpiresAt: claims.exp * 1000 };
  });
}

function createEventLimiter({ max = 20, windowMs = 10000, now = Date.now } = {}) {
  const buckets = new Map();
  return (key) => {
    const time = now();
    let bucket = buckets.get(key);
    if (!bucket || time - bucket.start >= windowMs) bucket = { start: time, count: 0 };
    bucket.count += 1;
    buckets.set(key, bucket);
    if (buckets.size > 50000) {
      const oldest = buckets.keys().next().value;
      if (oldest) buckets.delete(oldest);
    }
    return bucket.count <= max;
  };
}

function createSocketAuthMiddleware({ secret, findUser, findConversation, legacyEnabled = true, allowLegacyConnection = () => true }) {
  return async (socket, next) => {
    const auth = socket.handshake?.auth || {};
    if (Number(auth.protocolVersion) !== 2) {
      if (!legacyEnabled || !allowLegacyConnection(socket)) return next(new Error('protocol_upgrade_required'));
      socket.data.protocolVersion = 1;
      return next();
    }
    try {
      socket.data.principal = await authenticateSocketToken(auth.token, { secret, findUser, findConversation });
      socket.data.protocolVersion = 2;
      return next();
    } catch {
      return next(new Error('unauthorized'));
    }
  };
}

module.exports = { GUEST_PURPOSE, authenticateSocketToken, createEventLimiter, createSocketAuthMiddleware };
