const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const jwt = require('jsonwebtoken');
const { authenticateSocketToken, createEventLimiter, createSocketAuthMiddleware, GUEST_PURPOSE } = require('../utils/socketProtocol');
const { createSecureConnectionHandlers } = require('../websocket/secureHandlers');
const { createConnectionHandlers } = require('../websocket/handlers');
const AnonymousConversation = require('../models/AnonymousConversation');
const { storeChatMessage, updateMessageDeliveryStatus } = require('../websocket/chatFlow');
const { CHAT_EVENTS } = require('../websocket/chatContract');
const { cleanupAccount, deleteAccountData, isPersonalAccountRole, isTransactionsUnsupported } = require('../services/accountDeletion');

const secret = 'unit-test-only-secret';
const now = Date.now();
const makeUserToken = (claims = {}) => jwt.sign({ id: 'resident-1', ver: 0, ...claims }, secret, { expiresIn: '5m' });
const makeGuestToken = (claims = {}, options = {}) => jwt.sign({ purpose: GUEST_PURPOSE, conversationId: 'call-1', hostId: 'resident-1', qrCode: 'qr-123456', ...claims }, secret, options);
const conversation = { _id: 'call-1', hostId: 'resident-1', qrCode: 'qr-123456', guestName: 'Visita', status: 'pending', protocolVersion: 2, expireAt: new Date(now + 60000) };
const hostUser = { _id: 'resident-1', role: 'host', name: 'Residente', tokenVersion: 0, qrCode: 'qr-123456', qrStatus: 'active' };

test('resident principal comes from stored user, not JWT role or socket payload', async () => {
  const principal = await authenticateSocketToken(makeUserToken({ role: 'admin' }), {
    secret, now, findUser: async () => ({ _id: 'resident-1', role: 'host', name: 'Residente', tokenVersion: 0 }), findConversation: async () => conversation,
  });
  assert.equal(principal.kind, 'resident');
  assert.equal(principal.userId, 'resident-1');
  assert.equal(principal.role, 'host');
  assert.equal(principal.tokenVersion, 0);
  assert.equal(principal.name, 'Residente');
  assert.ok(principal.tokenExpiresAt > now);
});

test('expired, invalid, deleted, and stale resident credentials are rejected', async () => {
  await assert.rejects(async () => authenticateSocketToken('broken', { secret, findUser: async () => null, findConversation: async () => null }));
  await assert.rejects(async () => authenticateSocketToken(makeUserToken(), { secret, now: now + 10 * 60_000, findUser: async () => ({}), findConversation: async () => null }));
  await assert.rejects(async () => authenticateSocketToken(makeUserToken(), { secret, now, findUser: async () => ({ _id: 'resident-1', tokenVersion: 1, role: 'host' }), findConversation: async () => null }));
  await assert.rejects(async () => authenticateSocketToken(makeUserToken(), { secret, now, findUser: async () => ({ _id: 'resident-1', tokenVersion: 0, role: 'host', deletionRequestedAt: new Date() }), findConversation: async () => null }));
});

test('guest token is scoped to one live conversation and cannot change host or QR', async () => {
  const principal = await authenticateSocketToken(makeGuestToken(), { secret, now, findConversation: async () => conversation, findUser: async () => hostUser });
  assert.equal(principal.conversationId, 'call-1');
  await assert.rejects(async () => authenticateSocketToken(makeGuestToken({ conversationId: 'call-2' }), { secret, now, findConversation: async () => conversation, findUser: async () => hostUser }));
  await assert.rejects(async () => authenticateSocketToken(makeGuestToken(), { secret, now: now + 120_000, findConversation: async () => conversation, findUser: async () => hostUser }));
  await assert.rejects(async () => authenticateSocketToken(makeGuestToken(), { secret, now, findConversation: async () => conversation, findUser: async () => ({ ...hostUser, deletionRequestedAt: new Date() }) }));
  await assert.rejects(async () => authenticateSocketToken(makeGuestToken(), { secret, now, findConversation: async () => conversation, findUser: async () => ({ ...hostUser, qrCode: null }) }));
});

