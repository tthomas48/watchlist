/**
 * Non-secret feature flags for UI / automation (env-only, v1 — plus the
 * phase-3 Trakt app-account flag, which reads AppConfig).
 */

const { isTraktAppConfigured } = require('./trakt_app_client');

function isStreamingEnabled() {
  return Boolean((process.env.RAPIDAPI_KEY || '').trim());
}

async function getCapabilities() {
  return {
    streamingEnabled: isStreamingEnabled(),
    // Phase 3: search works with TRAKT_CLIENT_ID alone; images/trailers
    // degrade gracefully when the app account is not set up.
    traktAppConfigured: await isTraktAppConfigured(),
  };
}

module.exports = {
  getCapabilities,
  isStreamingEnabled,
  isTraktAppConfigured,
};
