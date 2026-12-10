const PLATFORM_DEFAULTS = Object.freeze({
  android: Object.freeze({
    minimumVersion: '0.0.0', latestVersion: '0.0.0', minimumBuild: 0, latestBuild: 0,
    storeUrl: 'https://play.google.com/store/apps/details?id=com.albieroseguridad.porteroqr', updateMessage: '',
  }),
  ios: Object.freeze({
    minimumVersion: '0.0.0', latestVersion: '0.0.0', minimumBuild: 0, latestBuild: 0,
    storeUrl: 'https://apps.apple.com/app/id6820197095', updateMessage: '',
  }),
});

const DEFAULT_CONFIG = Object.freeze({
  android: PLATFORM_DEFAULTS.android,
  ios: PLATFORM_DEFAULTS.ios,
  maintenance: Object.freeze({
    enabled: false,
    title: 'Estamos realizando tareas de mantenimiento',
    message: 'Volvé a intentarlo en unos minutos.',
  }),
});

function parseVersion(value) {
  if (typeof value !== 'string' || !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(value)) return null;
  const parts = value.split('.').map(Number);
  if (parts.some((part) => !Number.isSafeInteger(part))) return null;
  return parts;
}

function compareVersions(left, right) {
  const a = Array.isArray(left) ? left : parseVersion(left);
  const b = Array.isArray(right) ? right : parseVersion(right);
  if (!a || !b) throw new TypeError('Las versiones deben usar el formato semántico X.Y.Z.');
  for (let index = 0; index < 3; index += 1) {
    if (a[index] !== b[index]) return a[index] < b[index] ? -1 : 1;
  }
  return 0;
}

function validatePlatformConfig(value, platform) {
  const min = parseVersion(value.minimumVersion);
  const latest = parseVersion(value.latestVersion);
  if (!min || !latest) throw new TypeError(`${platform}: las versiones deben usar el formato X.Y.Z.`);
  if (!Number.isSafeInteger(value.minimumBuild) || value.minimumBuild < 0
      || !Number.isSafeInteger(value.latestBuild) || value.latestBuild < 0) {
    throw new TypeError(`${platform}: los builds deben ser enteros no negativos.`);
  }
  const versionOrder = compareVersions(min, latest);
  if (versionOrder > 0 || value.minimumBuild > value.latestBuild) {
    throw new TypeError(`${platform}: la versión/build mínima no puede superar la última disponible.`);
  }
  const url = new URL(value.storeUrl);
  if (platform === 'android') {
    if (url.protocol !== 'https:' || url.hostname !== 'play.google.com'
        || url.pathname !== '/store/apps/details'
        || url.searchParams.get('id') !== 'com.albieroseguridad.porteroqr'
        || [...url.searchParams.keys()].some((key) => key !== 'id')) {
      throw new TypeError('La URL Android debe ser la ficha oficial de Albiero Video Portero en Google Play.');
    }
  } else if (url.protocol !== 'https:' || url.hostname !== 'apps.apple.com'
      || url.pathname !== '/app/id6820197095' || url.search || url.hash) {
    throw new TypeError('La URL iOS debe ser la ficha oficial de Albiero Video Portero en App Store.');
  }
  if (typeof value.updateMessage !== 'string' || value.updateMessage.length > 500) {
    throw new TypeError(`${platform}: el mensaje de actualización no puede superar 500 caracteres.`);
  }
}

function validateConfig(config) {
  validatePlatformConfig(config.android, 'android');
  validatePlatformConfig(config.ios, 'ios');
  if (typeof config.maintenance.enabled !== 'boolean') throw new TypeError('maintenance.enabled debe ser booleano.');
  if (typeof config.maintenance.title !== 'string' || !config.maintenance.title.trim() || config.maintenance.title.length > 120) {
    throw new TypeError('El título de mantenimiento es obligatorio y no puede superar 120 caracteres.');
  }
  if (typeof config.maintenance.message !== 'string' || !config.maintenance.message.trim() || config.maintenance.message.length > 1000) {
    throw new TypeError('El mensaje de mantenimiento es obligatorio y no puede superar 1000 caracteres.');
  }
}

function toPublicConfig(config) {
  const source = config?.toObject ? config.toObject() : config || DEFAULT_CONFIG;
  return {
    android: { ...DEFAULT_CONFIG.android, ...(source.android || {}) },
    ios: { ...DEFAULT_CONFIG.ios, ...(source.ios || {}) },
    maintenance: { ...DEFAULT_CONFIG.maintenance, ...(source.maintenance || {}) },
    updatedAt: source.updatedAt || null,
  };
}

function toAdminConfig(config) {
  const publicConfig = toPublicConfig(config);
  const updatedBy = config?.updatedBy;
  return {
    ...publicConfig,
    updatedBy: updatedBy
      ? {
          id: String(updatedBy._id || updatedBy),
          name: updatedBy.name || null,
          email: updatedBy.email || null,
        }
      : null,
  };
}

function requiresExplicitConfirmation(current, next) {
  if (!current.maintenance.enabled && next.maintenance.enabled) return true;
  for (const platform of ['android', 'ios']) {
    const versionIncreased = compareVersions(next[platform].minimumVersion, current[platform].minimumVersion) > 0;
    const buildIncreased = next[platform].minimumVersion === current[platform].minimumVersion
      && next[platform].minimumBuild > current[platform].minimumBuild;
    if (versionIncreased || buildIncreased) return true;
  }
  return false;
}

function applyConfigPatch(current, patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new TypeError('El cuerpo debe ser un objeto.');
  const allowedTopLevel = new Set(['android', 'ios', 'maintenance', 'confirmRiskyChange']);
  if (!Object.keys(patch).some((key) => key !== 'confirmRiskyChange')
      || Object.keys(patch).some((key) => !allowedTopLevel.has(key))) {
    throw new TypeError('La configuración contiene campos no permitidos.');
  }
  const next = structuredClone(toPublicConfig(current));
  for (const platform of ['android', 'ios']) {
    if (!Object.prototype.hasOwnProperty.call(patch, platform)) continue;
    const update = patch[platform];
    const allowed = new Set(['minimumVersion', 'latestVersion', 'minimumBuild', 'latestBuild', 'storeUrl', 'updateMessage']);
    if (!update || typeof update !== 'object' || Array.isArray(update)
        || Object.keys(update).some((key) => !allowed.has(key))) {
      throw new TypeError(`${platform}: contiene campos no permitidos.`);
    }
    next[platform] = { ...next[platform], ...update };
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'maintenance')) {
    const update = patch.maintenance;
    const allowed = new Set(['enabled', 'title', 'message']);
    if (!update || typeof update !== 'object' || Array.isArray(update)
        || Object.keys(update).some((key) => !allowed.has(key))) {
      throw new TypeError('maintenance: contiene campos no permitidos.');
    }
    next.maintenance = { ...next.maintenance, ...update };
  }
  validateConfig(next);
  return next;
}

module.exports = {
  DEFAULT_CONFIG,
  parseVersion,
  compareVersions,
  validateConfig,
  toPublicConfig,
  toAdminConfig,
  applyConfigPatch,
  requiresExplicitConfirmation,
};
