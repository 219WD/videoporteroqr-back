const { URL } = require('node:url');
require('dotenv').config();

function assertStagingSeedTarget(env = process.env) {
  if (env.PORTEROQR_ENVIRONMENT !== 'staging') {
    throw new Error('PORTEROQR_ENVIRONMENT must be staging.');
  }
  if (!env.MONGO_URI) throw new Error('MONGO_URI is required.');
  if (!env.STAGING_SEED_PASSWORD || env.STAGING_SEED_PASSWORD.length < 20) {
    throw new Error('STAGING_SEED_PASSWORD must contain at least 20 characters.');
  }

  let mongoUrl;
  try {
    mongoUrl = new URL(env.MONGO_URI);
  } catch {
    throw new Error('MONGO_URI must be a valid MongoDB URI.');
  }
  const databaseName = decodeURIComponent(mongoUrl.pathname.replace(/^\//, '').split('/')[0] || '');
  if (!['mongodb:', 'mongodb+srv:'].includes(mongoUrl.protocol)
    || !mongoUrl.hostname.toLowerCase().includes('staging')
    || !/_staging$/i.test(databaseName)
    || /prod/i.test(databaseName)) {
    throw new Error('Seed target must be a staging MongoDB host and database ending in _staging.');
  }
  return { databaseName };
}

async function seedStaging() {
  const target = assertStagingSeedTarget();
  const { MONGO_URI } = require('../config/env');
  const mongoose = require('mongoose');
  const bcrypt = require('bcryptjs');
  const User = require('../models/User');
  const QrPlateReport = require('../models/QrPlateReport');
  const AnonymousConversation = require('../models/AnonymousConversation');
  const AnonymousMessage = require('../models/AnonymousMessage');

  try {
    await mongoose.connect(MONGO_URI, { serverSelectionTimeoutMS: 10000 });
    if (mongoose.connection.db.databaseName !== target.databaseName) {
      throw new Error('Connected database does not match the staging database name.');
    }

    const password = await bcrypt.hash(process.env.STAGING_SEED_PASSWORD, 12);
    const fixtureSpecs = [
      { key: 'host', role: 'host', name: 'Residente Ficticio', email: 'resident@staging.example.test', qrCode: 'PORTEROQR-STAGING-QR-0001', qrStatus: 'active' },
      { key: 'admin', role: 'admin', name: 'Administradora Ficticia', email: 'admin@staging.example.test' },
      { key: 'plateManager', role: 'plate_manager', name: 'Gestora de Placas Ficticia', email: 'plates@staging.example.test' },
      { key: 'technician', role: 'technician', name: 'Técnico Ficticio', email: 'technician@staging.example.test' },
    ];
    const users = {};
    for (const fixture of fixtureSpecs) {
      const values = {
        name: fixture.name,
        email: fixture.email,
        password,
        role: fixture.role,
        emailVerified: true,
        ...(fixture.qrCode ? { qrCode: fixture.qrCode, qrStatus: fixture.qrStatus } : {}),
      };
      users[fixture.key] = await User.findOneAndUpdate(
        { email: fixture.email },
        { $setOnInsert: values },
        { upsert: true, new: true, setDefaultsOnInsert: true },
      );
    }

    await QrPlateReport.findOneAndUpdate(
      { user: users.host._id, note: 'PorteroQR staging seed fixture' },
      {
        $setOnInsert: {
          user: users.host._id,
          asset: 'plate',
          type: 'replacement',
          status: 'in_review',
          note: 'PorteroQR staging seed fixture',
          assignedTechnician: users.technician._id,
          technicianAssignedAt: new Date(),
          statusHistory: [{ status: 'in_review', changedAt: new Date() }],
        },
      },
      { upsert: true, new: true, setDefaultsOnInsert: true },
    );

    const conversation = await AnonymousConversation.findOneAndUpdate(
      { _id: 'porteroqr-staging-v2-fixture' },
      {
        $setOnInsert: {
          _id: 'porteroqr-staging-v2-fixture',
          hostId: users.host._id,
          protocolVersion: 2,
          guestName: 'Visitante Ficticio',
          qrCode: 'PORTEROQR-STAGING-QR-0001',
          actionType: 'message',
          status: 'pending',
          messageCount: 1,
          lastMessageAt: new Date(),
          lastMessageText: 'Mensaje de prueba sintético.',
          lastMessageSender: 'guest',
          expireAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
          timeoutAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
        },
      },
      { upsert: true, new: true, setDefaultsOnInsert: true },
    );
    await AnonymousMessage.findOneAndUpdate(
      { conversationId: conversation._id, text: 'Mensaje de prueba sintético.' },
      {
        $setOnInsert: {
          conversationId: conversation._id,
          sender: 'guest',
          senderName: 'Visitante Ficticio',
          text: 'Mensaje de prueba sintético.',
          deliveryStatus: 'sent',
        },
      },
      { upsert: true, new: true, setDefaultsOnInsert: true },
    );

    console.log(`Staging fixtures ready: ${fixtureSpecs.length} synthetic roles, one QR, one V2 conversation, one message, database=${target.databaseName}.`);
  } finally {
    await mongoose.disconnect();
  }
}

if (require.main === module) {
  seedStaging().catch(() => {
    console.error('Staging seed stopped. No seed details or connection data were logged.');
    process.exitCode = 1;
  });
}

module.exports = { assertStagingSeedTarget, seedStaging };
