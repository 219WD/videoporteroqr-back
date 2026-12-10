const test = require('node:test');
const assert = require('node:assert/strict');

const testUri = process.env.MONGODB_TEST_URI || '';
let blockedReason = '';
if (!testUri) blockedReason = 'Set MONGODB_TEST_URI to a disposable local MongoDB replica set database ending in _test.';
else {
  try {
    const parsed = new URL(testUri);
    const hosts = parsed.hostname.split(',');
    const databaseName = decodeURIComponent(parsed.pathname.replace(/^\//, '').split('/')[0] || '');
    if (!['mongodb:', 'mongodb+srv:'].includes(parsed.protocol)
      || hosts.some((host) => !['localhost', '127.0.0.1', '::1'].includes(host))
      || parsed.username || parsed.password
      || !/_test$/i.test(databaseName)) {
      blockedReason = 'MONGODB_TEST_URI must use loopback, no embedded credentials, and a database name ending in _test.';
    }
  } catch {
    blockedReason = 'MONGODB_TEST_URI is not a valid MongoDB connection string.';
  }
}

let socketClient;
try { socketClient = require('socket.io-client').io; }
catch { blockedReason ||= 'Install the backend test dependency socket.io-client before running integration tests.'; }

test('real Express, Socket.IO and disposable MongoDB integration', { skip: blockedReason || false, timeout: 120000 }, async (t) => {
  process.env.NODE_ENV = 'test';
  process.env.PORTEROQR_ENVIRONMENT = 'test';
  process.env.MONGO_URI = testUri;
  process.env.JWT_SECRET = 'porteroqr-integration-only-secret';
  process.env.OTP_SECRET = 'porteroqr-integration-only-otp-secret';
  process.env.NODEMAILER_BYPASS_ENABLED = 'false';
  process.env.NODEMAILER_USER = 'integration@example.test';
  process.env.NODEMAILER_PASSWORD = 'integration-only-no-send';
  process.env.ADMIN_BOOTSTRAP_ENABLED = 'false';
  process.env.APP_PUBLIC_URL = 'https://app.example.test';
  process.env.ANON_WEB_APP_URL = 'https://visitor.example.test';
  process.env.ALLOWED_ORIGINS = 'http://127.0.0.1';

  const mongoose = require('mongoose');
  const jwt = require('jsonwebtoken');
  const bcrypt = require('bcryptjs');
  const emailService = require('../services/emailService');
  const pushService = require('../services/pushNotifications');
  const originalEmailSender = emailService.sendAccountDeletionCodeEmail;
  const originalPushDispatch = pushService.dispatchNotification;
  const sentCodes = new Map();
  const failedEmailRecipients = new Set();
  emailService.sendAccountDeletionCodeEmail = async ({ to, code }) => {
    if (failedEmailRecipients.has(to)) throw Object.assign(new Error('stub delivery failure'), { code: 'TEST_DELIVERY_FAILURE' });
    sentCodes.set(to, code);
  };
  pushService.dispatchNotification = async () => ({ delivered: false, socketDelivered: false, pushDelivered: false });

  let server;
  let io;
  const clients = new Set();
  const serverModule = require('../index');
  const { getIO } = require('../websocket');
  const User = require('../models/User');
  const AnonymousConversation = require('../models/AnonymousConversation');
  const AnonymousMessage = require('../models/AnonymousMessage');
  const PushToken = require('../models/PushToken');
  const QrPlateReport = require('../models/QrPlateReport');
  const SecurityBan = require('../models/SecurityBan');
  const { CHAT_EVENTS } = require('../websocket/chatContract');
  const secret = process.env.JWT_SECRET;

  function makeUserToken(user, expiresIn = '5m') {
    return jwt.sign({ id: String(user._id), ver: Number(user.tokenVersion || 0) }, secret, { expiresIn });
  }

  function makeGuestToken(conversation, user, expiresIn = '5m') {
    return jwt.sign({
      purpose: 'socket-guest-v2',
      conversationId: conversation._id,
      hostId: String(user._id),
      qrCode: conversation.qrCode,
    }, secret, { expiresIn });
  }

  function connectSocket(auth) {
    return new Promise((resolve, reject) => {
      const client = socketClient(serverAddress, { auth, transports: ['websocket'], reconnection: false, timeout: 4000 });
      clients.add(client);
      client.once('connect', () => resolve(client));
      client.once('connect_error', (error) => { client.close(); reject(error); });
    });
  }

  function emitAck(client, event, payload = {}) {
    return new Promise((resolve, reject) => {
      client.timeout(4000).emit(event, payload, (error, response) => error ? reject(error) : resolve(response));
    });
  }

  async function postJson(path, body, ip = '192.0.2.10') {
    return fetch(`${serverAddress}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-forwarded-for': ip },
      body: JSON.stringify(body),
    });
  }

  async function deleteRequest(token, password, ip) {
    return fetch(`${serverAddress}/auth/me`, {
      method: 'DELETE',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}`, 'x-forwarded-for': ip },
      body: JSON.stringify({ password }),
    });
  }

  async function createUser(role, email, qrCode) {
    return User.create({
      name: `Integration ${role}`,
      email,
      password: await bcrypt.hash('Integration-password-123', 4),
      role,
      qrCode,
      qrStatus: 'active',
      visitorStatus: 'available',
    });
  }

  async function createConversation(id, host, protocolVersion) {
    return AnonymousConversation.create({
      _id: id,
      hostId: host._id,
      protocolVersion,
      guestName: 'Visita de prueba',
      qrCode: host.qrCode || `qr-${String(host._id).slice(-8)}`,
      actionType: 'message',
      status: 'pending',
      messageCount: 0,
      expireAt: new Date(Date.now() + 10 * 60 * 1000),
      timeoutAt: new Date(Date.now() + 10 * 60 * 1000),
    });
  }

  let serverAddress = '';
  try {
    await mongoose.connect(testUri, { serverSelectionTimeoutMS: 5000 });
    const hello = await mongoose.connection.db.admin().command({ hello: 1 });
    assert.ok(hello.setName, 'Integration MongoDB must be configured as a replica set for transaction tests.');
    await mongoose.connection.dropDatabase();

    server = serverModule.server;
    io = getIO();
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    serverAddress = `http://127.0.0.1:${server.address().port}`;

    await t.test('health check reports MongoDB readiness without exposing internals', async () => {
      const healthy = await fetch(`${serverAddress}/health`);
      assert.equal(healthy.status, 200);
      assert.deepEqual(await healthy.json(), { status: 'ok' });

      const db = mongoose.connection.db;
      const originalCommand = db.command;
      db.command = async function command(commandDocument, ...args) {
        if (commandDocument?.ping === 1) throw new Error('private MongoDB diagnostic');
        return originalCommand.call(this, commandDocument, ...args);
      };
      try {
        const unhealthy = await fetch(`${serverAddress}/health`);
        assert.equal(unhealthy.status, 503);
        assert.deepEqual(await unhealthy.json(), { status: 'unavailable' });
      } finally {
        db.command = originalCommand;
      }
    });

    await t.test('public application version endpoint is available before login and starts non-blocking', async () => {
      const response = await fetch(`${serverAddress}/api/app/version`);
      assert.equal(response.status, 200);
      const body = await response.json();
      assert.equal(body.android.minimumVersion, '0.0.0');
      assert.equal(body.ios.minimumVersion, '0.0.0');
      assert.equal(body.maintenance.enabled, false);
      assert.equal(Object.hasOwn(body, 'updatedBy'), false);
      assert.equal(Object.hasOwn(body, '_id'), false);
    });

    const resident = await createUser('host', 'resident-v2@example.test', 'qr-v2-000001');
    const otherResident = await createUser('host', 'resident-other@example.test', 'qr-v2-000002');
    const v2Conversation = await createConversation('call-v2-owned', resident, 2);
    const otherV2Conversation = await createConversation('call-v2-other', otherResident, 2);
    const v1Conversation = await createConversation('call-v1-legacy', resident, 1);
    await AnonymousMessage.create({ conversationId: v2Conversation._id, sender: 'guest', senderName: 'Visita', text: 'Mensaje V2' });

    await t.test('application version changes are restricted to admins, validated and audited', async () => {
      const noAuth = await fetch(`${serverAddress}/api/admin/app/version`);
      assert.equal(noAuth.status, 401);

      const residentToken = makeUserToken(resident);
      const forbidden = await fetch(`${serverAddress}/api/admin/app/version`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${residentToken}` },
        body: JSON.stringify({ maintenance: { enabled: true } }),
      });
      assert.equal(forbidden.status, 403);

      const admin = await createUser('admin', 'version-admin@example.test', 'qr-version-admin');
      const adminToken = makeUserToken(admin);
      const invalid = await fetch(`${serverAddress}/api/admin/app/version`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({ android: { minimumVersion: '2.0.0', latestVersion: '1.0.3' } }),
      });
      assert.equal(invalid.status, 400);

      const missingConfirmation = await fetch(`${serverAddress}/api/admin/app/version`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({ maintenance: { enabled: true } }),
      });
      assert.equal(missingConfirmation.status, 409);

      const updated = await fetch(`${serverAddress}/api/admin/app/version`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({
          android: { latestVersion: '1.0.3', latestBuild: 8, updateMessage: 'Actualización disponible.' },
          maintenance: { title: 'Mantenimiento', message: 'Volvé pronto.' },
        }),
      });
      assert.equal(updated.status, 200);
      const adminBody = await updated.json();
      assert.equal(adminBody.android.latestVersion, '1.0.3');
      assert.equal(adminBody.android.latestBuild, 8);
      assert.equal(adminBody.updatedBy.id, String(admin._id));
      assert.equal(adminBody.updatedBy.email, admin.email);

      const publicConfig = await fetch(`${serverAddress}/api/app/version`).then((response) => response.json());
      assert.equal(publicConfig.android.latestVersion, '1.0.3');
      assert.equal(publicConfig.maintenance.title, 'Mantenimiento');
      assert.equal(Object.hasOwn(publicConfig, 'updatedBy'), false);
      const AuditLog = require('../models/AuditLog');
      assert.equal(await AuditLog.countDocuments({ eventType: 'mobile_app_version_config_updated', status: 'allowed' }), 1);
    });

    await t.test('Socket.IO authentication, ownership, reconnect, expiry and legacy isolation', async () => {
      await assert.rejects(connectSocket({ protocolVersion: 2, token: 'invalid-token' }));
      const residentSocket = await connectSocket({ protocolVersion: 2, token: makeUserToken(resident) });
      assert.equal((await emitAck(residentSocket, CHAT_EVENTS.JOIN, { conversationId: v2Conversation._id })).ok, true);
      assert.deepEqual(await emitAck(residentSocket, CHAT_EVENTS.JOIN, { conversationId: otherV2Conversation._id }), { ok: false, error: 'not_authorized' });

      const v1Socket = await connectSocket({});
      assert.deepEqual(await emitAck(v1Socket, CHAT_EVENTS.JOIN, { conversationId: v2Conversation._id }), { ok: false, error: 'not_authorized' });
      assert.equal((await emitAck(v1Socket, CHAT_EVENTS.JOIN, { conversationId: v1Conversation._id })).ok, true);
      const forgedV1Message = await emitAck(v1Socket, CHAT_EVENTS.MESSAGE_SEND, { conversationId: v2Conversation._id, sender: 'host', text: 'No debe modificarse' });
      assert.equal(forgedV1Message.ok, false);
      const v2Message = await AnonymousMessage.findOne({ conversationId: v2Conversation._id }).lean();
      const forgedV1Status = await emitAck(v1Socket, CHAT_EVENTS.MESSAGE_READ, { conversationId: v2Conversation._id, messageId: String(v2Message._id) });
      assert.equal(forgedV1Status.ok, false);
      assert.equal((await AnonymousMessage.findById(v2Message._id).lean()).deliveryStatus, 'sent');
      assert.equal(await AnonymousMessage.countDocuments({ conversationId: v2Conversation._id }), 1);

      const guestSocket = await connectSocket({ protocolVersion: 2, token: makeGuestToken(v2Conversation, resident) });
      assert.equal((await emitAck(guestSocket, CHAT_EVENTS.JOIN, { conversationId: otherV2Conversation._id })).conversationId, v2Conversation._id);
      guestSocket.close();

      residentSocket.close();
      const reconnect = await connectSocket({ protocolVersion: 2, token: makeUserToken(resident) });
      assert.equal(reconnect.connected, true);
      await resident.updateOne({ $inc: { tokenVersion: 1 } });
      const revokedDisconnect = new Promise((resolve) => reconnect.once('disconnect', resolve));
      await assert.rejects(emitAck(reconnect, CHAT_EVENTS.JOIN, { conversationId: v2Conversation._id }), /disconnected/i);
      await revokedDisconnect;
      await assert.rejects(connectSocket({ protocolVersion: 2, token: makeUserToken(resident) }));

      const shortToken = jwt.sign({ id: String(resident._id), ver: 1 }, secret, { expiresIn: '2s' });
      const expiringSocket = await connectSocket({ protocolVersion: 2, token: shortToken });
      await new Promise((resolve) => expiringSocket.once('disconnect', resolve));
    });

    await t.test('QR invalidation rejects new and active scoped guest access', async () => {
      const guestSocket = await connectSocket({ protocolVersion: 2, token: makeGuestToken(v2Conversation, resident) });
      await resident.updateOne({ $set: { qrStatus: 'blocked' }, $unset: { qrCode: 1 } });
      const result = await emitAck(guestSocket, CHAT_EVENTS.JOIN, { conversationId: v2Conversation._id });
      assert.deepEqual(result, { ok: false, error: 'not_authorized' });
      await assert.rejects(connectSocket({ protocolVersion: 2, token: makeGuestToken(v2Conversation, resident) }));
      guestSocket.close();
    });

    await t.test('in-app deletion endpoint accepts every personal account role', async () => {
      for (const [index, role] of ['host', 'admin', 'plate_manager', 'technician'].entries()) {
        const user = await createUser(role, `role-${role}-delete@example.test`, `qr-role-${role}-0001`);
        const response = await deleteRequest(makeUserToken(user), 'Integration-password-123', `192.0.2.${70 + index}`);
        assert.equal(response.status, 200, `${role} should be allowed to delete its personal account`);
        assert.equal(await User.findById(user._id), null, `${role} account should be deleted`);
      }
    });

    await t.test('external deletion OTP is generic, one-time and removes only the requested personal account data', async () => {
      const technician = await createUser('technician', 'tech-delete@example.test', 'qr-tech-00001');
      const reportOwner = await createUser('host', 'report-owner@example.test', 'qr-owner-00001');
      const technicianConversation = await createConversation('call-tech-delete', technician, 2);
      const ownerConversation = await createConversation('call-owner-keep', reportOwner, 2);
      await AnonymousMessage.create({ conversationId: technicianConversation._id, sender: 'guest', senderName: 'Visita', text: 'Eliminar' });
      await AnonymousMessage.create({ conversationId: ownerConversation._id, sender: 'guest', senderName: 'Visita', text: 'Conservar' });
      await PushToken.create({ token: 'synthetic-push-owned', user: technician._id, platform: 'ios' });
      await PushToken.create({ token: 'synthetic-push-other', user: reportOwner._id, platform: 'ios' });
      const report = await QrPlateReport.create({ user: technician._id, assignedTechnician: technician._id, asset: 'plate', type: 'replacement', note: 'Dato privado', shippingAddress: 'Dirección de prueba', contactPhone: '111111' });

      const requestResponse = await postJson('/auth/account-deletion/request', { email: technician.email }, '192.0.2.20');
      const requestBody = await requestResponse.json();
      const unknownResponse = await postJson('/auth/account-deletion/request', { email: 'missing@example.test' }, '192.0.2.21');
      assert.equal(requestResponse.status, 200);
      assert.equal(unknownResponse.status, requestResponse.status);
      assert.deepEqual(await unknownResponse.json(), requestBody);
      const code = sentCodes.get(technician.email);
      assert.match(code, /^\d{6}$/);

      const sameIpStatuses = [];
      for (let index = 0; index < 6; index += 1) {
        const limited = await postJson('/auth/account-deletion/request', { email: `rate-limit-${index}@example.test` }, '192.0.2.60');
        sameIpStatuses.push(limited.status);
      }
      assert.deepEqual(sameIpStatuses, [200, 200, 200, 200, 200, 429]);

      const mailFailureUser = await createUser('admin', 'mail-failure@example.test', 'qr-mail-failure');
      failedEmailRecipients.add(mailFailureUser.email);
      const mailFailure = await postJson('/auth/account-deletion/request', { email: mailFailureUser.email }, '192.0.2.27');
      assert.equal(mailFailure.status, 200);
      assert.deepEqual(await mailFailure.json(), requestBody);

      const badCode = await postJson('/auth/account-deletion/confirm', { email: technician.email, code: '000000' }, '192.0.2.22');
      if (code !== '000000') assert.equal(badCode.status, 400);
      const confirm = await postJson('/auth/account-deletion/confirm', { email: technician.email, code }, '192.0.2.23');
      assert.equal(confirm.status, 200);
      assert.equal(await User.findById(technician._id), null);
      assert.equal(await AnonymousConversation.findById(technicianConversation._id), null);
      assert.equal(await AnonymousMessage.countDocuments({ conversationId: technicianConversation._id }), 0);
      assert.equal(await PushToken.countDocuments({ user: technician._id }), 0);
      const anonymized = await QrPlateReport.findById(report._id).lean();
      assert.equal(anonymized.user, null);
      assert.equal(anonymized.note, null);
      assert.equal(anonymized.assignedTechnician, null);
      assert.equal(await User.findById(reportOwner._id).lean().then(Boolean), true);
      assert.equal(await AnonymousConversation.findById(ownerConversation._id).lean().then(Boolean), true);
      assert.equal(await PushToken.countDocuments({ user: reportOwner._id }), 1);
      const reuse = await postJson('/auth/account-deletion/confirm', { email: technician.email, code }, '192.0.2.24');
      assert.equal(reuse.status, 400);

      const expiredUser = await createUser('admin', 'expired-code@example.test', 'qr-expired-0001');
      await User.updateOne({ _id: expiredUser._id }, { $set: { accountDeletionOtpHash: 'a'.repeat(64), accountDeletionOtpExpiresAt: new Date(Date.now() - 1000), accountDeletionOtpAttempts: 0 } });
      const expired = await postJson('/auth/account-deletion/confirm', { email: expiredUser.email, code: '111111' }, '192.0.2.25');
      assert.equal(expired.status, 400);
      assert.equal(await User.findById(expiredUser._id).lean().then(Boolean), true);

      const lockedUser = await createUser('plate_manager', 'locked-code@example.test', 'qr-locked-0001');
      await postJson('/auth/account-deletion/request', { email: lockedUser.email }, '192.0.2.26');
      const issued = sentCodes.get(lockedUser.email);
      const wrongCode = issued === '000000' ? '000001' : '000000';
      for (let attempt = 0; attempt < 5; attempt += 1) {
        const wrong = await postJson('/auth/account-deletion/confirm', { email: lockedUser.email, code: wrongCode }, `192.0.2.${40 + attempt}`);
        assert.equal(wrong.status, 400);
      }
      const locked = await postJson('/auth/account-deletion/confirm', { email: lockedUser.email, code: wrongCode }, '192.0.2.46');
      assert.equal(locked.status, 429);
      assert.equal((await User.findById(lockedUser._id).lean()).accountDeletionOtpHash, null);
    });

    await t.test('in-app deletion resumes after a partial transaction failure and is idempotent', async () => {
      const admin = await createUser('admin', 'admin-delete@example.test', 'qr-admin-00001');
      const survivor = await createUser('host', 'survivor@example.test', 'qr-survivor-01');
      const targetConversation = await createConversation('call-admin-delete', admin, 2);
      const survivorConversation = await createConversation('call-survivor-keep', survivor, 2);
      await AnonymousMessage.create({ conversationId: targetConversation._id, sender: 'guest', senderName: 'Visita', text: 'Eliminar' });
      await AnonymousMessage.create({ conversationId: survivorConversation._id, sender: 'guest', senderName: 'Visita', text: 'Conservar' });
      await PushToken.create({ token: 'synthetic-push-admin', user: admin._id, platform: 'android' });

      const token = makeUserToken(admin);
      const originalDeleteMany = AnonymousConversation.deleteMany;
      let failOnce = true;
      AnonymousConversation.deleteMany = function (...args) {
        if (failOnce) { failOnce = false; return Promise.reject(new Error('injected integration failure')); }
        return originalDeleteMany.apply(this, args);
      };
      try {
        const failed = await deleteRequest(token, 'Integration-password-123', '192.0.2.30');
        assert.equal(failed.status, 503);
        const pending = await User.findById(admin._id).lean();
        assert.ok(pending.deletionRequestedAt);
        assert.equal(pending.qrCode, undefined);
        assert.ok(await AnonymousConversation.findById(targetConversation._id).lean(), 'conversation deletion must roll back');
        assert.equal(await AnonymousMessage.countDocuments({ conversationId: targetConversation._id }), 1, 'message deletion must roll back');
        assert.equal(await PushToken.countDocuments({ user: admin._id }), 1, 'push token deletion must roll back');
      } finally {
        AnonymousConversation.deleteMany = originalDeleteMany;
      }

      const retry = await deleteRequest(token, 'Integration-password-123', '192.0.2.31');
      assert.equal(retry.status, 200);
      assert.equal(await User.findById(admin._id), null);
      assert.equal(await AnonymousConversation.findById(targetConversation._id), null);
      assert.equal(await AnonymousMessage.countDocuments({ conversationId: targetConversation._id }), 0);
      assert.equal(await PushToken.countDocuments({ user: admin._id }), 0);
      assert.equal(await User.findById(survivor._id).lean().then(Boolean), true);
      assert.equal(await AnonymousConversation.findById(survivorConversation._id).lean().then(Boolean), true);
      assert.equal(await AnonymousMessage.countDocuments({ conversationId: survivorConversation._id }), 1);

      const concurrentAdmin = await createUser('plate_manager', 'concurrent-delete@example.test', 'qr-pm-000001');
      const concurrentConversation = await createConversation('call-concurrent-delete', concurrentAdmin, 2);
      const concurrentToken = makeUserToken(concurrentAdmin);
      const results = await Promise.all([
        deleteRequest(concurrentToken, 'Integration-password-123', '192.0.2.32'),
        deleteRequest(concurrentToken, 'Integration-password-123', '192.0.2.33'),
      ]);
      assert.ok(results.every((response) => [200, 401, 503].includes(response.status)));
      assert.equal(await User.findById(concurrentAdmin._id), null);
      assert.equal(await AnonymousConversation.findById(concurrentConversation._id), null);
    });
  } finally {
    for (const client of clients) client.close();
    if (io) await new Promise((resolve) => io.close(resolve));
    if (server?.listening) await new Promise((resolve) => server.close(resolve));
    emailService.sendAccountDeletionCodeEmail = originalEmailSender;
    pushService.dispatchNotification = originalPushDispatch;
    if (mongoose.connection.readyState === 1) {
      await SecurityBan.deleteMany({});
      await mongoose.connection.dropDatabase();
    }
    await mongoose.disconnect();
  }
});
