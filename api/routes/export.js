const fs = require('fs');
const debug = require('debug')('watchlist:export');
const Sentry = require('@sentry/node');
const archiver = require('archiver');
const { asyncHandler } = require('../route_helpers');
const { createRequireAuth } = require('../auth/require_auth');
const { perAccountLimiter } = require('../rate_limit');
const paths = require('../paths');
const { tenantManager } = require('../tenants/manager');

/**
 * Per-account data export (phase 4 §4): a streamed zip containing the
 * tenant's whole world —
 *
 *   watchlist.sqlite      the tenant domain DB (post WAL checkpoint)
 *   img/local/…           per-user poster uploads
 *   img/people/…          per-user people avatars
 *
 * The zip is a documented drop-in for a local install (phase 5 README):
 * place the sqlite at ${DATA_DIR}/tenants/{accountId}/watchlist.sqlite
 * with the images alongside. Filenames carry the export date.
 *
 * @param {import('express').Router} apiRouter
 * @param {{ authProvider: object }} deps
 */
function mountExportRoutes(apiRouter, deps) {
  const { authProvider } = deps;
  const requireAuth = createRequireAuth(authProvider);
  const exportLimiter = perAccountLimiter('EXPORT_ACCOUNT');

  apiRouter.get(
    '/export',
    requireAuth,
    exportLimiter,
    asyncHandler(async (req, res) => {
      const accountId = req.account.id;
      const dbPath = tenantManager().tenantPath(accountId);

      // Fold anything still in the -wal file into the main DB first, so
      // the zipped watchlist.sqlite is complete by itself (the export is
      // the one place a bare file copy must be self-contained).
      await req.tenant.sequelize.query('PRAGMA wal_checkpoint(TRUNCATE)');

      const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
      res.set({
        'Content-Type': 'application/zip',
        'Content-Disposition': `attachment; filename="watchlist-export-${stamp}.zip"`,
      });

      const zip = archiver('zip', {
        // JPEGs and sqlite files gain nothing from DEFLATE effort; keep
        // the CPU (and the shared instance's event loop) cheap.
        zlib: { level: 1 },
      });
      zip.on('error', (e) => {
        // Headers are already on the wire — no JSON error is possible
        // mid-stream. Kill the connection; Sentry keeps the detail.
        debug(`export stream failed for account ${accountId}: ${e.message}`);
        Sentry.captureException(e);
        zip.abort();
        res.destroy();
      });
      res.on('close', () => {
        // Client went away (or the stream failed): stop reading files.
        if (!res.writableEnded) {
          zip.abort();
        }
      });
      zip.pipe(res);
      zip.append(fs.createReadStream(dbPath), { name: 'watchlist.sqlite' });
      const imageDirs = [
        ['img/local', paths.tenantLocalImgDir(accountId)],
        ['img/people', paths.tenantPeopleImgDir(accountId)],
      ];
      imageDirs.forEach(([name, dir]) => {
        // Fresh accounts may have no per-user images yet.
        if (fs.existsSync(dir)) {
          zip.directory(dir, name);
        }
      });
      await zip.finalize();
    }),
  );
}

module.exports = mountExportRoutes;
