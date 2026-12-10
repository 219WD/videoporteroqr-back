const mongoose = require('mongoose');
const { MONGO_URI } = require('./env');
const { seedAdminUser } = require('../scripts/seedAdmin');

let connectionPromise = null;

async function ensureDatabase() {
  if (connectionPromise) return connectionPromise;
  if (mongoose.connection.readyState === 1) return mongoose.connection;

  connectionPromise = (async () => {
    if (mongoose.connection.readyState !== 1) await mongoose.connect(MONGO_URI);
    await seedAdminUser();
    return mongoose.connection;
  })();

  try {
    return await connectionPromise;
  } finally {
    connectionPromise = null;
  }
}

module.exports = { ensureDatabase };
