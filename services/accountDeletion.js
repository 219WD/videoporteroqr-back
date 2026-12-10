const User = require('../models/User');
const AnonymousConversation = require('../models/AnonymousConversation');
const AnonymousMessage = require('../models/AnonymousMessage');
const PushToken = require('../models/PushToken');
const QrPlateReport = require('../models/QrPlateReport');
const AuditLog = require('../models/AuditLog');
const SecurityBan = require('../models/SecurityBan');

const models = { User, AnonymousConversation, AnonymousMessage, PushToken, QrPlateReport, AuditLog, SecurityBan };
const PERSONAL_ACCOUNT_ROLES = new Set(['host', 'admin', 'plate_manager', 'technician']);

function isPersonalAccountRole(role) {
  return PERSONAL_ACCOUNT_ROLES.has(role);
}

async function cleanupAccount({ user, session = null, modelSet = models }) {
  const options = session ? { session } : {};
  const userId = user._id;
  const conversationDocs = await modelSet.AnonymousConversation.find({ hostId: userId }).select('_id').setOptions(options).lean();
  const conversationIds = conversationDocs.map((item) => String(item._id));
  if (conversationIds.length) await modelSet.AnonymousMessage.deleteMany({ conversationId: { $in: conversationIds } }, options);
  await modelSet.AnonymousConversation.deleteMany({ hostId: userId }, options);
  await modelSet.PushToken.deleteMany({ user: userId }, options);

  // Keep report workflow/status for operations, while removing the account link and submitted PII.
  await modelSet.QrPlateReport.updateMany({ user: userId }, { $set: { user: null, note: null, shippingAddress: null, contactPhone: null } }, options);
  await modelSet.QrPlateReport.updateMany({ assignedTechnician: userId }, { $set: { assignedTechnician: null, technicianAssignedAt: null } }, options);
  if (user.email) {
    await modelSet.AuditLog.updateMany({ email: user.email }, { $set: { ip: 'redacted', userAgent: '', metadata: {} }, $unset: { email: '' } }, options);
    await modelSet.SecurityBan.deleteMany({ type: 'email', identifier: user.email }, options);
    await modelSet.SecurityBan.updateMany({ type: 'ip', relatedEmails: user.email }, { $pull: { relatedEmails: user.email } }, options);
  }
  await modelSet.User.deleteOne({ _id: userId }, options);
  return { deleted: true, conversationsRemoved: conversationIds.length };
}

function isTransactionsUnsupported(error) {
  const message = String(error?.message || '').toLowerCase();
  return error?.code === 20 || error?.codeName === 'IllegalOperation' || message.includes('transaction numbers are only allowed') || message.includes('does not support transactions');
}

async function deleteAccountData({ user, io, modelSet = models, mongooseInstance = require('mongoose') }) {
  const userId = user._id;
  const now = new Date();
  await modelSet.User.updateOne(
    { _id: userId, deletionRequestedAt: null },
    { $set: { deletionRequestedAt: now, qrStatus: 'blocked', visitorStatus: 'unavailable' }, $unset: { qrCode: 1 } },
  );

  const rooms = [`host:${userId}`, `v2:host:${userId}`];
  const hosted = await modelSet.AnonymousConversation.find({ hostId: userId }).select('_id').lean();
  hosted.forEach(({ _id }) => rooms.push(`conversation:${_id}`, `v2:conversation:${_id}`));
  if (io) {
    for (const room of rooms) io.in(room).disconnectSockets(true);
  }

  const pendingUser = await modelSet.User.findById(userId).lean();
  if (!pendingUser) return { deleted: true, conversationsRemoved: 0 };
  const session = await mongooseInstance.startSession();
  try {
    let result;
    try {
      await session.withTransaction(async () => {
        const current = await modelSet.User.findById(userId).session(session).lean();
        if (!current) { result = { deleted: true, conversationsRemoved: 0 }; return; }
        result = await cleanupAccount({ user: current, session, modelSet });
      });
      return result;
    } catch (error) {
      if (!isTransactionsUnsupported(error)) throw error;
      return cleanupAccount({ user: pendingUser, modelSet });
    }
  } finally {
    await session.endSession();
  }
}

module.exports = { cleanupAccount, deleteAccountData, isPersonalAccountRole, isTransactionsUnsupported };
