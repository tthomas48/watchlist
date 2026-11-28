const debug = require('debug')('watchlist:receivers');
const ReceiverFactory = require('../../receiver/factory');

/**
 * Per-account receiver sets. Receivers hold connection state (e.g. the ADB
 * client), and Settings is per-tenant, so each account gets its own
 * ReceiverFactory instance, initialized lazily from that tenant's Settings
 * row.
 */
class ReceiverRegistry {
  /**
   * @param {new () => import('../../receiver/factory')} [FactoryClass]
   */
  constructor(FactoryClass = ReceiverFactory) {
    this.FactoryClass = FactoryClass;
    /** @type {Map<number, { factory: object, initialized: boolean }>} */
    this.byAccount = new Map();
  }

  /**
   * @param {number|string} accountId
   * @param {object} models tenant models (for the Settings row on first use)
   */
  async forAccount(accountId, models) {
    const key = Number(accountId);
    let entry = this.byAccount.get(key);
    if (!entry) {
      entry = { factory: new this.FactoryClass(), initialized: false };
      this.byAccount.set(key, entry);
      debug(`created receiver set for account ${key}`);
    }
    if (!entry.initialized && models) {
      const settings = await models.Settings.findOne();
      await entry.factory.init(settings);
      entry.initialized = true;
    }
    return entry.factory;
  }

  /**
   * Push new Settings to an account's receivers (settings save / reconnect).
   */
  async updateForAccount(accountId, models, settings) {
    const factory = await this.forAccount(accountId, models);
    await factory.update(settings);
    return factory;
  }
}

let singleton = null;

/**
 * Process-wide registry (server boot; tests can construct their own).
 * @returns {ReceiverRegistry}
 */
function receiverRegistry() {
  if (!singleton) {
    singleton = new ReceiverRegistry();
  }
  return singleton;
}

module.exports = {
  ReceiverRegistry,
  receiverRegistry,
};
