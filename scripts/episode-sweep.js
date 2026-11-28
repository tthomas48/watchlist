#!/usr/bin/env node
/* eslint-disable no-console */
/**
 * One-shot episode sweep CLI (phase 3 —
 * docs/multitenant/PHASE3_TRAKT_READ_ONLY.md §3).
 *
 * Scheduling is external and expected to be daily (phase 5 documents the
 * compose/cron recipes); the manual check endpoints remain the
 * no-schedule fallback. Prints a one-line summary and exits non-zero on
 * failure so cron/compose can alert: fatal boot errors, and a sweep where
 * work existed and nothing succeeded (dead Trakt / broken app token).
 *
 *   node scripts/episode-sweep.js     (or: pnpm run sweep:episodes)
 */

const dotenv = require('dotenv');

dotenv.config();

const { runSweepProcess, sweepExitCode } = require('../api/episode_sweep');
const paths = require('../api/paths');

runSweepProcess({ dataDir: paths.dataDir() })
  .then((summary) => {
    console.log(
      `Episode sweep: ${summary.accounts} account(s), ${summary.lists} list(s),`
      + ` ${summary.checked} show(s) checked, ${summary.newNotifications} new notification(s),`
      + ` ${summary.failures} failure(s).`,
    );
    if (sweepExitCode(summary) !== 0) {
      console.error('Episode sweep completed with no successful checks — failing for the scheduler.');
    }
    // exitCode + natural exit: a hard exit(0) can truncate the summary on a
    // piped stdout (cron mail).
    process.exitCode = sweepExitCode(summary);
  })
  .catch((e) => {
    console.error(`Episode sweep failed: ${e.message || e}`);
    process.exitCode = 1;
  });
