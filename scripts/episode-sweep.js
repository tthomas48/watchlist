#!/usr/bin/env node
/* eslint-disable no-console */
/**
 * One-shot episode sweep CLI (phase 3 —
 * docs/multitenant/PHASE3_TRAKT_READ_ONLY.md §3).
 *
 * Scheduling is external and expected to be daily (phase 5 documents the
 * compose/cron recipes); the manual check endpoints remain the
 * no-schedule fallback. Prints a one-line summary and exits non-zero on
 * failure so cron/compose can alert.
 *
 *   node scripts/episode-sweep.js     (or: pnpm run sweep:episodes)
 */

const dotenv = require('dotenv');

dotenv.config();

const { runSweepProcess } = require('../api/episode_sweep');
const paths = require('../api/paths');

runSweepProcess({ dataDir: paths.dataDir() })
  .then((summary) => {
    console.log(
      `Episode sweep: ${summary.accounts} account(s), ${summary.lists} list(s),`
      + ` ${summary.checked} show(s) checked, ${summary.newNotifications} new notification(s),`
      + ` ${summary.failures} failure(s).`,
    );
    process.exit(0);
  })
  .catch((e) => {
    console.error(`Episode sweep failed: ${e.message || e}`);
    process.exit(1);
  });