test('guest V2 token cannot attach to legacy conversation data', async () => {
  await assert.rejects(async () => authenticateSocketToken(makeGuestToken(), {
    secret, now, findConversation: async () => ({ ...conversation, protocolVersion: 1 }), findUser: async () => hostUser,
  }));
  const socket = new EventEmitter();
  socket.data = { principal: { kind: 'guest', conversationId: 'call-1', hostId: 'resident-1', qrCode: 'qr-123456', guestName: 'Visita' } };
  socket.join = () => assert.fail('legacy conversation must not join a V2 room');
  const io = { to: () => ({ emit: () => {} }) };
  createSecureConnectionHandlers(socket, {
    io,
    findUser: async () => hostUser,
    findConversation: async () => ({ ...conversation, protocolVersion: 1 }),
  });
  const result = await new Promise((resolve) => socket.emit(CHAT_EVENTS.JOIN, {}, resolve));
  assert.deepEqual(result, { ok: false, error: 'not_authorized' });
});

test('legacy V1 handlers cannot read or write V2 conversations in shared collections', async () => {
  const originalFindById = AnonymousConversation.findById;
  AnonymousConversation.findById = () => ({
    setOptions() { return this; },
    lean: async () => ({ ...conversation, protocolVersion: 2 }),
    then(resolve, reject) { return Promise.resolve({ ...conversation, protocolVersion: 2 }).then(resolve, reject); },
  });
  try {
    const socket = new EventEmitter();
    socket.data = {};
    socket.join = () => assert.fail('V1 socket must not join a V2 conversation room');
    const io = { to: () => ({ emit: () => {} }) };
    createConnectionHandlers(socket, { io });
    const join = await new Promise((resolve) => socket.emit(CHAT_EVENTS.JOIN, { conversationId: 'call-1' }, resolve));
    assert.deepEqual(join, { ok: false, error: 'not_authorized' });
    await assert.rejects(() => storeChatMessage({ conversationId: 'call-1', hostId: 'resident-1', sender: 'host', senderName: 'Resident', text: 'No debe entrar', protocolVersion: 1 }), { code: 'protocol_mismatch' });
  } finally {
    AnonymousConversation.findById = originalFindById;
  }
});

test('legacy V1 cannot mutate delivery or read status on V2 messages', async () => {
  const originalConversationFind = AnonymousConversation.findById;
  const AnonymousMessage = require('../models/AnonymousMessage');
  const originalMessageFind = AnonymousMessage.findOne;
  AnonymousConversation.findById = () => ({ setOptions() { return this; }, lean: async () => ({ ...conversation, protocolVersion: 2 }) });
  AnonymousMessage.findOne = () => assert.fail('protocol mismatch must reject before querying a V2 message');
  try {
    const result = await updateMessageDeliveryStatus({ conversationId: 'call-1', messageId: 'message-1', status: 'read', protocolVersion: 1 });
    assert.equal(result, null);
  } finally {
    AnonymousConversation.findById = originalConversationFind;
    AnonymousMessage.findOne = originalMessageFind;
  }
});

test('guest cannot join another conversation or forge resident role/host identity', async () => {
  const socket = new EventEmitter();
  socket.data = { principal: { kind: 'guest', conversationId: 'call-1', hostId: 'resident-1', qrCode: 'qr-123456', guestName: 'Visita' } };
  socket.join = () => {};
  const io = { to: () => ({ emit: () => {} }) };
  createSecureConnectionHandlers(socket, {
    io,
    findUser: async () => hostUser,
    findConversation: async () => conversation,
    loadState: async (id) => ({ conversation: { conversationId: id }, messages: [] }),
    resolveHost: async () => ({ id: 'resident-1' }),
  });
  const result = await new Promise((resolve) => socket.emit(CHAT_EVENTS.JOIN, { conversationId: 'call-2', role: 'host', hostId: 'resident-2' }, resolve));
  assert.equal(result.ok, true);
  assert.equal(result.conversationId, 'call-1');
});

test('resident cannot access a different resident conversation', async () => {
  const socket = new EventEmitter();
  socket.data = { principal: { kind: 'resident', userId: 'resident-1', role: 'host', name: 'R' } };
  socket.join = () => {};
  const io = { to: () => ({ emit: () => {} }) };
  createSecureConnectionHandlers(socket, { io, findConversation: async () => ({ ...conversation, hostId: 'resident-2' }) });
  const result = await new Promise((resolve) => socket.emit(CHAT_EVENTS.JOIN, { conversationId: 'call-1', role: 'guest' }, resolve));
  assert.deepEqual(result, { ok: false, error: 'not_authorized' });
});

