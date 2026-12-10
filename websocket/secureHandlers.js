const { CHAT_EVENTS } = require('./chatContract');
const { loadConversationState, roomForV2Conversation, roomForV2Host, resolveHostFromConversation, storeChatMessage, updateMessageDeliveryStatus, notifyHostAboutGuestMessage } = require('./chatFlow');
const AnonymousConversation = require('../models/AnonymousConversation');
const AnonymousMessage = require('../models/AnonymousMessage');
const { createEventLimiter } = require('../utils/socketProtocol');
const { createScopedLogger } = require('../utils/logger');
const { registerConversationPresence, unregisterConversationPresence } = require('./presence');

const log = createScopedLogger('websocket:v2');
const allowEvent = createEventLimiter({ max: 20, windowMs: 10000 });
const MAX_TEXT = 2000;

function createSecureConnectionHandlers(socket, {
  io,
  findConversation = (id) => AnonymousConversation.findById(id).lean(),
  findUser = (id) => require('../models/User').findById(id).select('_id role name tokenVersion deletionRequestedAt qrCode qrStatus').lean(),
  findMessage = (id, conversationId) => AnonymousMessage.findOne({ _id: id, conversationId }),
  loadState = loadConversationState,
  resolveHost = resolveHostFromConversation,
  storeMessage = storeChatMessage,
  updateStatus = updateMessageDeliveryStatus,
  notifyGuest = notifyHostAboutGuestMessage,
} = {}) {
  const principal = socket.data.principal;
  const limit = (event, ack) => {
    const identity = principal.kind === 'resident' ? `user:${principal.userId}` : `guest:${principal.conversationId}`;
    if (allowEvent(`${identity}:${event}`)) return true;
    if (typeof ack === 'function') ack({ ok: false, error: 'rate_limited' });
    return false;
  };
  const reject = (ack) => typeof ack === 'function' && ack({ ok: false, error: 'not_authorized' });
  const guestView = (value) => {
    if (!value || principal.kind !== 'guest') return value;
    const copy = { ...value };
    delete copy.hostId;
    delete copy.qrCode;
    delete copy.id;
    return copy;
  };
  const expiryTimer = principal.tokenExpiresAt ? setTimeout(() => socket.disconnect(true), Math.max(0, principal.tokenExpiresAt - Date.now())) : null;
  expiryTimer?.unref?.();

  async function authorizeConversation(conversationId) {
    if (principal.kind === 'resident') {
      const currentUser = await findUser(principal.userId);
      if (!currentUser || currentUser.deletionRequestedAt || Number(currentUser.tokenVersion || 0) !== principal.tokenVersion) {
        socket.disconnect(true);
        return null;
      }
    } else {
      const currentHost = await findUser(principal.hostId);
      if (!currentHost || currentHost.deletionRequestedAt || currentHost.role !== 'host' || (currentHost.qrStatus || 'active') !== 'active' || currentHost.qrCode !== principal.qrCode) return null;
    }
    const conversation = await findConversation(conversationId);
    if (!conversation || Number(conversation.protocolVersion || 1) !== 2 || ['timeout', 'rejected'].includes(conversation.status)) return null;
    const expiry = new Date(conversation.expireAt || conversation.timeoutAt || 0).getTime();
    if (!Number.isFinite(expiry) || expiry <= Date.now()) return null;
    if (principal.kind === 'guest' && conversationId !== principal.conversationId) return null;
    if (String(conversation.hostId) !== (principal.kind === 'guest' ? principal.hostId : principal.userId)) return null;
    return conversation;
  }

  if (principal.kind === 'resident') {
    socket.join(roomForV2Host(principal.userId));
    socket.emit('v2:authenticated', { ok: true, role: principal.role });
  }

  socket.on(CHAT_EVENTS.JOIN, async (payload = {}, ack) => {
    if (!limit('join', ack)) return;
    const conversationId = principal.kind === 'guest' ? principal.conversationId : String(payload.conversationId || '').trim();
    if (!conversationId || conversationId.length > 160) return reject(ack);
    try {
      const conversation = await authorizeConversation(conversationId);
      if (!conversation) return reject(ack);
      if (socket.data.conversationId && socket.data.conversationId !== conversationId) {
        socket.leave(roomForV2Conversation(socket.data.conversationId));
        unregisterConversationPresence({ socketId: socket.id, conversationId: socket.data.conversationId });
      }
      socket.data.conversationId = conversationId;
      socket.join(roomForV2Conversation(conversationId));
      if (principal.kind === 'resident') registerConversationPresence({ socketId: socket.id, conversationId, userId: principal.userId, role: 'host' });
      const state = await loadState(conversationId);
      const host = await resolveHost(state.conversation);
      const response = { ok: true, conversationId, room: roomForV2Conversation(conversationId), conversation: guestView(state.conversation), messages: state.messages, host: guestView(host) };
      if (typeof ack === 'function') ack(response); else socket.emit(CHAT_EVENTS.CONVERSATION_STATE, response);
    } catch (error) {
      log.warn('join_failed', { kind: principal.kind });
      reject(ack);
    }
  });

  socket.on(CHAT_EVENTS.MESSAGE_SEND, async (payload = {}, ack) => {
    if (!limit('message', ack)) return;
    const conversationId = socket.data.conversationId;
    const text = typeof payload.text === 'string' ? payload.text.trim() : (typeof payload.message === 'string' ? payload.message.trim() : '');
    if (!conversationId || text.length < 1 || text.length > MAX_TEXT) return reject(ack);
    try {
      const conversation = await authorizeConversation(conversationId);
      if (!conversation) return reject(ack);
      const sender = principal.kind === 'guest' ? 'guest' : 'host';
      const senderName = sender === 'guest' ? conversation.guestName : principal.name;
      const result = await storeMessage({ conversationId, hostId: String(conversation.hostId), guestName: conversation.guestName, qrCode: conversation.qrCode, sender, senderName, text, protocolVersion: 2 });
      const response = { ok: true, conversation: result.conversation, message: result.message };
      const conversationResponse = { ...response, conversation: guestView(result.conversation) };
      io.to(roomForV2Conversation(conversationId)).emit(CHAT_EVENTS.MESSAGE_NEW, conversationResponse);
      io.to(roomForV2Host(String(conversation.hostId))).emit(CHAT_EVENTS.CONVERSATION_UPDATED, response);
      if (sender === 'guest') void notifyGuest({ ...result, io, protocolVersion: 2 }).catch(() => {});
      if (typeof ack === 'function') ack(principal.kind === 'guest' ? conversationResponse : response);
    } catch (error) {
      log.warn('message_rejected', { kind: principal.kind, code: error?.code || 'invalid' });
      if (typeof ack === 'function') ack({ ok: false, error: error?.code === 'conversation_timeout' ? 'conversation_expired' : 'message_rejected' });
    }
  });

  socket.on(CHAT_EVENTS.TYPING, async (payload = {}) => {
    if (!limit('typing')) return;
    const conversationId = socket.data.conversationId;
    if (!conversationId || typeof payload.isTyping !== 'boolean' || !(await authorizeConversation(conversationId))) return;
    io.to(roomForV2Conversation(conversationId)).emit(CHAT_EVENTS.TYPING, { conversationId, role: principal.kind === 'guest' ? 'guest' : 'host', isTyping: payload.isTyping });
  });

  const statusHandler = (status) => async (payload = {}, ack) => {
    if (!limit(status, ack)) return;
    const conversationId = socket.data.conversationId;
    const messageId = typeof payload.messageId === 'string' ? payload.messageId : '';
    if (!conversationId || !messageId || (principal.kind === 'guest' && conversationId !== principal.conversationId)) return reject(ack);
    try {
      const conversation = await authorizeConversation(conversationId);
      const message = await findMessage(messageId, conversationId);
      const ownSender = principal.kind === 'guest' ? 'guest' : 'host';
      if (!conversation || !message || message.sender === ownSender) return reject(ack);
      const updated = await updateStatus({ conversationId, messageId, status, protocolVersion: 2 });
      if (!updated) return reject(ack);
      const response = { ok: true, conversationId, message: updated };
      io.to(roomForV2Conversation(conversationId)).emit(CHAT_EVENTS.MESSAGE_STATUS, response);
      if (typeof ack === 'function') ack(response);
    } catch { reject(ack); }
  };
  socket.on(CHAT_EVENTS.MESSAGE_DELIVERED, statusHandler('delivered'));
  socket.on(CHAT_EVENTS.MESSAGE_READ, statusHandler('read'));
  socket.on(CHAT_EVENTS.SESSION_START, (_payload, ack) => reject(ack));
  socket.on('host:join', (_payload, ack) => reject(ack));
  socket.on('disconnect', () => {
    if (expiryTimer) clearTimeout(expiryTimer);
    if (socket.data.conversationId) unregisterConversationPresence({ socketId: socket.id, conversationId: socket.data.conversationId });
    log.info('disconnect', { kind: principal.kind });
  });
}

module.exports = { createSecureConnectionHandlers };
