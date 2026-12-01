const fs = require('fs');
const debug = require('debug')('watchlist:export');
const Sentry = require('@sentry/node');
const archiver = require('archiver');
const { asyncHandler } = require('../route_helpers');
const { createRequireAuth } = require('../auth/require_auth');
const { perAccountLimiter } = require('../rate_limit');
const paths = require('../paths');
const { tenantManager } = require('../tenants/manager');

/** SQLite literal for a server-controlled filesystem path. */
function sqlitePathLiteral(value) {
  return `'${String(value).replaceAll("'", "''")}'`;
}

/**
 * Per-account data export (phase 4 §4): a streamed zip containing the
 * tenant's whole world —
 *
 *   watchlist.sqlite      a consistent VACUUM INTO snapshot of the tenant DB
 *   img/local/…            per-user poster uploads
 *   img/people/…           per-user people avatars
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

      // Hygiene first: fold anything in the -wal file into the main DB
      // (phase 5 documents backups as "checkpoint + copy", and this
      // keeps the live file current for operators doing exactly that).
      await req.tenant.sequelize.query('PRAGMA wal_checkpoint(TRUNCATE)');

      // The zipped DB is a VACUUM INTO snapshot, NOT the live file: a
      // plain file copy can be torn by concurrent writes (the episode
      // sweep overlaps the web process by design) or silently miss
      // WAL frames that a busy checkpoint could not fold in. VACUUM
      // INTO is SQLite's online backup — committed, consistent, and
      // independent of whatever else is writing.
      const snapshotPath = `${dbPath}.export-snapshot`;
      try {
        fs.rmSync(snapshotPath, { force: true });
        await req.tenant.sequelize.query(
          `VACUUM INTO ${sqlitePathLiteral(snapshotPath)}`,
        );
      } catch (e) {
        debug(`export snapshot failed for account ${accountId}: ${e.message}`);
        res.status(500).json({ message: 'export failed while snapshotting the database' });
        return;
      }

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
      const snapshotStream = fs.createReadStream(snapshotPath);
      const cleanupSnapshot = () => {
        snapshotStream.destroy();
        fs.rm(snapshotPath, { force: true }, () => {});
      };
      zip.on('error', (e) => {
        // Headers are already on the wire — no JSON error is possible
        // mid-stream. Kill the connection; Sentry keeps the detail, and
        // the snapshot temp file/stream are cleaned up below.
        debug(`export stream failed for account ${accountId}: ${e.message}`);
        Sentry.captureException(e);
        zip.abort();
        cleanupSnapshot();
        res.destroy();
      });
      zip.on('end', cleanupSnapshot);
      res.on('close', () => {
        // Client went away (or the stream failed): stop reading files.
        if (!res.writableEnded) {
          zip.abort();
          cleanupSnapshot();
        }
      });
      zip.pipe(res);
      zip.append(snapshotStream, { name: 'watchlist.sqlite' });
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