test('new protocol rejects missing or invalid authentication and cannot be entered through legacy mode', async () => {
  const middleware = createSocketAuthMiddleware({ secret, findUser: async () => hostUser, findConversation: async () => conversation });
  const call = (auth) => new Promise((resolve) => middleware({ handshake: { auth }, data: {} }, (error) => resolve(error?.message || null)));
  assert.equal(await call({ protocolVersion: 2 }), 'unauthorized');
  assert.equal(await call({ protocolVersion: 2, token: 'invalid' }), 'unauthorized');
  const disabledLegacy = createSocketAuthMiddleware({ secret, legacyEnabled: false });
  assert.equal(await new Promise((resolve) => disabledLegacy({ handshake: { auth: {} }, data: {} }, (error) => resolve(error?.message || null))), 'protocol_upgrade_required');
});

test('resident can reconnect after a valid session and can join only their own conversation', async () => {
  const middleware = createSocketAuthMiddleware({
    secret,
    findUser: async () => hostUser,
    findConversation: async () => conversation,
  });
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const socket = { handshake: { auth: { protocolVersion: 2, token: makeUserToken() } }, data: {} };
    const result = await new Promise((resolve) => middleware(socket, (error) => resolve({ error, principal: socket.data.principal })));
    assert.equal(result.error, undefined);
    assert.equal(result.principal.userId, 'resident-1');
  }
  const socket = new EventEmitter();
  socket.data = { principal: { kind: 'resident', userId: 'resident-1', tokenVersion: 0, role: 'host', name: 'Residente' } };
  const joinedRooms = [];
  socket.join = (room) => joinedRooms.push(room);
  socket.disconnect = () => {};
  const io = { to: () => ({ emit: () => {} }) };
  createSecureConnectionHandlers(socket, {
    io,
    findUser: async () => hostUser,
    findConversation: async () => conversation,
    loadState: async (id) => ({ conversation: { conversationId: id }, messages: [] }),
    resolveHost: async () => ({ name: 'Residente' }),
  });
  const joined = await new Promise((resolve) => socket.emit(CHAT_EVENTS.JOIN, { conversationId: 'call-1' }, resolve));
  assert.equal(joined.ok, true);
  assert(joinedRooms.includes('v2:host:resident-1'));
  assert(joinedRooms.includes('v2:conversation:call-1'));
  assert(!joinedRooms.includes('host:resident-1'));
  assert(!joinedRooms.includes('conversation:call-1'));
});

test('forged sender, role, hostId and guest name are ignored when sending a V2 message', async () => {
  const socket = new EventEmitter();
  socket.data = { principal: { kind: 'guest', conversationId: 'call-1', hostId: 'resident-1', qrCode: 'qr-123456', guestName: 'Visita' }, conversationId: 'call-1' };
  socket.join = () => {};
  const io = { to: () => ({ emit: () => {} }) };
  let stored;
  createSecureConnectionHandlers(socket, {
    io,
    findUser: async () => hostUser,
    findConversation: async () => conversation,
    storeMessage: async (input) => { stored = input; return { conversation: { conversationId: 'call-1', hostId: 'resident-1' }, message: { sender: input.sender, senderName: input.senderName, text: input.text } }; },
    notifyGuest: async () => {},
  });
  const result = await new Promise((resolve) => socket.emit(CHAT_EVENTS.MESSAGE_SEND, { text: 'Hola', sender: 'host', role: 'host', hostId: 'resident-2', senderName: 'Residente' }, resolve));
  assert.equal(result.ok, true);
  assert.equal(stored.sender, 'guest');
  assert.equal(stored.senderName, 'Visita');
  assert.equal(stored.hostId, 'resident-1');
});

test('V2 protocol rejects legacy session creation events', async () => {
  const socket = new EventEmitter();
  socket.data = { principal: { kind: 'resident', userId: 'resident-1', tokenVersion: 0, role: 'host', name: 'Residente' } };
  socket.join = () => {};
  socket.disconnect = () => {};
  const io = { to: () => ({ emit: () => {} }) };
  createSecureConnectionHandlers(socket, { io, findUser: async () => hostUser, findConversation: async () => conversation });
  const result = await new Promise((resolve) => socket.emit(CHAT_EVENTS.SESSION_START, { qrCode: conversation.qrCode }, resolve));
  assert.deepEqual(result, { ok: false, error: 'not_authorized' });
});

test('rate limiter blocks repeated events after configured threshold', () => {
  let time = 1000;
  const allow = createEventLimiter({ max: 2, windowMs: 1000, now: () => time });
  assert.equal(allow('ip:event'), true);
  assert.equal(allow('ip:event'), true);
  assert.equal(allow('ip:event'), false);
  time += 1001;
  assert.equal(allow('ip:event'), true);
});

