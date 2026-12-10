const AppVersionConfig = require('../models/AppVersionConfig');
const {
  DEFAULT_CONFIG,
  toPublicConfig,
  toAdminConfig,
  applyConfigPatch,
  requiresExplicitConfirmation,
} = require('../utils/appVersionConfig');
const { logSecurityEvent } = require('../middleware/auditLogger');

async function getPublicConfig(req, res) {
  const config = await AppVersionConfig.findById('mobile-app-version-config').lean();
  return res.json(toPublicConfig(config || DEFAULT_CONFIG));
}

async function getAdminConfig(req, res) {
  const config = await AppVersionConfig.findById('mobile-app-version-config')
    .populate('updatedBy', 'name email')
    .lean();
  return res.json(toAdminConfig(config || DEFAULT_CONFIG));
}

async function patchAdminConfig(req, res) {
  try {
    const existing = await AppVersionConfig.findById('mobile-app-version-config');
    const current = existing || DEFAULT_CONFIG;
    const next = applyConfigPatch(current, req.body);
    if (requiresExplicitConfirmation(current, next) && req.body.confirmRiskyChange !== true) {
      return res.status(409).json({ error: 'La activación de mantenimiento o de una versión mínima requiere confirmación explícita.' });
    }
    const config = existing || new AppVersionConfig({ _id: 'mobile-app-version-config' });
    config.android = next.android;
    config.ios = next.ios;
    config.maintenance = next.maintenance;
    config.updatedBy = req.user._id;
    await config.save();
    await config.populate('updatedBy', 'name email');
    await logSecurityEvent({
      req,
      eventType: 'mobile_app_version_config_updated',
      status: 'allowed',
      metadata: { changedSections: Object.keys(req.body || {}) },
    });
    return res.json(toAdminConfig(config));
  } catch (error) {
    if (error instanceof TypeError || error.name === 'ValidationError' || error.name === 'CastError') {
      return res.status(400).json({ error: error.message || 'Configuración inválida.' });
    }
    throw error;
  }
}

module.exports = { getPublicConfig, getAdminConfig, patchAdminConfig };
