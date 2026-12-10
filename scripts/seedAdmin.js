const bcrypt = require('bcryptjs');
const mongoose = require('mongoose');
const User = require('../models/User');
const SystemBootstrapState = require('../models/SystemBootstrapState');
const { validateEmail, validateName, validatePassword } = require('../utils/validation');
const { createScopedLogger } = require('../utils/logger');

const BOOTSTRAP_STATE_ID = 'initial-global-admin-v1';
const logger = createScopedLogger('seed:admin');

function duplicateKey(error) {
  return error?.code === 11000 || error?.code === '11000';
}

function createAdminSeeder({
  userModel,
  bootstrapModel,
  database,
  enabled,
  name,
  email,
  password,
  hashPassword = (value) => bcrypt.hash(value, 10),
  logger: seedLogger = logger,
}) {
  async function getState() {
    return bootstrapModel.findById(BOOTSTRAP_STATE_ID).lean();
  }

  async function recordExistingAdmin() {
    await bootstrapModel.updateOne(
      { _id: BOOTSTRAP_STATE_ID },
      { $setOnInsert: { status: 'existing-admin-preserved', createdAt: new Date() } },
      { upsert: true },
    );
  }

  async function createInitialAdminAtomically(account) {
    // Pre-create the collection so its first insert is valid inside a Mongo transaction.
    try {
      await bootstrapModel.createCollection();
    } catch (error) {
      if (error?.code !== 48 && error?.codeName !== 'NamespaceExists') throw error;
    }

    const session = await database.startSession();
    let result = { created: false, preserved: false };
    try {
      await session.withTransaction(async () => {
        result = { created: false, preserved: false };
        const marker = await bootstrapModel.findById(BOOTSTRAP_STATE_ID).session(session).lean();
        if (marker) return;

        const admin = await userModel.findOne({ role: 'admin' }).select('_id').session(session).lean();
        if (admin) {
          await bootstrapModel.create([{
            _id: BOOTSTRAP_STATE_ID,
            status: 'existing-admin-preserved',
          }], { session });
          result = { created: false, preserved: true };
          return;
        }

        const existingAccount = await userModel.findOne({ email: account.email }).select('_id').session(session).lean();
        if (existingAccount) {
          const error = new Error('Admin bootstrap email already belongs to an existing account. Use a new, verified address.');
          error.code = 'ADMIN_BOOTSTRAP_EMAIL_IN_USE';
          throw error;
        }

        await bootstrapModel.create([{
          _id: BOOTSTRAP_STATE_ID,
          status: 'initial-admin-created',
        }], { session });
        await userModel.create([{
          name: account.name,
          email: account.email,
          password: account.passwordHash,
          role: 'admin',
          emailVerified: true,
          emailVerifiedAt: new Date(),
        }], { session });
        result = { created: true, preserved: false };
      });
      return result;
    } finally {
      await session.endSession();
    }
  }

  return async function seedAdminUser() {
    const marker = await getState();
    if (marker) return null;

    const existingAdmin = await userModel.exists({ role: 'admin' });
    if (existingAdmin) {
      try {
        await recordExistingAdmin();
      } catch (error) {
        if (!duplicateKey(error)) throw error;
      }
      seedLogger.info('Existing global admin preserved; initial bootstrap locked.');
      return null;
    }

    if (!enabled) return null;

    const normalizedName = validateName(name);
    const normalizedEmail = validateEmail(email);
    const validPassword = validatePassword(password);
    if (!normalizedName || !normalizedEmail || !validPassword) {
      throw new Error('Explicit admin bootstrap requires a valid name, email and password.');
    }

    const passwordHash = await hashPassword(validPassword);
    try {
      const outcome = await createInitialAdminAtomically({
        name: normalizedName,
        email: normalizedEmail,
        passwordHash,
      });
      if (outcome.created) seedLogger.info('Initial global admin created; bootstrap locked.');
      if (outcome.preserved) seedLogger.info('Existing global admin preserved; initial bootstrap locked.');
      return null;
    } catch (error) {
      if (duplicateKey(error) && await getState()) {
        seedLogger.info('Concurrent initial admin bootstrap already completed.');
        return null;
      }
      throw error;
    }
  };
}

async function seedAdminUser() {
  const {
    ADMIN_BOOTSTRAP_ENABLED,
    ADMIN_EMAIL,
    ADMIN_NAME,
    ADMIN_PASSWORD,
  } = require('../config/env');
  const seed = createAdminSeeder({
    userModel: User,
    bootstrapModel: SystemBootstrapState,
    database: mongoose,
    enabled: ADMIN_BOOTSTRAP_ENABLED,
    name: ADMIN_NAME,
    email: ADMIN_EMAIL,
    password: ADMIN_PASSWORD,
  });
  return seed();
}

module.exports = {
  BOOTSTRAP_STATE_ID,
  createAdminSeeder,
  seedAdminUser,
};
