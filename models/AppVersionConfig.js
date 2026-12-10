const mongoose = require('mongoose');

const platformSchema = new mongoose.Schema({
  minimumVersion: { type: String, default: '0.0.0', required: true },
  latestVersion: { type: String, default: '0.0.0', required: true },
  minimumBuild: { type: Number, default: 0, min: 0, required: true },
  latestBuild: { type: Number, default: 0, min: 0, required: true },
  storeUrl: { type: String, required: true },
  updateMessage: { type: String, default: '', maxlength: 500 },
}, { _id: false });

const appVersionConfigSchema = new mongoose.Schema({
  _id: { type: String, default: 'mobile-app-version-config' },
  android: {
    type: platformSchema,
    default: () => ({ storeUrl: 'https://play.google.com/store/apps/details?id=com.albieroseguridad.porteroqr' }),
  },
  ios: {
    type: platformSchema,
    default: () => ({ storeUrl: 'https://apps.apple.com/app/id6820197095' }),
  },
  maintenance: {
    enabled: { type: Boolean, default: false },
    title: { type: String, default: 'Estamos realizando tareas de mantenimiento', maxlength: 120 },
    message: { type: String, default: 'Volvé a intentarlo en unos minutos.', maxlength: 1000 },
  },
  updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
}, { timestamps: true, versionKey: false });

module.exports = mongoose.models.AppVersionConfig || mongoose.model('AppVersionConfig', appVersionConfigSchema);
