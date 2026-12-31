/**
 * Configured product name shown in the UI and emails.
 * @returns {string}
 */
function getAppName() {
  const name = String(process.env.APP_NAME || 'Watchlist').trim();
  return name || 'Watchlist';
}

module.exports = { getAppName };
