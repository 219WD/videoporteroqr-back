const test = require('node:test');
const assert = require('node:assert/strict');
const { createAdminSeeder, BOOTSTRAP_STATE_ID } = require('../scripts/seedAdmin');

function createHarness({ enabled = false, users = [], marker = null } = {}) {
  const state = { users, marker, hashes: 0, logs: [] };
  let transactionQueue = Promise.resolve();

  const bootstrapModel = {
    findById(id) {
      assert.equal(id, BOOTSTRAP_STATE_ID);
      return {
        session() { return this; },
        lean: async () => state.marker ? { ...state.marker } : null,
      };
    },
    updateOne(_filter, update) {
      if (!state.marker) state.marker = { _id: BOOTSTRAP_STATE_ID, ...update.$setOnInsert };
      return Promise.resolve({ acknowledged: true });
    },
    async createCollection() {},
    async create(records) {
      if (state.marker) {
        const error = new Error('duplicate bootstrap marker');
        error.code = 11000;
        throw error;
      }
      state.marker = { ...records[0] };
      return records;
    },
  };

  const userModel = {
    async exists(filter) {
      if (filter.role === 'admin') return state.users.some((user) => user.role === 'admin') ? { _id: 'admin-id' } : null;
      return state.users.some((user) => user.email === filter.email) ? { _id: 'account-id' } : null;
    },
    findOne(filter) {
      const query = {
        select() { return this; },
        session() { return this; },
        lean: async () => {
          const user = filter.role
            ? state.users.find((item) => item.role === filter.role)
            : state.users.find((item) => item.email === filter.email);
          return user ? { _id: user._id || 'existing-user' } : null;
        },
      };
      return query;
    },
    async create(records) {
      state.users.push({ ...records[0], _id: `user-${state.users.length + 1}` });
      return records;
    },
  };

  const database = {
    async startSession() {
      return {
        async withTransaction(callback) {
          const previous = transactionQueue;
          let release;
          transactionQueue = new Promise((resolve) => { release = resolve; });
          await previous;
          try { return await callback(); } finally { release(); }
        },
        async endSession() {},
      };
    },
  };

  const seed = createAdminSeeder({
    userModel,
    bootstrapModel,
    database,
    enabled,
    name: 'Initial Admin',
    email: 'owner@example.test',
    password: 'test-only-password',
    hashPassword: async (value) => { state.hashes += 1; return `hashed:${value}`; },
    logger: { info: (...values) => state.logs.push(values), warn: (...values) => state.logs.push(values) },
  });
  return { seed, state };
}

test('existing global admin is unchanged and a persistent marker prevents future bootstrap', async () => {
  const original = { _id: 'existing-admin', email: 'owner@example.test', name: 'Current Admin', password: 'existing-hash', role: 'admin', emailVerified: true };
  const { seed, state } = createHarness({ enabled: true, users: [original] });
  await seed();
  assert.deepEqual(state.users[0], original);
  assert.equal(state.marker.status, 'existing-admin-preserved');
  assert.equal(state.hashes, 0);

  state.users.length = 0;
  await seed();
  assert.equal(state.users.length, 0, 'a removed admin is not recreated from environment variables');
});

test('bootstrap is explicit and disabled startup creates neither user nor marker', async () => {
  const { seed, state } = createHarness({ enabled: false });
  await seed();
  assert.equal(state.users.length, 0);
  assert.equal(state.marker, null);
  assert.equal(state.hashes, 0);
});

test('explicit bootstrap creates exactly one verified global admin and locks itself', async () => {
  const { seed, state } = createHarness({ enabled: true });
  await seed();
  assert.equal(state.users.length, 1);
  assert.equal(state.users[0].role, 'admin');
  assert.equal(state.users[0].emailVerified, true);
  assert.equal(state.users[0].password, 'hashed:test-only-password');
  assert.equal(state.marker.status, 'initial-admin-created');
  assert.equal(state.logs.flat().some((item) => String(item).includes('test-only-password') || String(item).includes('owner@example.test')), false);

  await seed();
  assert.equal(state.users.length, 1);
  assert.equal(state.hashes, 1);
});

test('bootstrap never promotes a pre-existing non-admin account by email', async () => {
  const existing = { _id: 'resident', email: 'owner@example.test', name: 'Resident', password: 'resident-hash', role: 'host', emailVerified: false };
  const { seed, state } = createHarness({ enabled: true, users: [existing] });
  await assert.rejects(seed(), /already belongs to an existing account/);
  assert.deepEqual(state.users[0], existing);
  assert.equal(state.marker, null);
});

test('concurrent explicit bootstrap attempts create only one admin', async () => {
  const { seed, state } = createHarness({ enabled: true });
  await Promise.all([seed(), seed()]);
  assert.equal(state.users.length, 1);
  assert.equal(state.marker.status, 'initial-admin-created');
});
