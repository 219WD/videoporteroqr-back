const mongoose = require('mongoose');

const SystemBootstrapStateSchema = new mongoose.Schema({
  _id: { type: String, required: true },
  status: { type: String, enum: ['existing-admin-preserved', 'initial-admin-created'], required: true },
  createdAt: { type: Date, default: Date.now },
}, {
  collection: 'systembootstrapstates',
  versionKey: false,
});

module.exports = mongoose.models.SystemBootstrapState
  || mongoose.model('SystemBootstrapState', SystemBootstrapStateSchema);
