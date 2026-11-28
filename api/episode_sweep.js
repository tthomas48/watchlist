const fs = require('fs');
const path = require('path');
const debug = require('debug')('watchlist:episode-sweep');
const Sentry = require('@sentry/node');
const { createMetaDb } = require('../models/meta');
const { configureMetaDb, metaDb } = require('./meta_db');
const {
  configureTenantManager,
  runPendingMigrations,
  tenantManager,
} = require('./tenants/manager');
const { traktAppClient } = require('./trakt_app_client');
const paths = require('./paths');
const {
  configureEpisodeCheckService,
  checkListEpisodes,
} = require('./episode_check_service');

/**
 * Standalone episode sweep (phase 3 —
 * docs/multitenant/PHASE3_TRAKT_READ_ONLY.md §3).
 *
 * Badge freshness stops being manual-only: this library resolves every
 * control-plane Account through the tenant manager and runs the phase-2
 * `checkListEpisodes` per list — which also carries the streaming
 * maintenance passes (`syncStreamingServiceIds` +
 * `syncStaleStreamingSnapshots`). There is NO in-process timer anywhere:
 * scheduling is external (daily cron / compose, documented in phase 5) and
 * the manual check endpoints remain the no-schedule fallback.
 *
 * The web process may run concurrently with a sweep — the sanctioned
 * multi-process exception in docs/multitenant/OVERVIEW.md — and overlapping
 * episode checks are harmless thanks to the phase-2 unique index on
 * Episodes(watchable_id, season, episode).
 */

const repoRoot = path.resolve(__dirname, '..');
const META_MIGRATIONS_DIR = path.join(repoRoot, 'migrations', 'meta');

// Small concurrent-list cap; the per-list show cap (5) lives inside
// checkListEpisodes.
const CONCURRENT_LISTS = 2;

/**
 * Sweep every account's every list once. Per-account and per-list failures
 * are counted, not thrown — one broken tenant never fails the sweep. All
 * `getSeasons` traffic flows through the app client's 24h meta cache, so a
 * show on two tenants' lists costs one Trakt fetch per sweep.
 *
 * @returns {Promise<{accounts: number, lists: number, checked: number,
 *   newNotifications: number, failures: number}>}
 */
async function runEpisodeSweep() {
  // The sweep owns its client registration: it always runs against the
  // app-level client, in the web process wiring and in the CLI alike.
  configureEpisodeCheckService({ traktClient: traktAppClient() });

  const accounts = await metaDb().models.Account.findAll();

  // Build the (account, list) job list first — one tenant open per account.
  // A tenant that cannot open is a counted failure, never a sweep abort.
  const jobs = [];
  let accountFailures = 0;
  for (let i = 0; i < accounts.length; i += 1) {
    const account = accounts[i];
    let lists = [];
    try {
      // eslint-disable-next-line no-await-in-loop
      const tenant = await tenantManager().forAccount(account.id);
      // eslint-disable-next-line no-await-in-loop
      lists = await tenant.models.List.findAll({ attributes: ['id'] });
    } catch (e) {
      accountFailures += 1;
      debug(`tenant/list open failed account ${account.id}: ${e.message}`);
      Sentry.captureException(e);
    }
    for (let j = 0; j < lists.length; j += 1) {
      jobs.push({ accountId: account.id, listId: lists[j].id });
    }
  }

  const summary = {
    accounts: accounts.length,
    lists: jobs.length,
    checked: 0,
    newNotifications: 0,
    failures: accountFailures,
  };

  let next = 0;
  const runWorker = async () => {
    while (next < jobs.length) {
      const job = jobs[next];
      next += 1;
      try {
        // eslint-disable-next-line no-await-in-loop
        const tenant = await tenantManager().forAccount(job.accountId);
        // eslint-disable-next-line no-await-in-loop
        const out = await checkListEpisodes(tenant.models, job.listId);
        summary.checked += out.checked;
        summary.newNotifications += out.newNotifications;
        summary.failures += out.failures;
      } catch (e) {
        summary.failures += 1;
        debug(`sweep failed account ${job.accountId} list ${job.listId}: ${e.message}`);
        Sentry.captureException(e);
      }
    }
  };
  const workerCount = Math.min(CONCURRENT_LISTS, jobs.length);
  await Promise.all(Array.from({ length: workerCount }, () => runWorker()));

  return summary;
}

/**
 * Cron/compose alerting rule: per-list and per-show failures are counted
 * (never fatal — one broken tenant does not fail a sweep), but a sweep
 * where work existed and NOTHING succeeded is a failure exit so the
 * scheduler alerts on a dead Trakt or a broken app token.
 * @param {{lists: number, checked: number, failures: number}} summary
 * @returns {number} process exit code
 */
function sweepExitCode(summary) {
  if (summary && summary.lists > 0 && summary.checked === 0 && summary.failures > 0) {
    return 1;
  }
  return 0;
}

/**
 * One-shot sweep process: boot the control plane (creating it only when the
 * caller does not inject an existing handle — the CLI owns its process, the
 * web tests inject their fixture), run the sweep, close what we created.
 * Rejects on fatal errors so the CLI can exit non-zero for cron/compose
 * alerting; per-list failures stay inside the summary.
 *
 * @param {{ dataDir?: string, meta?: { sequelize: object, models: object } | null }} [opts]
 */
async function runSweepProcess({ dataDir, meta = null } = {}) {
  const resolvedDataDir = path.resolve(dataDir || paths.dataDir());
  fs.mkdirSync(resolvedDataDir, { recursive: true });

  const createdMeta = meta == null;
  let handle = meta;
  if (createdMeta) {
    handle = createMetaDb({ dataDir: resolvedDataDir });
    configureMetaDb(handle);
  }
  try {
    await runPendingMigrations(handle.sequelize, META_MIGRATIONS_DIR);
    configureTenantManager({ dataDir: resolvedDataDir });

    // Best-effort app token: public endpoints (search/seasons/videos) work
    // with client_id alone, so an unconfigured install still gets badges.
    const tokenOk = await traktAppClient().ensureToken();
    if (!tokenOk) {
      debug('app trakt token not configured — sweeping with client_id only');
    }

    return await runEpisodeSweep();
  } finally {
    await tenantManager().closeAll().catch((e) => debug(`tenant close failed: ${e.message}`));
    if (createdMeta) {
      await handle.sequelize.close().catch(() => {});
    }
  }
}

module.exports = {
  runEpisodeSweep,
  runSweepProcess,
  sweepExitCode,
};
