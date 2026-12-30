const debug = require('debug')('watchlist:receiver:androidtv');
const ProviderFactory = require('./providers/factory');
const { unsupportedStreamingUrlError } = require('./unsupported_streaming_url');

/**
 * Device-launch receiver: resolves a watch URL into Android intent params so a
 * native Google TV / Android app can launch it locally (no server-side ADB).
 */
class GoogleTV {
  async init() {
    // NOOP;
  }

  async disconnect() {
    // NOOP;
  }

  async play(uri) {
    debug(`Getting params for ${uri}`);
    const params = ProviderFactory.getParams(uri);
    if (params == null) {
      throw unsupportedStreamingUrlError(uri);
    }
    params.result = true;
    debug(`Returning params ${JSON.stringify(params)}`);
    return params;
  }
}
module.exports = GoogleTV;
