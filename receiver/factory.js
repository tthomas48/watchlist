const debug = require('debug')('watchlist:receiver:factory');
const GoogleTV = require('./googletv');
const Redirect = require('./redirect');
const ProviderFactory = require('./providers/factory');

/**
 * One receiver set (device / redirect) per instance. The per-account
 * registry (api/receivers/registry.js) instantiates one per tenant.
 * `device-googletv` returns Android intent params for a native app to launch;
 * browser/default uses redirect (the web client opens the URL itself).
 */
class ReceiverFactory {
  constructor() {
    this.receivers = {
      googletv: new GoogleTV(),
      redirect: new Redirect(),
    };
  }

  async init(settings) {
    const tasks = [];
    Object.keys(this.receivers).forEach((key) => {
      tasks.push(this.receivers[key].init(settings));
    });
    return Promise.all(tasks);
  }

  async updateReceiver(settings, key) {
    try {
      debug(`Running update for ${key}`);
      await this.receivers[key].disconnect();
      await this.receivers[key].init(settings);
    } catch (e) {
      debug(e);
    }
  }

  async update(settings) {
    const tasks = [];
    Object.keys(this.receivers).forEach((key) => {
      tasks.push(this.updateReceiver(settings, key));
    });
    return Promise.all(tasks);
  }

  getReceiver(name) {
    switch (name) {
      case 'device-googletv':
        return this.receivers.googletv;
      case 'browser':
      default:
        return this.receivers.redirect;
    }
  }

  getStreamingUrl(homepageUrl) {
    return ProviderFactory.getStreamingUrl(homepageUrl);
  }
}
module.exports = ReceiverFactory;
