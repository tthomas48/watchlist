const debug = require('debug')('watchlist:tunnel');

let listener = null;

function ngrokEnabled() {
  return String(process.env.NGROK_ENABLED || '').trim().toLowerCase() === 'true';
}

/**
 * Start an ngrok tunnel forwarding to the local app port.
 * No-op unless NGROK_ENABLED=true.
 *
 * @param {{ port: number|string, bindHost?: string }} opts
 * @returns {Promise<string|null>} public https URL, or null when disabled
 */
async function startNgrokTunnel({ port }) {
  if (!ngrokEnabled()) {
    return null;
  }

  const authtoken = String(process.env.NGROK_AUTHTOKEN || '').trim();
  if (!authtoken) {
    throw new Error('NGROK_ENABLED=true but NGROK_AUTHTOKEN is not set');
  }

  // Lazy require so the devDependency is only needed when enabled.
  // eslint-disable-next-line global-require, import/no-extraneous-dependencies
  const ngrok = require('@ngrok/ngrok');

  const addr = Number(port);
  const opts = {
    addr,
    authtoken,
  };

  const domain = String(process.env.NGROK_DOMAIN || '').trim();
  if (domain) {
    opts.domain = domain;
  }

  listener = await ngrok.forward(opts);
  const url = String(listener.url() || '').replace(/\/$/, '');
  debug(`ngrok tunnel active: ${url} -> http://localhost:${addr}`);
  // eslint-disable-next-line no-console
  console.log(`[tunnel] ngrok forwarding ${url} -> http://localhost:${addr}`);
  return url;
}

/**
 * Stop the active ngrok tunnel, if any.
 * @returns {Promise<void>}
 */
async function stopNgrokTunnel() {
  if (!listener) {
    return;
  }
  const current = listener;
  listener = null;
  try {
    await current.close();
  } catch (e) {
    debug(`ngrok close failed: ${e.message}`);
  }
}

module.exports = {
  ngrokEnabled,
  startNgrokTunnel,
  stopNgrokTunnel,
};
