#!/usr/bin/env node
/* eslint-disable no-console */
/**
 * CLI wrapper for the legacy single-user → multi-tenant conversion
 * (docs/multitenant/PHASE2_LOCAL_LISTS.md §8). The conversion core lives in
 * api/migration/convert_legacy.js and is shared with the first-run web
 * wizard (POST /api/auth/migrate); this script remains for headless Docker
 * installs, custom paths, and edge cases.
 *
 * Usage:
 *   node scripts/migrate-single-user.js \
 *     [--data-dir DIR] [--legacy-db PATH] [--email ADDR] \
 *     [--no-trakt-names] [--force]
 *
 * Defaults: --legacy-db from SQLITE_STORAGE or ${DATA_DIR}/watchlist.sqlite;
 * --email is prompted for when missing (there are no passwords anywhere —
 * the first login arrives by emailed/console-printed link).
 *
 * On failure the half-converted account/tenant is removed so the script can
 * simply be re-run; the legacy database is never modified (a copy is kept
 * as `watchlist.sqlite.bak` after a successful conversion).
 */

const path = require('path');
const readline = require('readline');
const {
  convertLegacyInstall,
  defaultLegacyDbPath,
  normalizeEmail,
} = require('../api/migration/convert_legacy');
const { configureTenantManager, tenantManager } = require('../api/tenants/manager');
const paths = require('../api/paths');

function parseArgs(argv) {
  const opts = {
    dataDir: paths.dataDir(),
    legacyDb: defaultLegacyDbPath(),
    email: null,
    traktNames: true,
    force: false,
  };
  for (let i = 2; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--data-dir') {
      i += 1;
      opts.dataDir = argv[i];
    } else if (arg === '--legacy-db') {
      i += 1;
      opts.legacyDb = argv[i];
    } else if (arg === '--email') {
      i += 1;
      opts.email = argv[i];
    } else if (arg === '--no-trakt-names') {
      opts.traktNames = false;
    } else if (arg === '--force') {
      opts.force = true;
    } else {
      console.error(`unknown argument: ${arg}`);
      process.exit(2);
    }
  }
  return opts;
}

async function prompt(question) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const answer = await new Promise((resolve) => {
    rl.question(question, (value) => resolve(value && value.trim()));
  });
  rl.close();
  return answer;
}

async function main() {
  const opts = parseArgs(process.argv);

  const email = normalizeEmail(opts.email) || normalizeEmail(await prompt('Account email: '));
  if (!email) {
    throw new Error('A valid email is required (there are no passwords — the first login link goes there).');
  }

  console.log(`Legacy DB:  ${opts.legacyDb}`);
  console.log(`Data dir:   ${path.resolve(opts.dataDir)}`);

  // The conversion core uses the process tenant manager singleton.
  configureTenantManager({
    dataDir: opts.dataDir,
    migrationsDir: path.resolve(__dirname, '../migrations'),
  });

  const result = await convertLegacyInstall({
    dataDir: opts.dataDir,
    legacyDb: opts.legacyDb,
    email,
    traktNames: opts.traktNames,
    force: opts.force,
  });

  console.log(`Created account ${result.accountId} (${result.email})`);
  console.log(`Copied ${result.watchables} watchable(s), ${result.episodes} episode(s), `
    + `${result.notifications} notification(s), ${result.people} person(s), `
    + `${result.voteSessions} vote session(s) into ${result.lists} list(s).`);
  if (result.localOnlyWatchables > 0) {
    console.log(`${result.localOnlyWatchables} local-only title(s) moved into the "Local" list.`);
  }
  if (result.duplicateEpisodesSkipped > 0) {
    console.log(`Skipped ${result.duplicateEpisodesSkipped} duplicate episode row(s) from the legacy DB.`);
  }
  console.log(`Copied ${result.posterFiles} poster file(s), ${result.avatarFiles} avatar file(s).`);
  if (result.legacyBackupPath) {
    console.log(`Legacy database backup kept at ${result.legacyBackupPath}`);
  }
  if (result.automationToken) {
    console.log('\nAutomation API token minted (for the TV app, replaces AUTOMATION_API_KEY):');
    console.log(`  ${result.automationToken}\n`);
  }

  await tenantManager().closeAll();

  console.log('\nConversion complete. Open the sign-in link below (or check your email) to log in:');
  console.log(`  ${result.loginUrl}\n`);
}

main().catch((e) => {
  console.error('Conversion failed:', e.message || e);
  process.exit(1);
});