test('account cleanup targets only the requested owner and strips report PII', async () => {
  const calls = [];
  const fake = (name) => ({
    find(filter) { calls.push([`${name}.find`, filter]); return this; },
    select() { return this; }, setOptions() { return this; }, lean() { return Promise.resolve([{ _id: 'call-1' }]); },
    deleteMany: async (filter) => calls.push([`${name}.deleteMany`, filter]),
    updateMany: async (filter, update) => calls.push([`${name}.updateMany`, filter, update]),
    deleteOne: async (filter) => calls.push([`${name}.deleteOne`, filter]),
  });
  const modelSet = Object.fromEntries(['User','AnonymousConversation','AnonymousMessage','PushToken','QrPlateReport','AuditLog','SecurityBan'].map((name) => [name, fake(name)]));
  const result = await cleanupAccount({ user: { _id: 'resident-1', email: 'user@example.test' }, modelSet });
  assert.equal(result.deleted, true);
  assert(calls.some(([name, filter]) => name === 'AnonymousConversation.deleteMany' && filter.hostId === 'resident-1'));
  assert(calls.some(([name, filter]) => name === 'PushToken.deleteMany' && filter.user === 'resident-1'));
  assert(calls.some(([name, filter, update]) => name === 'QrPlateReport.updateMany' && filter.user === 'resident-1' && update.$set.user === null && update.$set.contactPhone === null));
  assert(calls.some(([name, filter]) => name === 'User.deleteOne' && filter._id === 'resident-1'));
});

test('account deletion invalidates QR before cleanup and removes associated push and conversation data', async () => {
  const calls = [];
  const query = (value) => ({ select() { return this; }, setOptions() { return this; }, lean: async () => value, session() { return this; } });
  const modelSet = {
    User: {
      updateOne: async (filter, update) => calls.push(['User.updateOne', filter, update]),
      findById: () => query({ _id: 'resident-1', email: 'user@example.test', deletionRequestedAt: new Date() }),
      deleteOne: async (filter) => calls.push(['User.deleteOne', filter]),
    },
    AnonymousConversation: { find: () => query([{ _id: 'call-1' }]), deleteMany: async (filter) => calls.push(['Conversation.deleteMany', filter]) },
    AnonymousMessage: { deleteMany: async (filter) => calls.push(['Message.deleteMany', filter]) },
    PushToken: { deleteMany: async (filter) => calls.push(['PushToken.deleteMany', filter]) },
    QrPlateReport: { updateMany: async (filter, update) => calls.push(['Report.updateMany', filter, update]) },
    AuditLog: { updateMany: async (filter, update) => calls.push(['AuditLog.updateMany', filter, update]) },
    SecurityBan: { deleteMany: async (filter) => calls.push(['SecurityBan.deleteMany', filter]), updateMany: async (filter, update) => calls.push(['SecurityBan.updateMany', filter, update]) },
  };
  const fakeSession = { withTransaction: async () => { const error = new Error('transactions are not supported'); error.code = 20; throw error; }, endSession: async () => {} };
  await deleteAccountData({ user: { _id: 'resident-1', email: 'user@example.test' }, modelSet, mongooseInstance: { startSession: async () => fakeSession } });
  const marker = calls.find(([name]) => name === 'User.updateOne');
  assert.equal(marker[2].$unset.qrCode, 1);
  assert.equal(marker[2].$set.qrStatus, 'blocked');
  assert(calls.some(([name, filter]) => name === 'PushToken.deleteMany' && filter.user === 'resident-1'));
  assert(calls.some(([name, filter]) => name === 'Conversation.deleteMany' && filter.hostId === 'resident-1'));
  assert(calls.some(([name, filter]) => name === 'User.deleteOne' && filter._id === 'resident-1'));
});

test('transaction fallback is limited to unsupported transaction errors', () => {
  assert.equal(isTransactionsUnsupported({ code: 20 }), true);
  assert.equal(isTransactionsUnsupported(new Error('database timeout')), false);
});

test('all personal roles that can sign in through the mobile app may request deletion', () => {
  for (const role of ['host', 'admin', 'plate_manager', 'technician']) assert.equal(isPersonalAccountRole(role), true);
  assert.equal(isPersonalAccountRole('unknown'), false);
  assert.equal(isPersonalAccountRole(undefined), false);
});
